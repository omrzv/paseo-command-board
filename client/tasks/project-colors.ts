/** Project colours, tuned per theme (no React Native here, so node tests can use it). */

function channels(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1] ?? "", 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** A project colour for text: as is on dark; on light, darker the paler it is, so yellow and cyan still read. */
export function projectInk(color: string, isDark: boolean): string {
  const rgb = channels(color);
  if (!rgb || isDark) return color;
  const [r, g, b] = rgb;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const darken = Math.max(0.12, Math.min(0.5, (luminance - 0.35) * 1.1));
  return toHex([r * (1 - darken), g * (1 - darken), b * (1 - darken)]);
}

/**
 * The side panels' own shade: plain grey, no hue (coloured tints looked off).
 * Light themes go a step darker, dark themes a step lighter; the Assistant a little more than the sidebar.
 */
export function panelShade(isDark: boolean, panel: "sidebar" | "assistant"): { toward: string; amount: number } {
  const amount = panel === "assistant" ? (isDark ? 0.045 : 0.05) : isDark ? 0.03 : 0.03;
  return { toward: isDark ? "#ffffff" : "#000000", amount };
}
