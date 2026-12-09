import React, { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { DICTATION_MAX_SECONDS, dictationTranscribeRpc } from "../../../shared/dictation-rpc";
import { withAlpha } from "../../components/theme-tokens";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { tipProps } from "./card-hints";
import { DICTATION_RATE, bytesToBase64, concatSamples, dictationStep, downsample, encodePcm16, insertAtCaret, recordingClock, type DictationState } from "./dictation";
import type { TaskTokens } from "./tokens";

/**
 * This fork: the reply box's dictate button. Press to record from the
 * microphone, press again to stop; the daemon transcribes the recording with
 * Paseo's local speech model and the words go into the draft at the caret.
 * Esc while recording or transcribing drops it. On the phone it records
 * through the Paseo app's own microphone module (the one its composer's
 * dictation uses); the words are still made on the Mac.
 */

/** A recording in progress. `stop` returns what was heard, at the microphone's rate. */
export type Recording = { stop(): { samples: Float32Array; sampleRate: number }; cancel(): void };

type MediaWindow = {
  navigator?: { mediaDevices?: { getUserMedia?(constraints: unknown): Promise<MediaStream> } };
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

function media(): MediaWindow {
  return globalThis as unknown as MediaWindow;
}

/** The part of the Paseo app's `ExpoTwoWayAudio` native module dictation uses: 16 kHz mono 16-bit PCM in `onMicrophoneData`. */
export type PhoneMicrophone = {
  initialize(): Promise<boolean>;
  startDictation?(): boolean;
  toggleRecording(on: boolean): boolean;
  releaseAudioSession?(): void;
  getMicrophonePermissionsAsync(): Promise<{ granted: boolean }>;
  requestMicrophonePermissionsAsync(): Promise<{ granted: boolean }>;
  addListener(event: "onMicrophoneData", listener: (event: { data: Uint8Array | ArrayLike<number> }) => void): { remove(): void };
};

/** The app's microphone module on iOS and Android (Expo's JSI module table), or null. */
export function phoneMicrophone(): PhoneMicrophone | null {
  if (Platform.OS === "web") return null;
  const module = (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo?.modules?.ExpoTwoWayAudio as Partial<PhoneMicrophone> | undefined;
  if (!module || typeof module.initialize !== "function" || typeof module.toggleRecording !== "function" || typeof module.addListener !== "function") return null;
  if (typeof module.getMicrophonePermissionsAsync !== "function" || typeof module.requestMicrophonePermissionsAsync !== "function") return null;
  return module as PhoneMicrophone;
}

/** Little-endian 16-bit PCM bytes as float samples in [-1, 1]. */
export function decodePcm16(bytes: ArrayLike<number>): Float32Array {
  const out = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < out.length; i++) {
    // Android may hand over signed bytes in a plain array, so each is masked.
    const value = (((bytes[i * 2] ?? 0) & 0xff) | (((bytes[i * 2 + 1] ?? 0) & 0xff) << 8)) << 16 >> 16;
    out[i] = value < 0 ? value / 0x8000 : value / 0x7fff;
  }
  return out;
}

/**
 * Records on a phone. The app keeps one native audio engine: this starts it
 * if needed and gives the audio session back after, but never tears it
 * down, so the app's own dictation and voice mode keep working.
 */
export async function startPhoneRecording(microphone: PhoneMicrophone): Promise<Recording> {
  const permission = await microphone.getMicrophonePermissionsAsync().catch(() => null);
  if (!permission?.granted && !(await microphone.requestMicrophonePermissionsAsync()).granted) {
    throw Object.assign(new Error("Microphone access was denied"), { name: "NotAllowedError" });
  }
  if (!(await microphone.initialize())) throw new Error("The microphone did not start");
  const chunks: Float32Array[] = [];
  let live = true;
  const subscription = microphone.addListener("onMicrophoneData", (event) => { if (live && event?.data) chunks.push(decodePcm16(event.data)); });
  const started = typeof microphone.startDictation === "function" ? microphone.startDictation() : microphone.toggleRecording(true);
  const close = () => {
    if (!live) return;
    live = false;
    try { microphone.toggleRecording(false); } catch { /* already stopped */ }
    subscription.remove();
    try { microphone.releaseAudioSession?.(); } catch { /* older app */ }
  };
  if (!started) { close(); throw new Error("The microphone did not start"); }
  return {
    stop() { close(); return { samples: concatSamples(chunks), sampleRate: DICTATION_RATE }; },
    cancel: close,
  };
}

/** Whether this client can record: a browser or the desktop app with a microphone API, or the phone app's microphone module. */
export function canDictate(): boolean {
  if (Platform.OS !== "web") return phoneMicrophone() !== null;
  const scope = media();
  return typeof scope.navigator?.mediaDevices?.getUserMedia === "function" && typeof (scope.AudioContext ?? scope.webkitAudioContext) === "function";
}

/**
 * Starts recording mono float samples. A ScriptProcessor, not an
 * AudioWorklet: a worklet needs a module URL, which the plugin's bundle has
 * none of. Its output is muted, so nothing plays back.
 */
export async function startRecording(): Promise<Recording> {
  const microphone = phoneMicrophone();
  if (microphone) return startPhoneRecording(microphone);
  const scope = media();
  const Context = scope.AudioContext ?? scope.webkitAudioContext;
  const getUserMedia = scope.navigator?.mediaDevices?.getUserMedia;
  if (!Context || !getUserMedia) throw new Error("This app cannot record audio");
  const stream = await getUserMedia.call(scope.navigator!.mediaDevices, { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const context = new Context();
  const chunks: Float32Array[] = [];
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  processor.onaudioprocess = (event) => { chunks.push(new Float32Array(event.inputBuffer.getChannelData(0))); };
  source.connect(processor);
  processor.connect(mute);
  mute.connect(context.destination);
  if (context.state === "suspended") await context.resume().catch(() => undefined);
  const close = () => {
    processor.onaudioprocess = null;
    try { source.disconnect(); processor.disconnect(); mute.disconnect(); } catch { /* already gone */ }
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => undefined);
  };
  return {
    stop() {
      close();
      return { samples: concatSamples(chunks), sampleRate: context.sampleRate };
    },
    cancel: close,
  };
}

/** The microphone's refusal as one short line. */
export function microphoneError(error: unknown, zh: boolean): string {
  const name = (error as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return zh ? "麦克风权限被拒绝" : "Microphone access was denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return zh ? "没有找到麦克风" : "No microphone found";
  const message = error instanceof Error ? error.message : String(error);
  return zh ? `无法录音：${message}` : `Could not record: ${message}`;
}

export type Dictation = { supported: boolean; state: DictationState; elapsed: number; press(): void; cancel(): void };

/**
 * The dictation's state and actions. `onText` gets the transcript (never
 * empty). `record` and `transcribe` are the microphone and the daemon; tests
 * pass fakes.
 */
export function useDictation(options: { onText(text: string): void; zh: boolean; record?: () => Promise<Recording>; transcribe?: (input: { pcm16: string; sampleRate: number }) => Promise<{ text: string; error?: string }>; supported?: boolean }): Dictation {
  const rpc = useRpc(dictationTranscribeRpc);
  const transcribe = options.transcribe ?? rpc;
  const record = options.record ?? startRecording;
  const [supported] = useState(() => options.supported ?? canDictate());
  const [state, dispatch] = useReducer(dictationStep, { phase: "idle" } as DictationState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const recording = useRef<Recording | null>(null);
  // Each attempt's number: a cancelled one's late result is dropped.
  const attempt = useRef(0);
  const latest = useRef(options);
  latest.current = options;
  const [now, setNow] = useState(() => Date.now());

  const cancel = useCallback(() => {
    attempt.current++;
    recording.current?.cancel();
    recording.current = null;
    dispatch({ type: "cancel" });
  }, []);

  const press = useCallback(() => {
    const zh = latest.current.zh;
    const phase = stateRef.current.phase;
    if (phase === "idle") {
      const mine = ++attempt.current;
      dispatch({ type: "press" });
      record().then((started) => {
        if (mine !== attempt.current) { started.cancel(); return; }
        recording.current = started;
        setNow(Date.now());
        dispatch({ type: "started", at: Date.now() });
      }, (error: unknown) => {
        if (mine === attempt.current) dispatch({ type: "failed", error: microphoneError(error, zh) });
      });
      return;
    }
    if (phase !== "recording") return;
    const mine = attempt.current;
    const current = recording.current;
    recording.current = null;
    dispatch({ type: "press" });
    if (!current) { dispatch({ type: "failed", error: zh ? "没有录到声音" : "Nothing was recorded" }); return; }
    const heard = current.stop();
    const pcm16 = bytesToBase64(encodePcm16(downsample(heard.samples, heard.sampleRate, DICTATION_RATE)));
    transcribe({ pcm16, sampleRate: DICTATION_RATE }).then((result) => {
      if (mine !== attempt.current) return;
      if (result.error) { dispatch({ type: "failed", error: result.error }); return; }
      const text = result.text.trim();
      if (!text) { dispatch({ type: "failed", error: zh ? "没有听到说话" : "Heard nothing" }); return; }
      latest.current.onText(text);
      dispatch({ type: "transcribed" });
    }, (error: unknown) => {
      if (mine !== attempt.current) return;
      const message = error instanceof Error ? error.message : String(error);
      dispatch({ type: "failed", error: zh ? `转写失败：${message}` : `Could not transcribe: ${message}` });
    });
  }, [record, transcribe]);

  const busy = state.phase !== "idle";
  // Esc drops the recording (or the transcript on its way) without closing the card.
  useEffect(() => {
    if (!busy || Platform.OS !== "web") return;
    const target = globalThis as unknown as { addEventListener?(type: string, listener: (event: KeyboardEvent) => void, capture?: boolean): void; removeEventListener?(type: string, listener: (event: KeyboardEvent) => void, capture?: boolean): void };
    if (!target.addEventListener) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    target.addEventListener("keydown", onKey, true);
    return () => target.removeEventListener?.("keydown", onKey, true);
  }, [busy, cancel]);

  // The clock while recording; at the limit it stops by itself.
  const startedAt = state.phase === "recording" ? state.startedAt : null;
  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [startedAt]);
  const elapsed = startedAt === null ? 0 : Math.max(0, now - startedAt);
  useEffect(() => {
    if (startedAt !== null && elapsed >= DICTATION_MAX_SECONDS * 1000) press();
  }, [startedAt, elapsed, press]);

  // Leaving the card stops the microphone.
  useEffect(() => () => { attempt.current++; recording.current?.cancel(); recording.current = null; }, []);

  return { supported, state, elapsed, press, cancel };
}

/** The button: a microphone; a red dot and the time while recording; a spinner while the daemon transcribes. */
export function DictateButton(props: { dictation: Dictation; tokens: TaskTokens; zh: boolean; height: number; disabled?: boolean }) {
  const { dictation, tokens, zh } = props;
  const phase = dictation.state.phase;
  const recording = phase === "recording" || phase === "starting";
  const red = tokens.danger;
  const label = phase === "recording"
    ? (zh ? "停止并转写" : "Stop and transcribe")
    : phase === "transcribing" ? (zh ? "正在转写…" : "Transcribing…") : phase === "starting" ? (zh ? "正在打开麦克风…" : "Opening the microphone…") : (zh ? "听写" : "Dictate");
  const tip = phase === "idle" ? (Platform.OS !== "web" ? label : zh ? "听写（再按一次停止，Esc 取消）" : "Dictate (press again to stop, Esc cancels)") : phase === "recording" ? (zh ? "停止并转写（Esc 取消）" : "Stop and transcribe (Esc cancels)") : label;
  const color = recording ? red : tokens.accentText;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: phase === "transcribing" || phase === "starting" }}
      {...tipProps(tip)}
      testID="detail-reply-dictate"
      disabled={props.disabled === true && phase === "idle" || phase === "transcribing" || phase === "starting"}
      onPress={dictation.press}
      style={{ height: props.height, paddingHorizontal: 8, flexDirection: "row", gap: 5, borderRadius: 8, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: recording ? red : withAlpha(tokens.accent, 0.6), backgroundColor: recording ? withAlpha(red, tokens.isDark ? 0.18 : 0.1) : tokens.card.background, opacity: props.disabled === true && phase === "idle" ? 0.45 : 1 }}
    >
      {phase === "recording" ? <View testID="detail-reply-dictate-dot" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: red }} /> : <Icon name={phase === "idle" ? "Mic" : "Loader"} size={13} color={color} />}
      <Text style={{ fontSize: F.sm, fontWeight: "600", color, fontVariant: ["tabular-nums"] }}>
        {phase === "recording" ? recordingClock(dictation.elapsed) : phase === "idle" ? (zh ? "听写" : "Dictate") : "…"}
      </Text>
    </Pressable>
  );
}

/**
 * This fork: the Dictate button for any answer box (an ask, a question pop-up, Slack), after its Send. The words go
 * at the end of what is there.
 */
export function DictateInline(props: { value: string; onChange(text: string): void; tokens: TaskTokens; zh: boolean; height?: number; disabled?: boolean }) {
  const value = useRef(props.value);
  value.current = props.value;
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;
  const dictation = useDictation({ zh: props.zh, onText: (text) => onChange.current(insertAtCaret(value.current, null, text).text) });
  if (!dictation.supported) return null;
  return <DictateButton dictation={dictation} tokens={props.tokens} zh={props.zh} height={props.height ?? 34} disabled={props.disabled} />;
}
