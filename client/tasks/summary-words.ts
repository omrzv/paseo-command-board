/** This fork: the details' summary is at most this many words (older, longer ones are cut with an ellipsis). */
export const SUMMARY_WORDS = 10;

export function clampWords(text: string, max = SUMMARY_WORDS): string {
  const words = text.trim().split(/\s+/);
  if (words.length <= max) return text.trim();
  return `${words.slice(0, max).join(" ").replace(/[,;:.\-\u2013\u2014]+$/u, "")}\u2026`;
}
