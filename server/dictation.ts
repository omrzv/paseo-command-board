import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { dictationTranscribeRpc } from "../shared/dictation-rpc";

/**
 * This fork: the reply box's dictation, transcribed on this machine with the
 * speech model Paseo itself downloads for its own dictation (NeMo Parakeet
 * TDT 0.6B v2, int8) and the sherpa-onnx runtime the Paseo app ships. The
 * plugin cannot reach Paseo's dictation stream, and its installs prune
 * `node_modules`, so the native module is loaded from Paseo's own install by
 * absolute path. It is an N-API addon, so it loads in the plugin process's
 * Node (Paseo's Electron run as Node) as in any other. Nothing leaves the
 * machine.
 */

/** Paseo's model folder name (`~/.paseo/models/local-speech/<this>`). */
export const PARAKEET_MODEL = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8";
const PARAKEET_FILES = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"] as const;
/** A loaded recognizer holds about 650 MB; it is let go after this long unused. */
const IDLE_RELEASE_MS = 10 * 60_000;

/** Transcribes mono float samples in [-1, 1]. */
export interface SpeechRecognizer {
  transcribe(samples: Float32Array, sampleRate: number): Promise<string>;
}

/** The recognizer, loaded on first use; a short reason when it cannot be. */
export interface SpeechEngine {
  recognizer(): Promise<SpeechRecognizer>;
}

/** Little-endian 16-bit PCM bytes as float samples. An odd trailing byte is dropped. */
export function pcm16ToFloat32(bytes: Uint8Array): Float32Array {
  const count = bytes.length >> 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

/** The sherpa-onnx addon's possible places, most likely first: beside the running Paseo, then the app's default install. */
export function sherpaAddonCandidates(entry: string | undefined = process.argv[1], platform: string = process.platform, arch: string = process.arch): string[] {
  const pkg = `sherpa-onnx-${platform}-${arch}`;
  const candidates: string[] = [];
  // The plugin process runs `.../app.asar/node_modules/@getpaseo/server/.../plugin-process.js`; native files sit in `app.asar.unpacked`.
  const asar = entry?.match(/^(.*?)app\.asar[\\/]/);
  if (asar) candidates.push(join(`${asar[1]}app.asar.unpacked`, "node_modules", pkg, "sherpa-onnx.node"));
  if (entry) {
    // An npm-installed daemon: the package resolves from `@getpaseo/server`.
    try {
      candidates.push(join(createRequire(entry).resolve(`${pkg}/package.json`), "..", "sherpa-onnx.node"));
    } catch {
      // Not installed there.
    }
  }
  if (platform === "darwin") candidates.push(join("/Applications/Paseo.app/Contents/Resources/app.asar.unpacked/node_modules", pkg, "sherpa-onnx.node"));
  return [...new Set(candidates)];
}

/** The Parakeet model's folder when all its files are there. */
export function parakeetModelDir(home: string = process.env.PASEO_HOME || join(homedir(), ".paseo")): string | null {
  const root = join(home, "models", "local-speech");
  const named = join(root, PARAKEET_MODEL);
  const complete = (dir: string) => PARAKEET_FILES.every((file) => existsSync(join(dir, file)));
  if (complete(named)) return named;
  try {
    for (const name of readdirSync(root)) {
      if (/parakeet/i.test(name) && complete(join(root, name))) return join(root, name);
    }
  } catch {
    // No models folder.
  }
  return null;
}

/** The parts of sherpa-onnx's addon this uses. */
type SherpaAddon = {
  createOfflineRecognizer(config: unknown): unknown;
  createOfflineRecognizerAsync?(config: unknown): Promise<unknown>;
  createOfflineStream(recognizer: unknown): unknown;
  acceptWaveformOffline(stream: unknown, wave: { samples: Float32Array; sampleRate: number }): void;
  decodeOfflineStream(recognizer: unknown, stream: unknown): void;
  decodeOfflineStreamAsync?(recognizer: unknown, stream: unknown): Promise<unknown>;
  getOfflineStreamResultAsJson(stream: unknown): string;
};

function loadAddon(candidates: string[]): SherpaAddon {
  let lastError: unknown = null;
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      return createRequire(path)(path) as SherpaAddon;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(lastError ? `Paseo's speech runtime would not load (${lastError instanceof Error ? lastError.message : String(lastError)})` : "Paseo's speech runtime was not found; is the Paseo app installed?");
}

/** A recognizer over Parakeet with sherpa-onnx's addon: decodes run one at a time, off the event loop where the addon can. */
export function parakeetRecognizer(addon: SherpaAddon, handle: unknown): SpeechRecognizer {
  let queue: Promise<unknown> = Promise.resolve();
  const decode = async (samples: Float32Array, sampleRate: number): Promise<string> => {
    const stream = addon.createOfflineStream(handle);
    addon.acceptWaveformOffline(stream, { samples, sampleRate });
    if (addon.decodeOfflineStreamAsync) await addon.decodeOfflineStreamAsync(handle, stream);
    else addon.decodeOfflineStream(handle, stream);
    const result = JSON.parse(addon.getOfflineStreamResultAsJson(stream)) as { text?: unknown };
    return typeof result.text === "string" ? result.text.trim() : "";
  };
  return {
    transcribe(samples, sampleRate) {
      const run = queue.then(() => decode(samples, sampleRate));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

/** Paseo's local model with the app's runtime, loaded on first use and let go when idle. */
export function createLocalSpeech(options: { candidates?: () => string[]; modelDir?: () => string | null; load?: (candidates: string[]) => SherpaAddon; idleMs?: number } = {}): SpeechEngine {
  const candidates = options.candidates ?? (() => sherpaAddonCandidates());
  const modelDir = options.modelDir ?? (() => parakeetModelDir());
  const load = options.load ?? loadAddon;
  const idleMs = options.idleMs ?? IDLE_RELEASE_MS;
  let loading: Promise<SpeechRecognizer> | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  const touch = () => {
    if (idle) clearTimeout(idle);
    // Dropping the reference lets the addon's finalizer free the model.
    idle = setTimeout(() => { loading = null; idle = null; }, idleMs);
    (idle as { unref?(): void }).unref?.();
  };
  const open = async (): Promise<SpeechRecognizer> => {
    const dir = modelDir();
    if (!dir) throw new Error("Paseo's local speech model is not downloaded; turn on local dictation in Paseo's settings");
    const addon = load(candidates());
    const config = {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: join(dir, "encoder.int8.onnx"), decoder: join(dir, "decoder.int8.onnx"), joiner: join(dir, "joiner.int8.onnx") },
        tokens: join(dir, "tokens.txt"),
        numThreads: 2,
        provider: "cpu",
        debug: 0,
        modelType: "nemo_transducer",
      },
      decodingMethod: "greedy_search",
    };
    const handle = addon.createOfflineRecognizerAsync ? await addon.createOfflineRecognizerAsync(config) : addon.createOfflineRecognizer(config);
    return parakeetRecognizer(addon, handle);
  };
  return {
    recognizer() {
      if (!loading) {
        const attempt = open();
        loading = attempt;
        // A failed load is tried again next time (the model may be downloaded by then).
        attempt.catch(() => { if (loading === attempt) loading = null; });
      }
      touch();
      return loading;
    },
  };
}

/** The RPC's work: base64 PCM16 in, the transcript (or one short line of why not) out. */
export async function transcribeDictation(input: { pcm16: string; sampleRate: number }, speech: SpeechEngine): Promise<{ text: string; error?: string }> {
  const samples = pcm16ToFloat32(Buffer.from(input.pcm16, "base64"));
  // Under a tenth of a second is a stray click, not speech.
  if (samples.length < input.sampleRate / 10) return { text: "" };
  try {
    const recognizer = await speech.recognizer();
    return { text: await recognizer.transcribe(samples, input.sampleRate) };
  } catch (error) {
    return { text: "", error: error instanceof Error ? error.message : String(error) };
  }
}

export function registerDictationServer(server: PluginServerContext, speech: SpeechEngine = createLocalSpeech()): void {
  server.handle(dictationTranscribeRpc, (input) => transcribeDictation(input, speech));
}
