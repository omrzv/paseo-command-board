import React, { forwardRef } from "react";
import { TextInput as NativeTextInput, type TextInputProps } from "react-native";
import * as HostUi from "@getpaseo/plugin/client/ui";

/**
 * This fork: the host's TextInput where there is one. Inside the phone's
 * bottom sheets it tells the sheet which box has focus, so the sheet lifts it
 * above the keyboard (a plain TextInput stays under it on Android).
 * Elsewhere it is React Native's own.
 */
type Input = React.ComponentType<TextInputProps & React.RefAttributes<NativeTextInput>>;

function hostTextInput(): Input {
  try {
    return (HostUi as unknown as { TextInput?: Input }).TextInput ?? NativeTextInput;
  } catch {
    return NativeTextInput;
  }
}

export const SheetTextInput = forwardRef<NativeTextInput, TextInputProps>(function SheetTextInput(props, ref) {
  const Input = hostTextInput();
  return <Input {...props} ref={ref} />;
});
