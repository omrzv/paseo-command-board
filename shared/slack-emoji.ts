import { EMOJI_BY_NAME } from "./slack-emoji-names";

const TONES: Readonly<Record<string, string>> = {"skin-tone-2": "🏻", "skin-tone-3": "🏼", "skin-tone-4": "🏽", "skin-tone-5": "🏾", "skin-tone-6": "🏿"};

/**
 * Slack writes emoji as `:name:` (and skin tones as a following `:skin-tone-N:`).
 * Known names become the emoji; a workspace's custom ones stay as written.
 */
export function slackEmoji(text: string): string {
  if (!text.includes(":")) return text;
  return text.replace(/:([a-z0-9_+'-]+):(?::(skin-tone-[2-6]):)?/gi, (whole, name: string, tone?: string) => {
    const emoji = EMOJI_BY_NAME[name.toLowerCase()];
    if (!emoji) return whole;
    return tone && TONES[tone] ? emoji.replace(/\uFE0F/g, "") + TONES[tone] : emoji;
  });
}

/**
 * A workspace's custom emoji from Slack's `emoji.list` (name → image URL or "alias:other"),
 * resolved: each name to an image URL, or to a standard emoji when it is an alias of one.
 */
export function resolveCustomEmoji(raw: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of Object.keys(raw)) {
    let value = raw[name];
    for (let hops = 0; typeof value === "string" && value.startsWith("alias:") && hops < 5; hops++) {
      const target = value.slice(6);
      value = raw[target] ?? EMOJI_BY_NAME[target];
    }
    if (typeof value === "string" && (/^https:\/\//.test(value) || !value.startsWith("alias:"))) out[name] = value;
  }
  return out;
}

/** Text split around custom emoji: plain runs, and `{ image }` where a custom one stands (`:name:`). */
export function customEmojiParts(text: string, custom: Readonly<Record<string, string>>): Array<{ text: string; image?: string }> {
  const parts: Array<{ text: string; image?: string }> = [];
  let last = 0;
  for (const match of text.matchAll(/:([a-z0-9_+'-]+):/gi)) {
    const value = custom[match[1]!];
    if (!value) continue;
    const at = match.index ?? 0;
    if (at < last) continue;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push(/^https:\/\//.test(value) ? { text: match[0], image: value } : { text: value });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts.reduce<Array<{ text: string; image?: string }>>((merged, part) => {
    const prev = merged[merged.length - 1];
    if (prev && !prev.image && !part.image) prev.text += part.text; else merged.push({ ...part });
    return merged;
  }, []);
}
