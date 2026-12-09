import React, { forwardRef, useState } from "react";
import { Platform, TextInput, type StyleProp, type TextInputProps, type TextStyle } from "react-native";
import { SheetTextInput } from "./sheet-text-input";

/**
 * This fork: a text box that wraps to a new line and grows with what you type, up to `maxHeight`, then scrolls.
 * On a computer Enter sends (`onSubmit`) and Shift+Enter starts a new line.
 */
export const GrowingInput = forwardRef<TextInput, Omit<TextInputProps, "multiline" | "style"> & { minHeight?: number; maxHeight?: number; onSubmit?(): void; style?: StyleProp<TextStyle> }>(
  function GrowingInput({ minHeight = 34, maxHeight = 160, onSubmit, style, onContentSizeChange, onKeyPress, ...rest }, ref) {
    const [content, setContent] = useState(minHeight);
    const height = Math.min(maxHeight, Math.max(minHeight, content));
    return (
      <SheetTextInput
        ref={ref}
        {...rest}
        multiline
        onContentSizeChange={(event) => {
          setContent(Math.ceil(event.nativeEvent.contentSize.height));
          onContentSizeChange?.(event);
        }}
        onKeyPress={(event) => {
          onKeyPress?.(event);
          if (!onSubmit || Platform.OS !== "web") return;
          const native = event.nativeEvent as unknown as { key: string; shiftKey?: boolean; isComposing?: boolean };
          if (native.key === "Enter" && !native.shiftKey && !native.isComposing) {
            (event as unknown as { preventDefault?(): void }).preventDefault?.();
            onSubmit();
          }
        }}
        style={[{ textAlignVertical: "top" }, style, { minHeight, height, maxHeight }]}
      />
    );
  },
);
