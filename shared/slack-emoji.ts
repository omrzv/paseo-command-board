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
