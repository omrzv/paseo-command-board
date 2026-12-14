# Standing work: specialists, routines, skills

Three ideas borrowed from the Bots plugin (oliexe/paseo-bots, MIT) and rebuilt around the board's own
pieces: the Assistant, `board_*` tools, My tasks, and drafts only for anything that reaches people.
No code was copied.

## Specialists (`server/specialists.ts`)

A specialist is a named, long-lived agent with its own instructions, memory and routines.

- Defined in `plugin-data/better-paseo/specialists.json`. Its working directory is
  `specialists/<slug>/`, which holds `CLAUDE.md` (written from the definition) and `MEMORY.md` (its own).
- Started on its first job, in Claude's "default" mode (Always Ask). Pre-approved tools: its board tools
  (`board_needs_you`, `board_check_back_later`, `board_learn`, `board_skill`,
  `board_specialist_memory`) plus any `allowedTools` you list.
- It shows on the board as a normal card with a **Specialist** mark. The **Specialists** panel beside Keys
  lists them, with Open and Pause buttons.
- The Assistant finds them with `board_specialists` and hands them jobs with `board_hand_to_specialist`.
- No specialist has a tool that posts, emails or books anything. Anything for other people becomes a
  `board_needs_you` ask, or an Assistant draft you Send.
- No agent tool edits a specialist's definition, permissions or routines. Change them with the CLI. A
  running agent keeps the mode and tools it was created with until you archive it; the next job starts a
  fresh one.

```sh
node bin/board.mjs specialists add security-alerts --name "Security alerts" \
  --description "Triage security alerts: what, where, how urgent" \
  --instructions-file examples/specialists/security-alerts.md
node bin/board.mjs specialists list
```

## Routines (`server/routines.ts`)

A routine wakes a target on a timer or when a webhook arrives.

- Triggers: `--every <minutes>` (5 minutes at least), `--cron "<5 fields>"` (the daemon's local time),
  or `--webhook [--debounce <s>]`.
- Targets: `specialist:<slug>` (its prompt is sent to that specialist), or `schedule:<id>` (an existing
  Paseo schedule, run once with `paseo schedule run-once`).
- Webhooks listen on 127.0.0.1 only:
  `POST http://127.0.0.1:47391/hooks/<id>/<secret>`. The secret can also go in an `X-Board-Token` or
  `X-Goog-Channel-Token` header. Set `BOARD_WEBHOOK_PORT` for the daemon to change the port.
  - Limits: 20 requests a minute per routine, bodies up to 256 KB.
  - Bursts within the debounce window are folded into one run.
  - Google's `sync` message is acknowledged and does not start a run.
  - The body reaches the agent fenced as untrusted data.
- The Specialists panel shows each routine's last run. From there you can run it now, turn it on or off,
  and copy a webhook's URL.

```sh
node bin/board.mjs routines add sec-morning --name "Morning alert sweep" \
  --target specialist:security-alerts --cron "0 9 * * 0-4" --prompt "Sweep new alerts since your last report."
node bin/board.mjs routines add drive-folder --name "Drive folder (on push)" \
  --target schedule:<paseo-schedule-id> --webhook --debounce 60
node bin/board.mjs routines test drive-folder   # POSTs a test event to the local listener
```

### Why the Drive watcher still polls

Drive push notifications (`changes.watch` / `files.watch`) need three things this setup does not have:

1. **A Drive API OAuth token from your own Google Cloud project.** The watcher reads Drive through the
   claude.ai Drive connector, which has no watch call and hands out no token.
2. **A public HTTPS address with a valid certificate.** The board's listener is loopback-only on purpose.
   Reaching it from Google would need a tunnel (cloudflared, Tailscale Funnel, ngrok); none is installed.
3. **A job that renews the channel** before it expires (about a week at most).

The `drive-folder` routine is ready for the day those exist: point the channel's address at the tunnel and
set the routine's secret as the channel `token`. Until then the hourly schedule keeps polling.

## Skills: /learn (`server/skills.ts`)

- After a task, tell the agent **/learn**. It calls `board_learn`, which writes a `SKILL.md` with `name` and
  `description` frontmatter (the Claude Code skill shape) as a **proposal**. A to-do "Review skill: …"
  appears in My tasks.
- Review it in Specialists › Skills (Approve, Reject, Retire) or with
  `node bin/board.mjs skills show|approve|reject|retire <slug>`. Agents have no tool to approve.
- Approved skills reach every later agent through `board_skill`. Its description lists them, and the agent
  reads one when a task matches.
- A skill is offered only while its `SKILL.md` still has the SHA-256 that was approved. An edit outside
  the review switches it off until it is approved again.
- A specialist can also name skills it always uses (`skills` in its definition).

Files: `plugin-data/better-paseo/skills/index.json`, plus `skills/<slug>/SKILL.md` and
`SKILL.proposed.md`.
