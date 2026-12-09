import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, Platform, View, type StyleProp, type ViewStyle } from "react-native";

/**
 * This fork: on Android, the part of this view the keyboard covers, as
 * bottom padding, so a box near the bottom rises above the keyboard. The
 * Paseo app draws edge to edge and moves only its own composer, so the window
 * does not shrink for the board. Measured, not assumed: where the window does
 * shrink the overlap is 0. A ScrollView inside, now shorter, keeps its focused
 * box in view. Elsewhere it is a plain View.
 */
export function KeyboardRoom(props: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const ref = useRef<View>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "android" || typeof Keyboard?.addListener !== "function") return;
    const show = Keyboard.addListener("keyboardDidShow", (event) => {
      const top = event?.endCoordinates?.screenY;
      const view = ref.current as unknown as { measureInWindow?(done: (x: number, y: number, width: number, height: number) => void): void } | null;
      if (typeof top !== "number" || !view?.measureInWindow) return;
      view.measureInWindow((_x, y, _width, height) => setRoom(Math.max(0, Math.round(y + height - top))));
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => setRoom(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return (
    <View ref={ref} collapsable={false} testID={props.testID} style={[props.style, room > 0 ? { paddingBottom: room } : null]}>
      {props.children}
    </View>
  );
}
