import React from "react";
import { Image, type TextProps, type TextStyle } from "react-native";
import { customEmojiParts } from "../../../shared/slack-emoji";
import { openLink } from "../../components/open-link";
import { TaskText as Text } from "../typography";

const URL = /https?:\/\/[^\s<>()"'\]]+[^\s<>()"'\].,;:!?]/g;

/** The text split into plain runs and URLs, in order. */
export function linkParts(text: string): Array<{ text: string; url?: string }> {
  const parts: Array<{ text: string; url?: string }> = [];
  let last = 0;
  for (const match of text.matchAll(URL)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({ text: match[0], url: match[0] });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Text whose URLs open in the browser when pressed, underlined in the link colour; `emoji` (a Slack workspace's custom ones) draws `:name:` as its image. */
export function LinkedText(props: TextProps & { text: string; linkColor: string; style?: TextStyle | TextStyle[]; emoji?: Readonly<Record<string, string>> }) {
  const { text, linkColor, emoji, ...rest } = props;
  const plain = (run: string, key: number) => {
    if (!emoji || !run.includes(":")) return run;
    return customEmojiParts(run, emoji).map((part, index) =>
      part.image ? (
        <Image key={`${key}-${index}`} source={{ uri: part.image }} accessibilityLabel={part.text} resizeMode="contain"
          style={{ width: 18, height: 18, marginBottom: -4 }} />
      ) : (
        <React.Fragment key={`${key}-${index}`}>{part.text}</React.Fragment>
      ),
    );
  };
  return (
    <Text {...rest}>
      {linkParts(text).map((part, index) =>
        part.url ? (
          <Text
            key={index}
            accessibilityRole="link"
            onPress={(event) => { event.stopPropagation?.(); openLink(part.url!); }}
            style={{ color: linkColor, textDecorationLine: "underline" }}
          >
            {part.text}
          </Text>
        ) : (
          <React.Fragment key={index}>{plain(part.text, index)}</React.Fragment>
        ),
      )}
    </Text>
  );
}
