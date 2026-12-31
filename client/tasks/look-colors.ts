/**
 * This fork's look: what a tag's colour becomes on the board (no React Native
 * here, so node tests can use it). Worked out in OKLCH, where a hue keeps its
 * character when it gets darker: yellow stays yellow instead of turning brown.
 */
type Rgb = [number, number, number];

function rgbOf(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encoded = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

export function toOklch(hex: string): { l: number; c: number; h: number } | null {
  const rgb = rgbOf(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(linear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: Math.hypot(a, bb), h: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360 };
}

function linearOf(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
}

/** The colour, with as much of its chroma as a screen can show. */
export function fromOklch(l: number, c: number, h: number): string {
  let chroma = c;
  let rgb = linearOf(l, chroma, h);
  while (chroma > 0.001 && rgb.some((v) => v < -0.0005 || v > 1.0005)) {
    chroma *= 0.96;
    rgb = linearOf(l, chroma, h);
  }
  return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(1, encoded(Math.max(0, v)))) * 255).toString(16).padStart(2, "0")).join("")}`;
}

export function contrastRatio(one: string, two: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = (rgbOf(hex) ?? [0, 0, 0]).map(linear) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [luminance(one), luminance(two)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}

export interface LookColors {
  /** The filled card: white text reads on it. */
  solid: string;
  /** The tag's name as text on the board's background or on its own wash. */
  ink: string;
  /** The dot, the checkbox, the spinner. */
  dot: string;
}

/** White text on a filled card reads at least this well. */
export const SOLID_CONTRAST = 4;
/** A card without a tag, and brown tags: dark orange looks dirty as a fill. */
const SLATE = { c: 0.045, h: 258 };
const cache = new Map<string, LookColors>();

export function lookColors(color: string | null | undefined, isDark: boolean): LookColors {
  const key = `${color ?? ""}|${isDark}`;
  const known = cache.get(key);
  if (known) return known;
  const from = color ? toOklch(color) : null;
  const dull = !from || from.c < 0.075;
  const h = dull ? SLATE.h : from.h;
  const c = !from ? 0.02 : dull ? SLATE.c : Math.max(from.c, 0.15);
  let l = dull ? 0.5 : 0.66;
  let solid = fromOklch(l, c, h);
  while (l > 0.3 && contrastRatio(solid, "#ffffff") < SOLID_CONTRAST) {
    l -= 0.01;
    solid = fromOklch(l, c, h);
  }
  const out = { solid, ink: fromOklch(isDark ? 0.8 : 0.43, c * 0.85, h), dot: fromOklch(isDark ? Math.max(l, 0.62) : l, c, h) };
  cache.set(key, out);
  return out;
}

/** How much of the solid colour a review card's wash takes. */
export const WASH = { light: 0.2, dark: 0.3 } as const;
