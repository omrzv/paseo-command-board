/**
 * This fork: the pure parts of the reply box's dictation: turning the
 * microphone's float samples into the 16 kHz mono 16-bit PCM the daemon's
 * speech model takes, putting the transcript in at the caret, and the
 * button's states. The recording itself is in `dictate-button.tsx`.
 */

/** The rate the daemon's speech model (and Paseo's own dictation) takes. */
export const DICTATION_RATE = 16000;

/**
 * Resamples mono samples. Going down, each output sample is the mean of the
 * input samples it covers (a box filter, enough against aliasing for speech
 * at 48 or 44.1 kHz to 16 kHz); going up, it interpolates linearly.
 */
export function downsample(samples: Float32Array, fromRate: number, toRate: number = DICTATION_RATE): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples.slice();
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(length);
  if (ratio < 1) {
    for (let i = 0; i < length; i++) {
      const at = i * ratio;
      const left = Math.floor(at);
      const right = Math.min(samples.length - 1, left + 1);
      const weight = at - left;
      out[i] = (samples[left] ?? 0) * (1 - weight) + (samples[right] ?? 0) * weight;
    }
    return out;
  }
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j] ?? 0;
    out[i] = sum / (end - start);
  }
  return out;
}

/** Float samples in [-1, 1] as little-endian signed 16-bit PCM; louder samples are clipped. */
export function encodePcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const value = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    bytes[i * 2] = value & 0xff;
    bytes[i * 2 + 1] = (value >> 8) & 0xff;
  }
  return bytes;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes as base64, without `btoa` (absent on some engines) or a string per byte. */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let line = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const triple = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    line += BASE64[(triple >> 18) & 63]! + BASE64[(triple >> 12) & 63]! + (b === undefined ? "=" : BASE64[(triple >> 6) & 63]!) + (c === undefined ? "=" : BASE64[triple & 63]!);
    if (line.length >= 8192) { parts.push(line); line = ""; }
  }
  parts.push(line);
  return parts.join("");
}

/** Joins recorded chunks into one buffer. */
export function concatSamples(chunks: readonly Float32Array[]): Float32Array {
  let length = 0;
  for (const chunk of chunks) length += chunk.length;
  const out = new Float32Array(length);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

/**
 * The draft with `spoken` put in at the selection (replacing what is
 * selected), spaced from the words on either side; `caret` is just after it.
 * Without a known selection it goes at the end.
 */
export function insertAtCaret(text: string, selection: { start: number; end: number } | null, spoken: string): { text: string; caret: number } {
  const words = spoken.trim();
  const start = Math.max(0, Math.min(text.length, selection?.start ?? text.length));
  const end = Math.max(start, Math.min(text.length, selection?.end ?? start));
  if (!words) return { text, caret: end };
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) ? " " : "";
  const inserted = lead + words + trail;
  return { text: before + inserted + after, caret: before.length + lead.length + words.length };
}

/** The dictate button's states. `error` is the last attempt's one-line reason, cleared by the next press. */
export type DictationState =
  | { phase: "idle"; error?: string }
  | { phase: "starting" }
  | { phase: "recording"; startedAt: number }
  | { phase: "transcribing" };

export type DictationEvent =
  | { type: "press" }
  | { type: "started"; at: number }
  | { type: "transcribed" }
  | { type: "failed"; error: string }
  | { type: "cancel" };

/**
 * One step: idle → (press) starting → (started) recording → (press)
 * transcribing → (transcribed) idle. A failure anywhere returns to idle with
 * its reason; cancel (Esc) returns to idle quietly. A press while starting
 * or transcribing does nothing.
 */
export function dictationStep(state: DictationState, event: DictationEvent): DictationState {
  switch (event.type) {
    case "press":
      if (state.phase === "idle") return { phase: "starting" };
      if (state.phase === "recording") return { phase: "transcribing" };
      return state;
    case "started":
      return state.phase === "starting" ? { phase: "recording", startedAt: event.at } : state;
    case "transcribed":
      return state.phase === "transcribing" ? { phase: "idle" } : state;
    case "failed":
      return state.phase === "idle" ? state : { phase: "idle", error: event.error };
    case "cancel":
      return { phase: "idle" };
  }
}

/** Whole seconds as m:ss. */
export function recordingClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
