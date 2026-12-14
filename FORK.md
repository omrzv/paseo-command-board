# Paseo Command Board (fork of Better Paseo)

A personal fork of [RoundRedDot/better-paseo](https://github.com/RoundRedDot/better-paseo) that
turns its Tasks board into one place to manage work. `upstream` points at Better Paseo; new code
lives in its own modules so upstream changes merge cleanly. The plugin id stays `better-paseo`,
so settings and turn history carry over.

## What the fork adds

- **Sticky review.** A finished turn stays in *To review* after its tab is opened. It leaves only
  when you reply (a new turn starts), press **Done** (formerly Mark as read), or archive it. The
  server keeps the marks in `tasks-reviews.json` (`server/tasks/register.ts`; the client side is
  `withReadMark` and `syncPendingReviews` in `client/tasks/data/index.ts`).
- **Insights.** When a top-level agent's turn completes, a small model (`claude -p --model haiku`,
  through your own Claude Code login) writes a 3–7 word task description and a two-sentence
  summary: what the task is, and where it stands (`server/insights.ts`, `shared/insights-rpc.ts`).
  Cards show the description as their title. The details panel shows the summary under the header.
- **Reply from the board.** The details panel puts the agent's last reply first, then a reply box
  that sends straight to the agent (`agents.ref(id).send`). The first prompt starts folded.
  On web and desktop a Dictate button sits over Send: press to record, press again and the words go
  in at the caret, Esc drops it. The daemon transcribes locally with Paseo's own Parakeet model and
  the app's sherpa-onnx runtime, loaded by path (`dictation.transcribe`, `server/dictation.ts`,
  `client/tasks/cards/dictate-button.tsx`).
- **The whole conversation in the details.** The messages area shows the agent's conversation as
  its own tab does, newest at the bottom, live, with earlier pages read as you scroll up, and the
  reply box docked under it (`client/tasks/cards/conversation.tsx`, `client/tasks/data/conversation.ts`).
  A provider subagent's is read through `tasks.subagent-conversation` (`server/subagent-conversation.ts`).
- **Agents say what they need** (`server/asks.ts`, `shared/asks.ts`). Every interactive agent gets a
  `board_needs_you` tool: a decision with options (and a recommendation), an action only you can take,
  something to review, or "done". Without a call, the insight model reads the same from the last reply.
  The details panel and the card show it as an answer card: one press on an option answers, with 6 s
  to undo (`client/tasks/actions/pending-answers.ts`, `client/tasks/cards/ask-card.tsx`).
- **To review as an inbox** (`client/tasks/board/review-triage.ts`, `review-inbox.tsx`): sections by
  what you need to do (Decide, Do, Check), a project's cards stacked under one header, and updates
  (nothing needed) and cards three days older than the board's latest activity folded at the bottom.
  Review cards show the project's letter and one sentence, with the ask under it.
- **Catch up** (`client/tasks/board/catch-up.tsx`): the inbox one card at a time, with Done, Next,
  Back and Open chat (keys → ← D O Esc).
- **Project colour.** Each card carries a stripe in its project's colour (the icon's colour, or
  Paseo's identity colour), and its project › workspace line is bold in that colour.

- **Slack inbox** (`server/slack.ts`): your DMs, group DMs and @mentions, read with your own user
  token; a small model keeps the ones that are tasks for you. Replies go in the thread. A Slack
  message can become a task, and a task an agent (**Start agent**), or go to an agent you already
  have (**Agent**: pick one, add a note, Send; the card then says "Sent to …").
- **My tasks** (`server/todos.ts`): personal to-dos in Waiting's place, with due days and drag to
  reorder.
- **Team** (`server/team.ts`, `bin/team.mjs`, `agents/team-agent.md`): team members' tasks, a
  manager area, and a team agent that asks people for status on Slack and suggests new tasks.
- **Keys** (`server/keys.ts`, `bin/keys.mjs`): API keys in the macOS Keychain. Agents use them by name only: `keys.mjs run NAME -- <command>` puts the value in the command's environment and redacts it from the output; `get` prints only to a terminal.
- **Today strip** (`server/calendar.ts`): today's meetings from a Google Calendar iCal address.
  `ical.js` is vendored in `server/vendor/` because a managed install removes `node_modules`.
- **Details stay a side panel on a computer**, never a bottom sheet (touch devices keep it).
- **Check-backs** (`server/checkbacks.ts`, `shared/checkbacks-rpc.ts`, `checkbacks.json`): from the details,
  *Check back* sends the agent a message at a time (sent only while it is not running), and *Remind me* takes
  the card out of To review now (a read mark, no pending review while snoozed) and marks the review pending
  again when due. Agents schedule their own with the `board_check_back_later` tool (`server/board-tools.ts`,
  attached at session open). A clock on the card shows something is scheduled.
- **Assistant** (formerly the Overseer; `server/overseer.ts`, `server/overseer-tools.ts`, `server/assistant-tools.ts`):
  one long-lived Claude agent, your personal assistant and the board's overseer. It answers about the whole board
  and routes work (`board_digest`, `board_send_to_agent`, `board_start_agent`, `board_schedule_check_back`,
  `board_team_status`), reads and drafts Slack (`board_slack_search`, `board_slack_read`, `board_slack_send`), reads
  the calendar and drafts events (`board_calendar_today`, `board_calendar_draft_event`), keeps your to-dos
  (`board_list_todos`, `board_todo_add`, `board_todo_done`) and asks with `board_needs_you`. It never archives, merges
  or deletes. The label, `overseer.json` and its directory kept their names, so an Overseer started before is reused
  and told its new role once. Its card carries an "Assistant" tag.
- **The Assistant's panel** (`client/tasks/board/assistant-panel.tsx`): the toolbar's Assistant button or "`" opens
  its chat docked at the board's right edge, beside the details (which keep their card): the conversation, a
  permission it waits on (Allow/Deny), its ask, its drafts and a reply box. Web remembers open or closed. Phones and
  tablets get a round button.
- **Nothing goes out without your press** (`server/assistant-outbox.ts`, `shared/assistant-rpc.ts`): Slack messages
  and events are drafts in `assistant-outbox.json`. Only the board's `assistant.outbox.act` RPC with the draft's
  nonce (never shown to the agent) sends a message (Send, after Edit if you like) via your Slack token; an event is
  a prefilled Google Calendar link you save yourself. A missing `chat:write` scope comes back as a clear message.
- **The Assistant runs in Always Ask** (`server/assistant-permissions.ts`): created in Claude's "default" mode with
  only its own `mcp__paseo__board_*` tools in `allowedTools` (and allowed through `agent.permission.before` as a
  fallback); shell, edits and other tools ask you. One started before keeps the mode it had (the panel says so).
- **Artifact bank** (`server/artifacts.ts`, `client/tasks/board/artifacts-column.tsx`): files and links people sent
  you on Slack (and ones agents add with `board_artifact_add`), a local copy, and what is inside, searchable on the
  board and with `board_artifacts_search`.
- **Standing work** (`docs/standing-work.md`): named **specialists** (long-lived agents with their own
  instructions, memory and routines, a Specialist mark on their cards, handed jobs by the Assistant),
  **routines** on a timer or a loopback-only webhook (to a specialist or a Paseo schedule), and **/learn**
  skills that agents propose and only you approve (`server/specialists.ts`, `server/routines.ts`,
  `server/skills.ts`, `client/tasks/board/standing-column.tsx`, `bin/board.mjs`).
- **Slack channels → agents** (`server/channel-links.ts`, `client/tasks/board/channel-links.tsx`): the Slack
  column's # button links a channel you are in to an agent or a specialist, with a note on what to do. Every minute
  people's new messages and thread replies there (not yours, not bots') go to it, marked as Slack data, when it is
  free. Only you make or remove links; its replies are drafts (`board_slack_draft`, linked channels only) you Send.
  Linked agents' cards carry a #channel mark. A link starts at creation: no history is sent.
- **The Assistant remembers you** (`server/assistant-memory.ts`, `server/assistant-connections.ts`): its home
  (`plugin-data/better-paseo/overseer/`) holds `SOUL.md` (tone, how you like things done, your rules), `MEMORY.md`
  (dated facts: people, projects, recurring tasks, decisions, dates) and `CONNECTIONS.md` (Slack and whether its token
  has `chat:write`, the calendar, the Keys panel's key names (never values or hints), its board tools, the MCP servers
  Claude Code gives it; rewritten by the server at each of its session opens and every half hour). The board's
  `CLAUDE.md` there imports all three, so every session, new or resumed, starts knowing them. It keeps them current
  with the pre-approved `board_memory` tool, which its chat never shows, and a background pass after its turns
  (`claude -p` with Haiku, as the insights run: 90 s after a turn, at most once every 5 minutes, only on new messages)
  writes what it missed. Secret-looking text is refused; `MEMORY.md` is compacted past 120 entries and capped at 200.

## Merging upstream

`git merge upstream/main`. Where upstream and the fork disagree, the fork's choice wins; the upstream
tests that assert the other choice are adjusted or skipped with a comment saying "This fork".
Last sync: Better Paseo 1.8.2 (upstream/main b30e1643), December 2026.

## Install

```bash
paseo plugin remove better-paseo   # the upstream install shares the plugin id
paseo plugin install git:omrzv/paseo-command-board
```
