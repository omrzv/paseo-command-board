# Publishing as a standalone plugin: checklist

Branch `publish-prep`. Nothing is pushed or submitted. Listing works like this: open an issue with
github.com/getpaseo/plugins' "Submit a plugin" template (Source: a public GitHub URL or npm package;
Categories). Reviewers read the code and do not run it (getpaseo/plugins REVIEW.md).

## Done on this branch

- Removed personal names from the team agent's prompt, a code comment and the test fixtures (Slack team,
  user, GitHub login, calendar names).
- Added a local `.git/info/private-terms` file, which is never pushed. `npm run check:privacy` passes on the
  tree.
- `package.json`: added `author`, `contributors`, `repository`, `homepage`, `bugs` and `keywords`.
  `"private": true` is kept until you choose npm.
- `LICENSE`: kept the upstream MIT notice (ABorakati, Better Paseo) and added a line for the fork's
  additions.
- Credited the Bots ideas in `docs/standing-work.md`. No Bots code was copied.

## Has to change before listing

1. **Plugin id and name.** Upstream is listed as `roundreddot/better-paseo` with id `better-paseo`, and it is
   the most-installed plugin. Two plugins with one id cannot be installed side by side, and their data dirs
   would collide. Changing the id means updating:
   - `paseo-plugin.json` `id`/`name`/`description`
   - `package.json` `name`
   - `server/plugin-data.ts`
   - the `DATA` paths in `bin/*.mjs`
   - `OVERVIEW.md`
   - about 97 other strings (DOM style ids and storage keys; these can stay)

   Plus a one-time copy of `plugin-data/better-paseo` into the new directory, for your own data.
2. **Update check.** `server/update-check.ts` only recognises RoundRedDot's remote and reads RoundRedDot's
   `better-paseo-assets/versions.json`. Point it at your own versions file, or turn it off.
3. **Media.** The `paseo-plugin.json` `media` entries are upstream's promo images. The board is visual, so
   at least one image is required: your own screenshots, as HTTPS png/jpg/webp/gif (no SVG), in English.
4. **README and OVERVIEW.** `README.md` and `README-zh.md` are upstream's (95 KB).
   - Write a new README.
   - Write `OVERVIEW.md` covering purpose, setup, data access, permissions and limitations. It must not
     copy the README and must not contain install commands.
   - Disclose what the plugin touches: Slack user token (chat:write, files:write), Keychain, `claude -p`
     on the user's login, the Paseo CLI, the local webhook port, and the free translation services
     inherited from upstream.
5. **Personal-only features.**
   - **Team agent:** it DMs people directly (`team dm`), which breaks the drafts-only rule. Make it
     drafts-only, or leave it out.
   - **Team agent prompt:** it uses the path `~/paseo-command-board/bin/team.mjs`.
   - **macOS only:** Keys (Keychain) and Dictation (loads Paseo.app's runtime). Document this or hide
     these features elsewhere.
6. **Source and history.** The fork repo is public, and older commits on `command-board` carried personal
   fixture strings: a Slack team, a user name, a calendar address and a workspace name. A rewrite of the
   fork's commits with those replaced is prepared locally. Pushing it needs a force-push. GitHub can keep
   old commits reachable by SHA until it garbage-collects them; deleting and recreating the repo, or asking
   GitHub support, removes them for good.
7. **Version and release flow.** `1.8.2` is upstream's number, so start your own.
   - Git source: tag and release, then submit each update by hand.
   - npm source: drop `private`, add `files` (manifest, entries, assets, OVERVIEW.md) and
     `npm-shrinkwrap.json`, then run `npm publish --access public`. The registry opens update PRs itself.
8. **Phone.** The new Specialists panel is desktop and web only so far.

## Must pass before each release

- `npm run typecheck`
- `npx vitest run` (all files pass on this branch)
- `npm run check:hermes`
- `npm run check:privacy`, plus `node scripts/check-privacy.mjs --range <base> HEAD --require-gitleaks`
  over the commits to publish
- CI (`.github/workflows/ci.yml`)
