import React, { useRef } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { useHover } from "../ui/use-hover";

/** This fork: a box that knows whether the pointer is over it (web), for clipped text to open in full on hover. */
export function HoverBox(props: { testID?: string; style?: StyleProp<ViewStyle>; render(hovered: boolean): React.ReactNode }) {
  const ref = useRef<View>(null);
  const { hovered } = useHover(ref);
  return <View ref={ref} testID={props.testID} style={props.style}>{props.render(hovered)}</View>;
}
