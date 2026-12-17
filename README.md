# Paseo Control Room

<img src="assets/icon.png" width="96" height="96" alt="Control Room icon: a lilac rounded square with three timeline nodes, the middle one lime, and white message bars">

A [Paseo](https://paseo.sh) plugin that makes one board you never need to leave. Every agent on the host
sits in lanes by state. Beside the lanes are your Slack asks, your own to-dos, your team, your keys and
your standing specialists. Above them is today's calendar, and on the right a personal **Assistant** that
answers about all of it. You answer agents, read their whole conversation, review their work, reply on
Slack and hand out jobs from the board. Nothing reaches another person until you press **Send**.

![The board: Slack asks, my tasks and the team beside the agent lanes. Cards show a Specialist tag and the Slack channel they follow.](https://raw.githubusercontent.com/omrzv/paseo-command-board/main/docs/media/1-board.png)

| Channels → agents | Artifact bank | Specialists | Phone |
| --- | --- | --- | --- |
| <img src="https://raw.githubusercontent.com/omrzv/paseo-command-board/main/docs/media/2-channels.png" width="200" alt="Slack panel: two channels linked to agents, and the picker for linking a third"> | <img src="https://raw.githubusercontent.com/omrzv/paseo-command-board/main/docs/media/3-artifacts.png" width="200" alt="Artifacts panel searching latency: a dashboard screenshot and a board deck"> | <img src="https://raw.githubusercontent.com/omrzv/paseo-command-board/main/docs/media/4-specialists.png" width="200" alt="Specialists panel: two specialists, two routines and a skill to review"> | <img src="https://raw.githubusercontent.com/omrzv/paseo-command-board/main/docs/media/5-phone.png" width="160" alt="Phone: the Review lane with a question card and the security specialist's card"> |

<sub>Sample data on a demo host: Northwind, its people and projects are made up.</sub>

> Control Room is a fork of [Better Paseo](https://github.com/RoundRedDot/better-paseo) (MIT), which is
> itself a fork of [Beautiful Chat](https://github.com/ABorakati/beautiful-chat). Everything Better Paseo
> does is still here: the compact chat timeline, tool icons, block details, the Tasks board on phone and
> pad. See [What Better Paseo brings](docs/upstream-README.md). This page describes what the board adds.

> **Requirement:** Paseo 0.18 or later (tested on 0.18.2). The board's agent tools need
> `daemon.mcp.injectIntoAgents: true` in `~/.paseo/config.json`; the Assistant's panel tells you when it is off.

## What you see

```
┌ Today: 10:00 Standup · 14:30 Review · free 11–13 ──────────────────────────────────────────┐
│ Slack     │ My tasks   │ To review         │ Running │ Done │ Keys │ Specialists │ Assistant│
│ asks for  │ your to-dos│ Decide · Do ·     │         │      │ (fold│ (folded:    │ (docked, │
│ you, then │ due dates, │ Check, stacked by │         │      │  ed) │  skills to  │  ` key)  │
│ messages  │ drag order │ project; updates  │         │      │      │  review)    │          │
│───────────│            │ folded below      │         │      │      │             │          │
│ Team      │            │                   │         │      │      │             │          │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

On a phone the board is one lane at a time, with a switch for **Agents · Slack · My tasks**, a details
drawer, and a round Assistant button. On a pad you get the lanes with a details sidebar.

On web and desktop, **⌘G** (Ctrl+G elsewhere) opens the board from any view in Paseo, and pressed on the
board takes you back; change it in the board's settings. **⌘S** on the board folds or brings back the left
side. One narrow rail beside it holds its fold (`«`) and the folded Artifacts, Keys and Specialists panels.

## Highlights

- **To review as an inbox.** A finished turn stays until you reply, press **Done** or archive it. Cards
  are sorted by what you need to do:
  - **Decide:** a question with options.
  - **Do:** an action only you can take.
  - **Check:** something to review.

  Plain updates fold away. **Catch up** walks the inbox one card at a time (→ ← D O Esc).
- **Agents say what they need.** Every agent gets `board_needs_you`. Its ask shows as an answer card where
  one press answers, with 6 s to undo. Without a call, a small model reads the ask from the last reply.
- **The whole conversation in the details.** It is live, newest at the bottom, with the reply box docked
  under it. Paste images, or press **Dictate**: it is transcribed locally with Paseo's own speech model
  and never sent to a cloud service.
- **Insights.** When a turn ends, a small model (`claude -p`, on your own login) writes the card's title
  and a two-sentence "what it is and where it stands".
- **Check back later.** From the details, *Check back* sends the agent a message at a set time, and
  *Remind me* snoozes the card. Agents schedule their own with `board_check_back_later`.
- **Slack inbox.** Your DMs, group DMs and @mentions, read with your own user token. A small model keeps
  the ones that are asks for you. Reply in the thread, turn a message into a task, start an agent on it,
  or send it to an agent you already have.
- **Channels → agents.** Link a Slack channel to an agent or a specialist (the Slack panel's **#**) and say
  what it should do. People's new messages and thread replies there go to it on their own, when it's free.
  Its replies are drafts you send. Only you make or remove a link; no history is sent.
- **Artifact bank.** Every file and link people sent you on Slack (DMs, group DMs, @mentions, back a year),
  plus anything an agent adds from email or Drive. Each one has a local copy where possible and a short
  "what's inside", read from the content itself: text, Office files, PDFs and images. Search it by topic,
  person, client or file name in the **Artifacts** panel (**Files** on the phone). The Assistant can search
  it too ("the pricing deck Dana sent in March").
- **Fixed names.** Each card's title is a short name that stays put (2–4 words: the project, feature or
  algorithm), so you can find agents at a glance; the agent's own title, which keeps changing, is the line
  under it. A new agent is named once by the summary model; **Rename** (card menu) sets your own.
- **Projects.** Your own projects (not Paseo's workspaces), each with a colour. A card wears its project's
  colour (stripe, tint, icon and name), so the lane says the status and the colour says the project. The
  summary model files a new agent once; **Project…** (card menu, M) moves it. The strip above the lanes
  lists the projects and is the filter: press one to hide or show its cards, ⌥-press to show it alone,
  right-click (or long press) to rename, recolour or delete it.
- **Agent-started agents stay off the lanes.** An agent another agent started, and a subtask linked to a
  parent other than the Assistant, reports to the agent that made it, so the board leaves it out unless
  you press **Agent-started** (a search still finds it). The Assistant's agents are your own tasks and stay.
- **Light / dark.** The sun / moon button switches Paseo's theme (the window reloads).
- **Short or detailed cards.** **Short** shows each card's name, project and where it stands in a few
  words; **Detailed** is the full card. Switch above the lanes or with ⌘J.
- **My tasks.** Your own to-dos, with due days and drag to reorder.
- **Team.** Your team members' tasks, status updates and suggested tasks that wait for your approval.
- **Today.** Your meetings and free stretches, from your Google Calendar's private iCal address.
- **Assistant.** One long-lived agent that knows the whole board. It:
  - routes work to your agents and starts agents when you ask;
  - drafts Slack messages and calendar events;
  - keeps your to-dos;
  - hands jobs to your specialists;
  - remembers you in `SOUL.md`, `MEMORY.md` and `CONNECTIONS.md`.

  It runs in Always Ask mode, with only its own board tools pre-approved.
- **Specialists.** Named, standing agents, each with its own instructions, memory and routines (for
  example a security-alert triager). Their cards carry a *Specialist* mark, and the Assistant hands them
  jobs.
- **Routines.** Wake a specialist, or run a Paseo schedule, on a timer (`every`, `cron`) or when a webhook
  arrives. Webhooks are local to the computer and need a secret.
- **/learn → skills.** After a task, an agent writes what it learned as a `SKILL.md` proposal. Only you
  approve it, and approved skills reach every later agent.
- **Keys.** API keys live in the macOS Keychain. Agents use them by name only: the value goes straight
  into the command's environment and never into the model's context (see [Keys](#keys)).

## Nothing goes out without you

- The Assistant's and specialists' Slack messages and calendar events are **drafts**. Only the board's
  **Send** (with a nonce the agent never sees) sends a message. An event is a pre-filled Google Calendar
  link that you save yourself.
- The Assistant and specialists run in Claude's "default" mode (Always Ask). Shell commands, edits and
  other tools ask you first.
- No agent tool can edit a specialist, its permissions or routines, or approve a skill.
- A skill reaches agents only while its file still matches what you approved.
- Webhook payloads reach agents fenced as untrusted data. The listener binds to 127.0.0.1 only.
- Key values never reach a model (next section).

## Keys

Add keys in the board's **Keys** panel. Each key has a name, an env var name and a note, and its value
is stored in the macOS login Keychain. Agents and scripts use a key by its **name**:

```sh
node bin/keys.mjs list                               # names and notes, never values
node bin/keys.mjs run NEWSAPI -- python fetch.py     # fetch.py gets $NEWSAPI
node bin/keys.mjs run NEWSAPI,OPENAI -- node job.mjs
```

`run` reads the values from the Keychain into the command's environment. Anything the command prints
shows each value as `‹NAME›`. `get NAME` prints a value only to a terminal, for you; it refuses a pipe
or a file, which is how an agent would read it. The panel's **Show** and **Copy** are for you, on the
board.

Tell your agents to use `keys.mjs run` (for example in your `~/.claude/CLAUDE.md`). For a hard stop, also
deny `security find-generic-password*` and `keys.mjs get*` in your Claude Code permissions.

## Setup

| What | Where |
| --- | --- |
| Slack | Slack panel › connect: a user token (`xoxp-…`) with read scopes, plus `chat:write` to send and `files:write` for files. It is kept in a mode-600 file on the daemon. |
| Calendar | Keys panel: `GOOGLE_CALENDAR_ICS` = your Google Calendar's *Secret address in iCal format*. |
| Board tools for agents | `~/.paseo/config.json`: `"daemon": { "mcp": { "injectIntoAgents": true } }` |
| Specialists, routines, skills | `node bin/board.mjs …` (see [Standing work](docs/standing-work.md)) |
| Team | `node bin/team.mjs …`, and the team agent's prompt in `agents/team-agent.md` |

## Your data

Everything stays on the daemon, under `~/.paseo/plugin-data/better-paseo/`:

- Board marks, insights, asks and check-backs.
- The Slack cache and token.
- To-dos, team and keys metadata (no values).
- The Assistant's home and its drafts.
- Specialists, routines and skills.
- Channel links (`channel-links.json`).
- The artifact bank (`artifacts/`: its index and the local copies of files people sent you).

What leaves the machine:

- Slack API calls, with your token.
- `claude -p` for insights and the Assistant's memory pass, on your Claude login.
- Your calendar's iCal address.
- Whatever your agents do.
- Translation, only when you press Translate.
- Favicons and link titles, as in Better Paseo.

## Development

```sh
npm ci
npx tsc --noEmit
npx vitest run          # unit tests (isolated PASEO_HOME per test)
npm run check:hermes    # the bundle compiles for Paseo's mobile runtime
npm run check:privacy   # no credentials or private names in the tree
```

New fork code lives in its own modules, so upstream merges stay clean. [FORK.md](FORK.md) lists them, and
`docs/publishing.md` is the release checklist.

## Credits and license

MIT. Built on [Better Paseo](https://github.com/RoundRedDot/better-paseo) by ABorakati and contributors,
and on [Beautiful Chat](https://github.com/ABorakati/beautiful-chat). The ideas for specialists, routines
and /learn skills came from [Bots](https://paseo.sh/plugins/oliexe/bots) by oliexe (MIT); no code was
copied. See [LICENSE](LICENSE) and [licenses/](licenses/).
