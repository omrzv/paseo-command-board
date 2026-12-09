import React from "react";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rpc = vi.hoisted(() => ({ transcribe: vi.fn<(input: { pcm16: string; sampleRate: number }) => Promise<{ text: string; error?: string }>>() }));
vi.mock("react-native", async () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client", () => ({ useRpc: () => rpc.transcribe, usePaseo: () => ({}) }));
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("react-native");
  return { Icon: () => null, ScrollView: (props: React.ComponentProps<typeof rn.ScrollView>) => <rn.ScrollView {...props} />, copyText: vi.fn(), useToast: () => ({ show() {}, error() {} }) };
});
vi.mock("../../client/state/home-directory", () => ({ useHomeDirectory: () => undefined }));

import { bytesToBase64, concatSamples, dictationStep, downsample, encodePcm16, insertAtCaret, recordingClock, type DictationState } from "../../client/tasks/cards/dictation";
import { DictateButton, useDictation, type Recording } from "../../client/tasks/cards/dictate-button";
import { ReplyBox } from "../../client/tasks/cards/detail-cards";
import { taskTokens } from "../../client/tasks/cards/tokens";
import { createLocalSpeech, parakeetModelDir, pcm16ToFloat32, sherpaAddonCandidates, transcribeDictation, type SpeechEngine } from "../../server/dictation";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const THEME = { colors: {
  surface0: "#ffffff", surface1: "#f7f7f8", surface2: "#efeff1", border: "#e2e2e6",
  foreground: "#1b1b1f", foregroundMuted: "#6b6b75", accent: "#3b6fe0", accentForeground: "#ffffff",
  statusSuccess: "#1f8a5b", statusWarning: "#a36a00", statusDanger: "#d93636",
} };
const tokens = taskTokens(THEME as never);

function host(root: ReactTestInstance, id: string) {
  return root.find((node) => typeof node.type === "string" && node.props.testID === id);
}
function hosts(root: ReactTestInstance, id: string) {
  return root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
}
function texts(root: ReactTestInstance): string[] {
  return root.findAll((node) => (node.type as unknown) === "Text").flatMap((node) => node.children.filter((child): child is string => typeof child === "string"));
}

describe("dictation audio", () => {
  it("downsamples by averaging each output sample's span", () => {
    const input = Float32Array.from([0, 0.3, 0.6, 1, 1, 1, -1, -0.5, 0]);
    expect(Array.from(downsample(input, 48000, 16000)).map((v) => Number(v.toFixed(4)))).toEqual([0.3, 1, -0.5]);
    expect(downsample(new Float32Array(48000), 48000).length).toBe(16000);
    expect(downsample(new Float32Array(44100), 44100).length).toBe(16000);
    const same = Float32Array.from([0.1, 0.2]);
    const copy = downsample(same, 16000);
    expect(Array.from(copy)).toEqual(Array.from(same));
    expect(copy).not.toBe(same);
    // Up: linear between neighbours.
    expect(Array.from(downsample(Float32Array.from([0, 1]), 8000, 16000))).toEqual([0, 0.5, 1, 1]);
    expect(downsample(new Float32Array(0), 48000).length).toBe(0);
  });

  it("encodes 16-bit little-endian PCM, clipped, that the server reads back", () => {
    const bytes = encodePcm16(Float32Array.from([0, 1, -1, 2, -2, 0.5]));
    const view = new DataView(bytes.buffer);
    expect([0, 1, 2, 3, 4, 5].map((i) => view.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
    expect(bytes[2]).toBe(0xff);
    expect(bytes[3]).toBe(0x7f);
    const back = pcm16ToFloat32(Buffer.from(bytesToBase64(bytes), "base64"));
    expect(back.length).toBe(6);
    expect(back[2]).toBe(-1);
    expect(back[5]).toBeCloseTo(0.5, 3);
    // An odd trailing byte is dropped.
    expect(pcm16ToFloat32(Uint8Array.from([1, 0, 9])).length).toBe(1);
  });

  it("writes base64 as Buffer does, for every padding", () => {
    for (let length = 0; length < 12; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 97 + 13) & 0xff);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
    const big = Uint8Array.from({ length: 40_000 }, (_, i) => (i * 31) & 0xff);
    expect(bytesToBase64(big)).toBe(Buffer.from(big).toString("base64"));
  });

  it("joins chunks and shows the clock", () => {
    expect(Array.from(concatSamples([Float32Array.from([1]), Float32Array.from([2, 3])]))).toEqual([1, 2, 3]);
    expect(recordingClock(0)).toBe("0:00");
    expect(recordingClock(65_400)).toBe("1:05");
  });
});

describe("inserting the transcript", () => {
  it("goes in at the caret, spaced from the words around it", () => {
    expect(insertAtCaret("", null, "hello")).toEqual({ text: "hello", caret: 5 });
    expect(insertAtCaret("Fix it", null, "now please")).toEqual({ text: "Fix it now please", caret: 17 });
    expect(insertAtCaret("Fix it", { start: 3, end: 3 }, "this")).toEqual({ text: "Fix this it", caret: 8 });
    expect(insertAtCaret("Fix  it", { start: 4, end: 4 }, "this")).toEqual({ text: "Fix this it", caret: 8 });
    expect(insertAtCaret("one two three", { start: 4, end: 7 }, "2")).toEqual({ text: "one 2 three", caret: 5 });
    expect(insertAtCaret("abc", { start: 0, end: 0 }, " Start ")).toEqual({ text: "Start abc", caret: 5 });
    expect(insertAtCaret("abc", { start: 99, end: 120 }, "x")).toEqual({ text: "abc x", caret: 5 });
    expect(insertAtCaret("abc", { start: 1, end: 1 }, "  ")).toEqual({ text: "abc", caret: 1 });
  });
});

describe("the button's states", () => {
  it("steps idle → starting → recording → transcribing → idle", () => {
    let state: DictationState = { phase: "idle" };
    state = dictationStep(state, { type: "press" });
    expect(state).toEqual({ phase: "starting" });
    expect(dictationStep(state, { type: "press" })).toBe(state);
    state = dictationStep(state, { type: "started", at: 5 });
    expect(state).toEqual({ phase: "recording", startedAt: 5 });
    state = dictationStep(state, { type: "press" });
    expect(state).toEqual({ phase: "transcribing" });
    expect(dictationStep(state, { type: "press" })).toBe(state);
    expect(dictationStep(state, { type: "transcribed" })).toEqual({ phase: "idle" });
    expect(dictationStep(state, { type: "failed", error: "nope" })).toEqual({ phase: "idle", error: "nope" });
    expect(dictationStep({ phase: "recording", startedAt: 1 }, { type: "cancel" })).toEqual({ phase: "idle" });
    // A late result after a cancel changes nothing.
    expect(dictationStep({ phase: "idle" }, { type: "failed", error: "late" })).toEqual({ phase: "idle" });
    expect(dictationStep({ phase: "idle", error: "old" }, { type: "press" })).toEqual({ phase: "starting" });
  });
});

function fakeRecording(samples: Float32Array, sampleRate = 48000) {
  const recording = { stop: vi.fn(() => ({ samples, sampleRate })), cancel: vi.fn() };
  return recording satisfies Recording;
}

function Harness(props: { record(): Promise<Recording>; transcribe(input: { pcm16: string; sampleRate: number }): Promise<{ text: string; error?: string }>; onText(text: string): void; expose(d: ReturnType<typeof useDictation>): void }) {
  const dictation = useDictation({ zh: false, supported: true, record: props.record, transcribe: props.transcribe, onText: props.onText });
  props.expose(dictation);
  return <DictateButton dictation={dictation} tokens={tokens} zh={false} height={28} />;
}

describe("the dictate button", () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; });

  it("records on press, transcribes on the second, and hands over the words", async () => {
    const recording = fakeRecording(new Float32Array(48000).fill(0.25));
    const record = vi.fn(() => Promise.resolve(recording as Recording));
    let resolve: (value: { text: string }) => void = () => undefined;
    const transcribe = vi.fn((_input: { pcm16: string; sampleRate: number }) => new Promise<{ text: string }>((done) => { resolve = done; }));
    const onText = vi.fn();
    let dictation!: ReturnType<typeof useDictation>;
    await act(async () => { renderer = TestRenderer.create(<Harness record={record} transcribe={transcribe} onText={onText} expose={(d) => { dictation = d; }} />); });
    expect(texts(renderer!.root)).toEqual(["Dictate"]);
    await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
    expect(record).toHaveBeenCalledTimes(1);
    expect(dictation.state.phase).toBe("recording");
    expect(hosts(renderer!.root, "detail-reply-dictate-dot")).toHaveLength(1);
    expect(texts(renderer!.root)).toEqual(["0:00"]);
    await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
    expect(recording.stop).toHaveBeenCalledTimes(1);
    expect(dictation.state.phase).toBe("transcribing");
    expect(host(renderer!.root, "detail-reply-dictate").props.disabled).toBe(true);
    // A second of 48 kHz audio arrives as a second of 16 kHz PCM16.
    const sent = transcribe.mock.calls[0]![0];
    expect(sent.sampleRate).toBe(16000);
    const pcm = pcm16ToFloat32(Buffer.from(sent.pcm16, "base64"));
    expect(pcm.length).toBe(16000);
    expect(pcm[100]).toBeCloseTo(0.25, 3);
    await act(async () => { resolve({ text: "  hello board " }); });
    expect(onText).toHaveBeenCalledWith("hello board");
    expect(dictation.state).toEqual({ phase: "idle" });
  });

  it("shows why it could not, and Esc (cancel) drops a transcript on its way", async () => {
    const record = vi.fn(() => Promise.resolve(fakeRecording(new Float32Array(4800)) as Recording));
    const transcribe = vi.fn((): Promise<{ text: string; error?: string }> => Promise.resolve({ text: "", error: "Paseo's local speech model is not downloaded" }));
    const onText = vi.fn();
    let dictation!: ReturnType<typeof useDictation>;
    await act(async () => { renderer = TestRenderer.create(<Harness record={record} transcribe={transcribe} onText={onText} expose={(d) => { dictation = d; }} />); });
    await act(async () => dictation.press());
    await act(async () => dictation.press());
    expect(dictation.state).toEqual({ phase: "idle", error: "Paseo's local speech model is not downloaded" });
    // Nothing heard is an error too, not an empty insert.
    transcribe.mockImplementationOnce(() => Promise.resolve({ text: "  " }));
    await act(async () => dictation.press());
    await act(async () => dictation.press());
    expect(dictation.state).toEqual({ phase: "idle", error: "Heard nothing" });
    // Cancelled while transcribing: the late words are dropped.
    let resolve: (value: { text: string }) => void = () => undefined;
    transcribe.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await act(async () => dictation.press());
    await act(async () => dictation.press());
    await act(async () => dictation.cancel());
    await act(async () => { resolve({ text: "too late" }); });
    expect(onText).not.toHaveBeenCalled();
    expect(dictation.state).toEqual({ phase: "idle" });
    // The microphone refused.
    record.mockImplementationOnce(() => Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })));
    await act(async () => dictation.press());
    expect(dictation.state).toEqual({ phase: "idle", error: "Microphone access was denied" });
  });

  it("stops the microphone when cancelled while recording", async () => {
    const recording = fakeRecording(new Float32Array(10));
    let dictation!: ReturnType<typeof useDictation>;
    await act(async () => { renderer = TestRenderer.create(<Harness record={() => Promise.resolve(recording)} transcribe={vi.fn()} onText={vi.fn()} expose={(d) => { dictation = d; }} />); });
    await act(async () => dictation.press());
    await act(async () => dictation.cancel());
    expect(recording.cancel).toHaveBeenCalled();
    expect(recording.stop).not.toHaveBeenCalled();
    expect(dictation.state).toEqual({ phase: "idle" });
  });
});

describe("the reply box's dictation", () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  const scope = globalThis as Record<string, unknown>;
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    delete scope.__rnMockOS;
    delete scope.AudioContext;
    if (scope.navigator) Reflect.deleteProperty(scope.navigator as object, "mediaDevices");
    rpc.transcribe.mockReset();
  });

  it("records from the microphone and puts the words in at the caret, over Send", async () => {
    scope.__rnMockOS = "web";
    const track = { stop: vi.fn() };
    let processor: { onaudioprocess: ((event: unknown) => void) | null } | null = null;
    const node = () => ({ connect() {}, disconnect() {} });
    scope.AudioContext = function FakeAudioContext(this: Record<string, unknown>) {
      this.sampleRate = 48000;
      this.state = "running";
      this.destination = {};
      this.createMediaStreamSource = node;
      this.createGain = () => ({ ...node(), gain: { value: 1 } });
      this.createScriptProcessor = () => { processor = { ...node(), onaudioprocess: null }; return processor; };
      this.close = () => Promise.resolve();
    };
    Object.defineProperty(scope.navigator as object, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(() => Promise.resolve({ getTracks: () => [track] })) } });
    rpc.transcribe.mockImplementation(() => Promise.resolve({ text: "the second" }));
    await act(async () => { renderer = TestRenderer.create(<ReplyBox draftKey="dictation-test" onReply={() => Promise.resolve()} tokens={tokens} language="en" running={false} />); });
    const input = () => host(renderer!.root, "detail-reply-input");
    await act(async () => input().props.onChangeText("The first. The third."));
    await act(async () => input().props.onSelectionChange({ nativeEvent: { selection: { start: 11, end: 11 } } }));
    // The dictate button is in the box, just over Send.
    let column = host(renderer!.root, "detail-reply-send").parent!;
    while ((column.type as unknown) !== "View") column = column.parent!;
    expect(column.findAll((node) => typeof node.type === "string" && typeof node.props.testID === "string").map((node) => node.props.testID)).toEqual(["detail-reply-dictate", "detail-reply-send"]);
    await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
    expect(processor).not.toBeNull();
    const chunk = new Float32Array(4800).fill(0.5);
    processor!.onaudioprocess!({ inputBuffer: { getChannelData: () => chunk } });
    await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
    expect(track.stop).toHaveBeenCalled();
    expect(pcm16ToFloat32(Buffer.from(rpc.transcribe.mock.calls[0]![0].pcm16, "base64")).length).toBe(1600);
    expect(input().props.value).toBe("The first. the second The third.");
  });

  it("shows the reason in one line under the box", async () => {
    scope.__rnMockOS = "web";
    scope.AudioContext = function FakeAudioContext() {};
    Object.defineProperty(scope.navigator as object, "mediaDevices", { configurable: true, value: { getUserMedia: () => Promise.reject(Object.assign(new Error("x"), { name: "NotFoundError" })) } });
    await act(async () => { renderer = TestRenderer.create(<ReplyBox draftKey="dictation-test-2" onReply={() => Promise.resolve()} tokens={tokens} language="en" running={false} />); });
    await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
    expect(host(renderer!.root, "detail-reply-dictate-error").props.numberOfLines).toBe(1);
    expect(texts(host(renderer!.root, "detail-reply-dictate-error"))).toEqual(["No microphone found"]);
  });

  it("has no dictate button on a phone app without the microphone module", async () => {
    await act(async () => { renderer = TestRenderer.create(<ReplyBox draftKey="dictation-test-3" onReply={() => Promise.resolve()} tokens={tokens} language="en" running={false} />); });
    expect(hosts(renderer!.root, "detail-reply-dictate")).toHaveLength(0);
  });

  it("records on a phone through the Paseo app's microphone module and gives the audio session back", async () => {
    scope.__rnMockOS = "ios";
    let listener: ((event: { data: Uint8Array }) => void) | null = null;
    const subscription = { remove: vi.fn(() => { listener = null; }) };
    const microphone = {
      initialize: vi.fn(async () => true),
      startDictation: vi.fn(() => true),
      toggleRecording: vi.fn(() => false),
      releaseAudioSession: vi.fn(),
      tearDown: vi.fn(),
      getMicrophonePermissionsAsync: vi.fn(async () => ({ granted: false })),
      requestMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })),
      addListener: vi.fn((_event: string, fn: (event: { data: Uint8Array }) => void) => { listener = fn; return subscription; }),
    };
    scope.expo = { modules: { ExpoTwoWayAudio: microphone } };
    try {
      rpc.transcribe.mockImplementation(() => Promise.resolve({ text: "hello there" }));
      await act(async () => { renderer = TestRenderer.create(<ReplyBox draftKey="dictation-test-4" onReply={() => Promise.resolve()} tokens={tokens} language="en" running={false} />); });
      await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
      expect(microphone.requestMicrophonePermissionsAsync).toHaveBeenCalled();
      expect(microphone.startDictation).toHaveBeenCalled();
      // 16 kHz 16-bit PCM straight from the app: 0.1 s of half-scale.
      const pcm = new Uint8Array(3200);
      for (let i = 0; i < pcm.length; i += 2) { pcm[i] = 0x00; pcm[i + 1] = 0x40; }
      listener!({ data: pcm });
      await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
      expect(microphone.toggleRecording).toHaveBeenCalledWith(false);
      expect(subscription.remove).toHaveBeenCalled();
      expect(microphone.releaseAudioSession).toHaveBeenCalled();
      expect(microphone.tearDown).not.toHaveBeenCalled();
      const sent = rpc.transcribe.mock.calls[0]![0];
      expect(sent.sampleRate).toBe(16000);
      expect(Buffer.from(sent.pcm16, "base64").equals(Buffer.from(pcm))).toBe(true);
      expect(host(renderer!.root, "detail-reply-input").props.value).toBe("hello there");
    } finally {
      delete scope.expo;
    }
  });

  it("reads Android's microphone data, which may come as signed bytes in a plain array", async () => {
    const { decodePcm16 } = await import("../../client/tasks/cards/dictate-button");
    // -2 (0xfffe) and 16384 (0x4000), as signed bytes.
    expect(Array.from(decodePcm16([-2, -1, 0, 64]))).toEqual(Array.from(decodePcm16(new Uint8Array([0xfe, 0xff, 0x00, 0x40]))));
    expect(decodePcm16([-2, -1])[0]).toBeCloseTo(-2 / 0x8000);
  });

  it("says so when the phone's microphone is refused", async () => {
    scope.__rnMockOS = "android";
    scope.expo = { modules: { ExpoTwoWayAudio: {
      initialize: vi.fn(async () => true), toggleRecording: vi.fn(() => true), addListener: vi.fn(),
      getMicrophonePermissionsAsync: async () => ({ granted: false }), requestMicrophonePermissionsAsync: async () => ({ granted: false }),
    } } };
    try {
      await act(async () => { renderer = TestRenderer.create(<ReplyBox draftKey="dictation-test-5" onReply={() => Promise.resolve()} tokens={tokens} language="en" running={false} />); });
      await act(async () => host(renderer!.root, "detail-reply-dictate").props.onPress());
      expect(texts(host(renderer!.root, "detail-reply-dictate-error"))).toEqual(["Microphone access was denied"]);
    } finally {
      delete scope.expo;
    }
  });
});

describe("the dictation RPC", () => {
  const fakeEngine = (transcribe: (samples: Float32Array, rate: number) => Promise<string>): SpeechEngine & { loads: number } => {
    const engine = { loads: 0, recognizer: async () => { engine.loads++; return { transcribe }; } };
    return engine;
  };

  it("decodes the PCM and returns the recognizer's words", async () => {
    const seen: { samples: Float32Array; rate: number }[] = [];
    const engine = fakeEngine(async (samples, rate) => { seen.push({ samples, rate }); return "hello board"; });
    const pcm16 = Buffer.from(encodePcm16(new Float32Array(3200).fill(-0.5))).toString("base64");
    expect(await transcribeDictation({ pcm16, sampleRate: 16000 }, engine)).toEqual({ text: "hello board" });
    expect(seen[0]!.rate).toBe(16000);
    expect(seen[0]!.samples.length).toBe(3200);
    expect(seen[0]!.samples[0]).toBe(-0.5);
    // A click under a tenth of a second loads nothing.
    expect(await transcribeDictation({ pcm16: Buffer.from(new Uint8Array(100)).toString("base64"), sampleRate: 16000 }, engine)).toEqual({ text: "" });
    expect(engine.loads).toBe(1);
  });

  it("answers a load or decode failure with its reason", async () => {
    const pcm16 = Buffer.from(new Uint8Array(6400)).toString("base64");
    const failing: SpeechEngine = { recognizer: () => Promise.reject(new Error("Paseo's speech runtime was not found; is the Paseo app installed?")) };
    expect(await transcribeDictation({ pcm16, sampleRate: 16000 }, failing)).toEqual({ text: "", error: "Paseo's speech runtime was not found; is the Paseo app installed?" });
    expect(await transcribeDictation({ pcm16, sampleRate: 16000 }, fakeEngine(() => Promise.reject(new Error("decode broke"))))).toEqual({ text: "", error: "decode broke" });
  });

  it("loads the model once, from Paseo's folder, and tries again after a failure", async () => {
    const home = await mkdtemp(join(tmpdir(), "dictation-home-"));
    expect(parakeetModelDir(home)).toBeNull();
    const missing = createLocalSpeech({ modelDir: () => parakeetModelDir(home), candidates: () => [], load: () => { throw new Error("unreachable"); } });
    await expect(missing.recognizer()).rejects.toThrow(/speech model is not downloaded/);
    const dir = join(home, "models", "local-speech", "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8");
    await mkdir(dir, { recursive: true });
    for (const file of ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) await writeFile(join(dir, file), "");
    expect(parakeetModelDir(home)).toBe(dir);
    const configs: unknown[] = [];
    const addon = {
      createOfflineRecognizer: (config: unknown) => { configs.push(config); return { recognizer: true }; },
      createOfflineStream: () => ({ samples: null as Float32Array | null }),
      acceptWaveformOffline: (stream: { samples: Float32Array | null }, wave: { samples: Float32Array }) => { stream.samples = wave.samples; },
      decodeOfflineStream: () => undefined,
      getOfflineStreamResultAsJson: (stream: { samples: Float32Array }) => JSON.stringify({ text: ` ${stream.samples.length} samples ` }),
    };
    let attempts = 0;
    const speech = createLocalSpeech({ modelDir: () => parakeetModelDir(home), candidates: () => ["/x/sherpa-onnx.node"], load: () => { attempts++; if (attempts === 1) throw new Error("not yet"); return addon; } });
    await expect(speech.recognizer()).rejects.toThrow("not yet");
    const recognizer = await speech.recognizer();
    expect(await speech.recognizer()).toBe(recognizer);
    expect(attempts).toBe(2);
    expect(await recognizer.transcribe(new Float32Array(42), 16000)).toBe("42 samples");
    expect(configs).toEqual([expect.objectContaining({ modelConfig: expect.objectContaining({ modelType: "nemo_transducer", tokens: join(dir, "tokens.txt"), transducer: { encoder: join(dir, "encoder.int8.onnx"), decoder: join(dir, "decoder.int8.onnx"), joiner: join(dir, "joiner.int8.onnx") } }) })]);
  });

  it("looks for the runtime beside the running Paseo first", () => {
    const entry = "/Applications/Paseo.app/Contents/Resources/app.asar/node_modules/@getpaseo/server/dist/server/server/plugins/plugin-process.js";
    expect(sherpaAddonCandidates(entry, "darwin", "arm64")[0]).toBe("/Applications/Paseo.app/Contents/Resources/app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node");
    expect(sherpaAddonCandidates(undefined, "linux", "x64")).toEqual([]);
  });
});
