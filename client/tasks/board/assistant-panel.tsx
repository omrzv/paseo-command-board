import React, { useEffect, useRef, useState } from "react";
import { useAndroidBack } from "../phone/android-back";
import { KeyboardRoom } from "../phone/keyboard-room";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from "react-native";
import { useCatchUpOpen } from "./catch-up";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useRpc } from "@getpaseo/plugin/client";
import { assistantHealthRpc, assistantRestartRpc } from "../../../shared/assistant-health-rpc";
import { openOverseer, useOverseerId } from "../data/checkbacks";
import { pendingCount, shownDrafts, useOutbox } from "../data/assistant-outbox";
import { useConversationFeed } from "../data/use-conversation";
import { useAgentReply } from "../actions/agent-reply";
import { AgentConversation } from "../cards/conversation";
import { AskCard } from "../cards/ask-card";
import { KEEP_CHAT_IN_VIEW, ReplyBox, type ReplyImage } from "../cards/detail-cards";
import { OutboxCard } from "../cards/outbox-card";
import { taskTokens, type TaskTokens } from "../cards/tokens";
import { mix } from "../../components/theme-tokens";
import { panelShade } from "../project-colors";
import { tipProps } from "../cards/card-hints";
import { turnRunning, type TaskCard } from "../model";
import { TaskText as Text, HOST_FONT as F } from "../typography";
import { RoundButton } from "./board-parts";
import { showOverseer } from "./overseer-button";
import { newLook } from "../look";
import { setAssistantOpen, setAssistantWide, setPhoneAssistantOpen, toggleAssistant, useAssistantKey, useAssistantOpen, useAssistantWide, usePhoneAssistantOpen } from "./assistant-state";
import type { BoardController } from "./use-board";

/**
 * This fork: the Assistant (the board's Overseer agent, `server/overseer.ts`),
 * one press from anywhere on the board. On a computer its chat is a column
 * docked at the board's right edge, open beside the details without touching
 * which card they show; "`" or the toolbar's button opens and closes it, and
 * web remembers which (`assistant-state.ts`). On a phone a round button opens
 * it over the board. The panel is the Assistant's conversation, what it waits
 * on (a permission, its ask, its drafts) and the reply box.
 */

export const ASSISTANT_WIDTH = 400;
const OUTBOX_POLL_MS = 4_000;
const BADGE_POLL_MS = 30_000;

/** The toolbar's button: opens and closes the docked panel; a count shows drafts waiting for you. */
export function AssistantButton(props: { theme: PluginTheme; size?: number; iconSize?: number }) {
  const open = useAssistantOpen();
  const { drafts } = useOutbox(!open, BADGE_POLL_MS);
  const waiting = open ? 0 : pendingCount(drafts);
  return (
    <RoundButton icon="Sparkles" label="Assistant" tip={`${open ? "Hide" : "Show"} the Assistant (\`)`} theme={props.theme} onPress={toggleAssistant}
      active={open} selected={open} badge={waiting || undefined} size={props.size} iconSize={props.iconSize} testID="board-assistant-button" />
  );
}

/** A round floating button, for boards without the desktop toolbar (phone, tablet). */
export function AssistantFab(props: { theme: PluginTheme; onPress(): void; open: boolean; style?: object }) {
  const tokens = taskTokens(props.theme);
  const { drafts } = useOutbox(!props.open, BADGE_POLL_MS);
  const waiting = props.open ? 0 : pendingCount(drafts);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.open ? "Hide the Assistant" : "Show the Assistant"} onPress={props.onPress} testID="assistant-fab"
      style={[{ position: "absolute", width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", backgroundColor: tokens.accent, zIndex: 20,
        ...(Platform.OS === "web" ? ({ boxShadow: tokens.popoverShadow } as object) : { elevation: 4 }) }, props.style]}>
      <Icon name={props.open ? "X" : "Sparkles"} size={20} color="#ffffff" />
      {waiting ? (
        <View testID="assistant-fab-count" style={{ position: "absolute", top: -2, right: -2, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: tokens.status.warning }}>
          <Text style={{ fontSize: F.sm, fontWeight: "700", color: "#ffffff" }}>{waiting}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** A tablet's: the round button at the bottom left, opening the docked column. */
export function TabletAssistantFab(props: { theme: PluginTheme }) {
  const open = useAssistantOpen();
  return <AssistantFab theme={props.theme} open={open} onPress={toggleAssistant} style={{ left: 16, bottom: 24 }} />;
}

/** The desktop column at the board's right edge, while open; "`" toggles it while the board is on screen. */
export function AssistantColumn(props: { board: BoardController; theme: PluginTheme; touch: boolean }) {
  const open = useAssistantOpen();
  useAssistantKey(props.board.visible && !props.touch);
  const wide = useAssistantWide();
  // This fork's look: the chat floats in the corner (`AssistantCorner`); this column is its wide form.
  const corner = newLook() && !props.touch;
  if (!open || (corner && !wide)) return null;
  const tokens = taskTokens(props.theme);
  return (
    <View testID="assistant-column" style={{ width: ASSISTANT_WIDTH, minHeight: 0, borderLeftWidth: 1, borderLeftColor: tokens.card.border, backgroundColor: mix(props.theme.colors.surface0, panelShade(tokens.isDark, "assistant").toward, panelShade(tokens.isDark, "assistant").amount) }}>
      <AssistantPanel board={props.board} theme={props.theme} touch={props.touch} onClose={() => setAssistantOpen(false)} resize={corner ? { wide: true, onPress: () => setAssistantWide(false) } : undefined} />
    </View>
  );
}

/** What the Assistant holds for the person: drafts to send, a request to allow, a question. */
export function useAssistantWaiting(board: BoardController, polling: boolean): number {
  const { drafts } = useOutbox(polling, BADGE_POLL_MS);
  const { card } = useAssistantCard(board);
  return pendingCount(drafts) + (card?.permission ? 1 : 0) + (card?.ask && card.ask.kind !== "done" && card.ask.kind !== "working" ? 1 : 0);
}

/** This fork's look: a pill in the board's bottom right corner that opens the chat there; beside an open details panel it is a round button. */
export function AssistantCorner(props: { board: BoardController; theme: PluginTheme; /** How much of the right edge the details cover. */ cover: number }) {
  const open = useAssistantOpen();
  const wide = useAssistantWide();
  const waiting = useAssistantWaiting(props.board, !open);
  const tokens = taskTokens(props.theme);
  const catchingUp = useCatchUpOpen();
  if (catchingUp || (open && wide)) return null;
  const right = props.cover + 14;
  if (open) {
    return (
      <View testID="assistant-chat" style={{ position: "absolute", right, bottom: 14, width: 340, height: 440, zIndex: 25, borderRadius: 12, overflow: "hidden", borderWidth: 1, borderColor: tokens.card.border, backgroundColor: tokens.isDark ? tokens.surface1 : tokens.surface0, boxShadow: "0 12px 40px rgba(0,0,0,.22), 0 2px 8px rgba(0,0,0,.12)" }}>
        <AssistantPanel board={props.board} theme={props.theme} touch={false} onClose={() => setAssistantOpen(false)} resize={{ wide: false, onPress: () => setAssistantWide(true) }} />
      </View>
    );
  }
  const round = props.cover > 0;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Show the Assistant${waiting ? `, ${waiting} waiting for you` : ""}`} testID="board-assistant-button" onPress={toggleAssistant} {...tipProps("Show the Assistant (`)")}
      style={{ position: "absolute", right, bottom: 14, zIndex: 25, height: 34, ...(round ? { width: 34 } : { paddingHorizontal: 12 }), borderRadius: 17, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, backgroundColor: tokens.foreground, boxShadow: "0 4px 14px rgba(0,0,0,.25)" }}>
      <Icon name="Sparkles" size={15} color={tokens.surface0} />
      {round ? null : <Text style={{ fontSize: 14, fontWeight: "600", color: tokens.surface0 }}>Assistant</Text>}
      {waiting ? (
        <View testID="assistant-waiting-count" style={{ ...(round ? { position: "absolute" as const, top: -3, right: -3 } : null), minWidth: 17, height: 17, paddingHorizontal: 4, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: "#dc3a2a" }}>
          <Text style={{ fontSize: 12, fontWeight: "700", color: "#ffffff" }}>{waiting}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** The phone's: a round button over every lane, and the panel over the whole board while open. */
export function PhoneAssistant(props: { board: BoardController; theme: PluginTheme }) {
  const open = usePhoneAssistantOpen();
  const setOpen = setPhoneAssistantOpen;
  // Kept by the module, so the chat does not greet the next time the board opens.
  useEffect(() => () => setPhoneAssistantOpen(false), []);
  // On Android the button's elevation would draw it over Catch up's deck (and its Back): it waits while the deck is open.
  const catchingUp = useCatchUpOpen();
  // Android's Back closes the Assistant, not the board.
  useAndroidBack(open && props.board.visible, () => setOpen(false));
  return (
    <>
      {open ? (
        <View testID="assistant-sheet" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 19, backgroundColor: mix(props.theme.colors.surface0, panelShade(taskTokens(props.theme).isDark, "assistant").toward, panelShade(taskTokens(props.theme).isDark, "assistant").amount) }}>
          {/* The reply box sits at the bottom: it rises with the keyboard instead of hiding under it (iOS: KeyboardAvoidingView; Android: KeyboardRoom). */}
          <KeyboardRoom style={{ flex: 1 }}>
            <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} enabled={Platform.OS === "ios"} style={{ flex: 1 }}>
              <AssistantPanel board={props.board} theme={props.theme} touch onClose={() => setOpen(false)} />
            </KeyboardAvoidingView>
          </KeyboardRoom>
        </View>
      ) : null}
      {open || catchingUp || newLook() ? null : <AssistantFab theme={props.theme} open={false} onPress={() => setOpen(true)} style={{ left: 16, bottom: 24 }} />}
    </>
  );
}

/** The Assistant's card, once the board has it. */
function useAssistantCard(board: BoardController): { id: string | null; card: TaskCard | undefined } {
  const id = useOverseerId();
  return { id, card: id ? board.cardById(id) : undefined };
}

/** An Assistant started before learns its new role the first time the panel shows it (the server does it once). */
const confirmed = new Set<string>();

export function AssistantPanel(props: { board: BoardController; theme: PluginTheme; touch: boolean; onClose(): void; /** This fork's look: between the corner chat and the docked column. */ resize?: { wide: boolean; onPress(): void } }) {
  const { board, theme } = props;
  const tokens = taskTokens(theme);
  const toast = useToast();
  const { id, card } = useAssistantCard(board);
  const [starting, setStarting] = useState(false);
  const feed = useConversationFeed(board.paseo, card);
  const reply = useAgentReply(board.paseo);
  const { drafts, act, clear } = useOutbox(true, OUTBOX_POLL_MS);

  useEffect(() => {
    if (!id || confirmed.has(id)) return;
    confirmed.add(id);
    void openOverseer().catch(() => confirmed.delete(id));
  }, [id]);

  const start = () => {
    if (starting) return;
    setStarting(true);
    void openOverseer()
      .then(({ created }) => { if (created) toast.show?.("Starting your Assistant…"); })
      .catch((error: unknown) => toast.error(`Could not start the Assistant: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setStarting(false));
  };

  // This fork: with Paseo's tools off for agents the Assistant has no board_* tools; say so, and restart it once they are on.
  const health = useRpc(assistantHealthRpc);
  const restartRpc = useRpc(assistantRestartRpc);
  const [toolsState, setToolsState] = useState<{ paseoTools: boolean | null; needsRestart: boolean }>({ paseoTools: null, needsRestart: false });
  const [restarting, setRestarting] = useState(false);
  // This fork: on a phone, while you write, the banners and the drafts / asks step aside for the chat.
  const [composing, setComposing] = useState(false);
  const typing = composing && props.touch;
  // This fork: the panel's height on a phone, so a long message stops growing with a few lines of chat still above it.
  const [frame, setFrame] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const check = () => void health({}).then((result) => { if (live) setToolsState(result); }, () => undefined);
    check();
    const timer = setInterval(check, 15_000);
    return () => { live = false; clearInterval(timer); };
  }, [health, id]);
  const restart = () => {
    if (restarting) return;
    setRestarting(true);
    void restartRpc({})
      .then((result) => (result.ok ? toast.show?.("Starting a new Assistant…") : toast.error(`Could not restart the Assistant: ${result.error ?? "unknown error"}`)))
      .catch((error: unknown) => toast.error(`Could not restart the Assistant: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => setRestarting(false));
  };

  const running = card ? turnRunning(card) : false;
  const state = !card ? null : card.permission ? "Waiting for your OK" : running ? "Working…" : null;
  const shown = shownDrafts(drafts);
  const bypass = card?.modeLabel ? /bypass/i.test(card.modeLabel) : false;

  return (
    <View testID="assistant-panel" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, height: 44, borderBottomWidth: 1, borderBottomColor: tokens.card.border }}>
        <Icon name="Sparkles" size={16} color={tokens.accentText} />
        <Text style={{ fontSize: F.base, fontWeight: "700", color: tokens.foreground }}>Assistant</Text>
        {state ? <Text numberOfLines={1} style={{ flex: 1, fontSize: F.sm, color: card?.permission ? tokens.status.warning : tokens.foregroundMuted }}>{state}</Text> : <View style={{ flex: 1 }} />}
        {id && card ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Show in the details" {...tipProps("Show its card in the details")} onPress={() => showOverseer(id)} hitSlop={6} testID="assistant-show-details"
            style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Eye" size={15} color={tokens.foregroundMuted} />
          </Pressable>
        ) : null}
        {props.resize ? (
          <Pressable accessibilityRole="button" accessibilityLabel={props.resize.wide ? "Shrink to the corner" : "Expand the chat"} {...tipProps(props.resize.wide ? "Shrink to the corner" : "Expand")} onPress={props.resize.onPress} hitSlop={4} testID="assistant-resize"
            style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
            <Icon name={props.resize.wide ? "Minimize2" : "Maximize2"} size={14} color={tokens.foregroundMuted} />
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Close the Assistant" {...tipProps("Close (`)")} onPress={props.onClose} hitSlop={6} testID="assistant-close"
          style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
          <Icon name="X" size={16} color={tokens.foregroundMuted} />
        </Pressable>
      </View>
      {!card ? (
        <View testID="assistant-empty" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 }}>
          <Text style={{ fontSize: F.base, fontWeight: "600", color: tokens.foreground, textAlign: "center" }}>{id ? "Finding your Assistant…" : "Your Assistant"}</Text>
          <Text style={{ fontSize: F.sm, color: tokens.foregroundMuted, textAlign: "center" }}>
            Ask about anything on the board, have it draft Slack messages and calendar events (you send or save them), and keep your to-dos.
          </Text>
          {id ? null : (
            <Pressable accessibilityRole="button" onPress={start} disabled={starting} testID="assistant-start"
              style={{ height: 34, paddingHorizontal: 14, borderRadius: 8, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: tokens.accent, opacity: starting ? 0.6 : 1 }}>
              <Icon name={starting ? "Loader" : "Sparkles"} size={14} color="#ffffff" />
              <Text style={{ fontSize: F.sm, fontWeight: "700", color: "#ffffff" }}>Start the Assistant</Text>
            </Pressable>
          )}
        </View>
      ) : (
        <View style={{ flex: 1, minHeight: 0 }} onLayout={props.touch ? (event) => setFrame(Math.floor(event.nativeEvent.layout.height)) : undefined}>
          {!typing && (toolsState.paseoTools === false || toolsState.needsRestart) ? (
            <View testID="assistant-tools-off" style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: tokens.dangerSoft }}>
              <Icon name="TriangleAlert" size={13} color={tokens.warning} />
              <Text style={{ flex: 1, fontSize: F.sm, color: tokens.foreground }}>
                {toolsState.paseoTools === false ? "It can't see your board: turn on Paseo Settings → Inject Paseo tools, then restart it." : "Paseo tools are on now: restart it to load its board tools."}
              </Text>
              <Pressable accessibilityRole="button" onPress={restart} disabled={restarting} testID="assistant-restart" hitSlop={4}
                style={{ height: 26, paddingHorizontal: 9, borderRadius: 6, justifyContent: "center", backgroundColor: tokens.accent, opacity: restarting ? 0.6 : 1 }}>
                <Text style={{ fontSize: F.sm, fontWeight: "700", color: "#ffffff" }}>{restarting ? "Restarting…" : "Restart"}</Text>
              </Pressable>
            </View>
          ) : null}
          {bypass && !typing ? (
            <View testID="assistant-bypass" style={{ flexDirection: "row", gap: 6, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: tokens.dangerSoft }}>
              <Icon name="TriangleAlert" size={13} color={tokens.warning} />
              <Text style={{ flex: 1, fontSize: F.sm, color: tokens.foreground }}>
                It runs in Bypass mode (started before the Assistant's safer mode): switch its mode to Always Ask in its chat, or archive it and start a new one.
              </Text>
            </View>
          ) : null}
          <View style={{ flex: 1, minHeight: 0 }}>
            {feed ? <AgentConversation key={card.id} feed={feed} card={card} theme={theme} tokens={tokens} language={board.language} touch={props.touch} padH={12} testID="assistant-conversation" /> : null}
          </View>
          {!typing && (card.permission || (card.ask && card.ask.kind !== "done") || shown.length) ? (
            <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets testID="assistant-waiting" style={{ flexGrow: 0, maxHeight: "45%" }} contentContainerStyle={{ padding: 10, gap: 8 }}>
              {card.permission ? <PermissionRow card={card} board={board} tokens={tokens} /> : null}
              {card.ask && card.ask.kind !== "done" ? <AskCard ask={card.ask} agentId={card.id} tokens={tokens} language={board.language} padH={0} /> : null}
              {shown.map((draft) => <OutboxCard key={draft.id} draft={draft} tokens={tokens} act={act} onClear={clear} />)}
            </ScrollView>
          ) : null}
          <ReplyBox key={card.id} draftKey={`assistant:${card.id}`} docked onReply={(text: string, images: ReplyImage[]) => reply.reply(card, text, images)}
            tokens={tokens} language={board.language} running={running} label="Message your Assistant" placeholder="Ask, or tell it what to do…" onComposingChange={props.touch ? setComposing : undefined} fitWithin={typing && frame !== null ? frame - KEEP_CHAT_IN_VIEW : undefined} />
        </View>
      )}
    </View>
  );
}

/** What the Assistant asks permission for (a shell command, another tool): Allow or Deny here; a question or plan opens in the details. */
function PermissionRow(props: { card: TaskCard; board: BoardController; tokens: TaskTokens }) {
  const { card, tokens } = props;
  const permission = card.permission!;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const respond = (behavior: "allow" | "deny", actionId?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void props.board.paseo.agents.ref(card.id).respondToPermission({
      requestId: permission.requestId,
      response: behavior === "allow" ? { behavior, ...(actionId ? { selectedActionId: actionId } : {}) } : { behavior, ...(actionId ? { selectedActionId: actionId } : {}), message: "Denied from the board" },
    })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => { busyRef.current = false; setBusy(false); });
  };
  const inDetails = permission.kind === "question" || permission.kind === "plan";
  const actions = permission.actions.length ? permission.actions : [{ id: "", label: "Allow", behavior: "allow" as const, variant: "primary" as const }, { id: "", label: "Deny", behavior: "deny" as const, variant: "secondary" as const }];
  return (
    <View testID="assistant-permission" style={{ padding: 10, gap: 8, borderRadius: 8, borderWidth: 1, borderColor: tokens.status.warning }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
        <View style={{ paddingTop: 2 }}><Icon name="Hand" size={13} color={tokens.status.warning} /></View>
        <Text style={{ flex: 1, fontSize: F.sm, fontWeight: "600", color: tokens.foreground }}>{permission.title}</Text>
      </View>
      {permission.summary ? <Text numberOfLines={4} style={{ fontSize: F.sm, color: tokens.foregroundMuted, fontFamily: Platform.select({ web: "ui-monospace, Menlo, monospace", default: undefined }) }}>{permission.summary}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {inDetails ? (
          <Pressable accessibilityRole="button" onPress={() => showOverseer(card.id)} testID="assistant-permission-details"
            style={{ height: 30, paddingHorizontal: 10, borderRadius: 7, justifyContent: "center", backgroundColor: tokens.accent }}>
            <Text style={{ fontSize: F.sm, fontWeight: "700", color: "#ffffff" }}>Answer in the details</Text>
          </Pressable>
        ) : actions.map((action, index) => (
          <Pressable key={`${action.id}:${index}`} accessibilityRole="button" disabled={busy} onPress={() => respond(action.behavior, action.id || undefined)} testID={`assistant-permission-${action.behavior}`}
            style={{ height: 30, paddingHorizontal: 10, borderRadius: 7, justifyContent: "center", opacity: busy ? 0.5 : 1,
              backgroundColor: action.behavior === "allow" && action.variant !== "secondary" ? tokens.accent : "transparent", borderWidth: action.behavior === "allow" && action.variant !== "secondary" ? 0 : 1, borderColor: tokens.card.border }}>
            <Text style={{ fontSize: F.sm, fontWeight: "700", color: action.behavior === "allow" && action.variant !== "secondary" ? "#ffffff" : tokens.foreground }}>{action.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
