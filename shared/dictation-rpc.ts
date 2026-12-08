import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The longest recording the reply box sends: two minutes of 16 kHz PCM16 is 3.84 MB, 5.12 MB as base64. */
export const DICTATION_MAX_SECONDS = 120;

/**
 * This fork: speech to text for the reply box's dictate button. The client
 * records 16 kHz mono 16-bit PCM and sends it whole; the daemon's machine
 * transcribes it with Paseo's own local speech model (no network). `error`
 * is one short line the button shows when it cannot.
 */
export const dictationTranscribeRpc = defineRpc({
  name: "dictation.transcribe",
  input: z.object({ pcm16: z.string().max(Math.ceil((DICTATION_MAX_SECONDS + 5) * 16000 * 2 * 4 / 3) + 8), sampleRate: z.number().int().min(8000).max(48000) }),
  output: z.object({ text: z.string(), error: z.string().optional() }),
});
