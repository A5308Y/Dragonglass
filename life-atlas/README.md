# Oura for Obsidian (POC)

Imports Oura Ring data from the Oura Cloud API v2 into the vault as monthly JSON files.

## Setup

1. In the Oura developer portal, set your app's redirect URI to `http://localhost:8723/callback`.
   Other options:
   - `obsidian://oura-auth`, if Oura accepts custom schemes.
   - Any other URL. In that case you paste the address the browser lands on, even if that page doesn't load.
2. Build: `npm install && npm run build`.
3. Copy `manifest.json`, `main.js` and `styles.css` into `<vault>/.obsidian/plugins/oura/` and enable the plugin.
4. In the plugin settings:
   - Pick or create secrets for **Client ID** and **Client secret**.
   - Make sure **Redirect URI** matches the one in the portal.
   - Click **Connect**.
5. Run the command **Oura: Import Oura data**.

## What it does

- Fetches `daily_sleep`, `sleep`, `daily_readiness`, `daily_activity` and `heartrate`.
  - The first run fetches the last 30 days.
  - Later runs re-fetch from 7 days before the last import, because Oura revises recent nights.
- Writes `Oura/data/YYYY-MM.json`, one record per line. Within the fetched window, the cache is replaced, so records Oura removed disappear as well.
- Stores tokens in Obsidian's secret storage (`oura-access-token`, `oura-refresh-token`). Refreshes them automatically.
- If one collection fails, the others are still written. The last-import day doesn't move, so the next run retries.

Heart-rate samples are filed by their UTC date. Everything else uses Oura's `day` field.

## Tags

Command **Oura: Add tag** (bind it to a hotkey) opens a small dialog:

- **Tag:** free text, autocompleted from the tags you have used. Stored lower-case.
- **Day:** the day the activity happened. It is compared with the night after it.
- **Time:** `now`, `19:00`, `19-22`, `22:00 to 1:00` (past midnight) or empty for all day.
- **Note:** optional.

The dialog also lists that day's tags, with edit and delete buttons.

Tags are saved to `Oura/tags.json`. Every change is merged with what is on disk, keeping the newest version of each tag. Deleted tags are kept as tombstones, so editing on two devices through file sync neither loses tags nor brings deleted ones back.

## Development

The plugin is Elm with a thin TypeScript host:

- `elm/src/` holds the rules (dates, the import plan, merging month files) and, later, the views. They are tested with `elm-test` in `tests/`.
- `elm/src/Core.elm` is a headless Elm program. The host sends it `{ id, op, payload }` through a port and gets `{ id, ok }` or `{ id, error }` back. `src/elm/core.ts` wraps this as typed async calls.
- `src/` (TypeScript) does only what needs Obsidian, Node or the network: the plugin entry, settings, vault files, Oura HTTP calls and OAuth.

Needs Elm 0.19.2 and `elm-test` on the `PATH`.

- `npm run dev`: watch build, recompiling Elm on change.
- `npm run build`: optimized build into `main.js`.
- `npm test`: vitest for the TypeScript parts, then `elm-test`.
- `npm run format`: `elm-format` on all Elm code.
