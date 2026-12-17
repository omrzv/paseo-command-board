/** This fork: the app settings the light / dark button writes (`theme-switch.ts`). */

/** The settings with the other mode: `isDark` is what the board draws now. */
export function nextThemeSettings(settings: Record<string, unknown>, isDark: boolean, lastDark: string | null): { settings: Record<string, unknown>; rememberDark: string | null } {
  const current = typeof settings.theme === "string" ? settings.theme : "auto";
  if (isDark) {
    const rememberDark = current !== "auto" && current !== "light" ? current : null;
    return { settings: { ...settings, theme: "light", pluginThemeId: null }, rememberDark };
  }
  return { settings: { ...settings, theme: lastDark && lastDark !== "light" ? lastDark : "dark", pluginThemeId: null }, rememberDark: null };
}
