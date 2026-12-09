import { useEffect, useRef } from "react";
import { BackHandler, Platform } from "react-native";

/**
 * This fork: Android's Back button (and back gesture) closes what the board
 * drew over itself — the Assistant, Catch up, a Slack / Mine / Team / Keys
 * view, the search — instead of leaving the board. Registered only while
 * `active`, so whatever opens later (a host sheet, another overlay) gets
 * Back first: Android asks the newest listener first.
 */
export function useAndroidBack(active: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!active || Platform.OS !== "android" || typeof BackHandler?.addEventListener !== "function") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { latest.current(); return true; });
    return () => subscription.remove();
  }, [active]);
}
