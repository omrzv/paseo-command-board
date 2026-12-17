import { Platform } from "react-native";
import { nextThemeSettings } from "./theme-switch-model";

/**
 * This fork: the board's light / dark button. Paseo gives plugins no way to
 * set its theme, so this changes `theme` in Paseo's own saved app settings
 * (`@paseo:app-settings`, the key its Appearance settings write) and reloads
 * the window, which then opens in the other mode. The dark theme last used
 * (dark, zinc, midnight, …) is remembered, so switching back returns to it.
 * Web and desktop only: the phone app keeps its settings elsewhere.
 */
const APP_SETTINGS = "@paseo:app-settings";
const LAST_DARK = "control-room.lastDarkTheme";

export function canSwitchTheme(): boolean {
  return Platform.OS === "web" && typeof window !== "undefined" && typeof localStorage !== "undefined";
}

export function switchTheme(isDark: boolean): void {
  if (!canSwitchTheme()) return;
  let settings: Record<string, unknown> = {};
  try {
    const raw = localStorage.getItem(APP_SETTINGS);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) settings = parsed as Record<string, unknown>;
  } catch {
    // Start from the defaults.
  }
  const next = nextThemeSettings(settings, isDark, localStorage.getItem(LAST_DARK));
  if (next.rememberDark) localStorage.setItem(LAST_DARK, next.rememberDark);
  localStorage.setItem(APP_SETTINGS, JSON.stringify(next.settings));
  window.location.reload();
}
