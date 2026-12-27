# Squad Log

Discord bot for a small group of friends. It runs as a Home Assistant app (formerly "add-on") on an always-on ODROID-based Home Assistant Blue (`aarch64`). When someone joins voice it tells the others, and when everyone has left it posts a recap.

This repo is public and doubles as the Home Assistant app repository.

## Status

- 1.0.0 is written and its tests pass against a simulated Discord (checked on Windows with Node 26).
- Confirmed 2026-12-27: the Docker build, starting on the Blue, and connecting to real Discord.
- Not yet confirmed on real Discord: slash commands, pings, the live message, recaps and game detection. Update this section once they are.

## Commands

Needs Node 24+. Run from the repo root.

```sh
npm install
npm run check    # type-check
npm test         # rules plus end-to-end against a fake Discord
```

One file: `node --disable-warning=ExperimentalWarning --test tests/rules.test.ts`

Run both `check` and `test` before calling a change done.

## Layout

| Path | Purpose |
|---|---|
| `repository.yaml` | Marks the repo as a Home Assistant app repository |
| `squad-log/config.yaml` | App manifest: version, settings, defaults, validation |
| `squad-log/translations/en.yaml` | Labels for the settings page |
| `squad-log/DOCS.md` | Setup and troubleshooting, shown in Home Assistant |
| `squad-log/Dockerfile` | Image Home Assistant builds on the Blue (`node:24-alpine`) |
| `squad-log/package.json` | Runtime package: version and the pinned `discord.js` |
| `squad-log/src/index.ts` | Startup, retry, shutdown |
| `squad-log/src/config.ts` | Reads and validates `/data/options.json` |
| `squad-log/src/bot.ts` | Everything that talks to Discord |
| `squad-log/src/sessions.ts` | Session, ping and resume rules. No Discord calls |
| `squad-log/src/recap.ts` | Text for the live message, recap and stats |
| `squad-log/src/db.ts` | SQLite schema and queries |
| `squad-log/src/time.ts` | Durations, quiet hours, streaks |
| `tests/rules.test.ts` | Session rules, times and stats, without Discord |
| `tests/bot.test.ts` | Runs the real app against the fake Discord |
| `tests/fake-discord.ts` | Stand-in Discord REST and gateway server |

## How it works

- `Bot.look()` runs on voice and presence events and every 30 seconds. It passes a full snapshot of who is where to `Sessions.observe()`, which works out what changed. A restart or lost connection is just a longer gap between snapshots, so don't add logic that relies on seeing every event.
- `#publish()` then makes Discord match the database. It must stay safe to repeat, because a failed call is retried on the next look.
- Anything that touches the database or posts messages goes through `#exclusive()`, one at a time.
- Session status goes `open` > `closed` (over, recap not posted) > `done`. Sessions that don't deserve a recap are deleted.

## Product decisions

Agreed with the owner. Don't change these without asking.

- Joining voice is the invitation. Playing without joining voice means "leave me be": no post, no ping, nothing stored.
- `/up` is for being open to company without sitting in voice. It pings once, and clears after 2 hours or on joining voice.
- No calendar, scheduling or RSVPs.
- Nothing may need Discord Nitro.
- Friends install nothing.
- Recaps go to the Discord channel and are sent silently.
- Voice is never recorded.
- Nothing is added to Home Assistant's history. Any future sensor must be off by default.
- Session length runs from when two people are first together to when they were last together.
- A session under the minimum length gets no recap, unless it has a saved moment.

## Conventions

- Node runs the TypeScript directly, with no build step. Use only erasable syntax (no enums, namespaces or parameter properties) and keep the `.ts` in imports.
- Prefer built-ins. `discord.js` is the only runtime dependency, and SQLite is `node:sqlite`. Avoid native modules, because the app is built on the Blue.
- `discord.js` is pinned in both `package.json` and `squad-log/package.json`. Change them together and refresh both lockfiles.
- The schema uses `CREATE TABLE IF NOT EXISTS` and has no migrations yet. Changing an existing table needs one, or installed copies will break.
- A new setting goes in `config.yaml` (`schema`, plus `options` if it has a default), `translations/en.yaml` and `config.ts`.
- Bot messages use plain British English, are short, and allow only the mentions they intend.
- Throw `SetupError` for problems the owner can fix, saying what to do.
- Destroy the Discord client before exiting. Calling `process.exit()` while it is still closing crashes Node on Windows.
- New session rules need a test in `tests/rules.test.ts`.

## Secrets and privacy

- The bot token lives only in Home Assistant's Configuration tab. Never commit, log or ask for it.
- Don't commit real Discord IDs, `options.json`, database files or details about the players.

## Releasing

1. Raise `version` in `squad-log/config.yaml`. Home Assistant only offers an update when this changes. Keep `squad-log/package.json` and its lockfile in step.
2. Run `npm run check` and `npm test`.
3. Commit and push to `main`.
4. In Home Assistant, use **Check for updates** in the app store, then **Update**.

Don't rename the `squad_log` slug or move the repo to a new address: Home Assistant would treat it as a different app, and its history wouldn't carry over.

## Test overrides

- `SQUAD_LOG_DATA`: data folder, instead of `/data`
- `SQUAD_LOG_API`: Discord API address, used to point at the fake server

## Next

1. **First install:** confirm the build, slash commands, pings and game detection on real Discord. Check the names Discord reports for each tracked game.
2. **Fortnite session stats (agreed as the next feature, not started):** add matches, wins and kills per player to the recap, using the Fortnite-API.com lookup (`GET https://fortnite-api.com/v2/stats/br/v2`, needs a free key). Runs in the bot on the Blue; friends only need public stats turned on in Fortnite. It returns running totals, not matches, so the bot compares a reading from the start of the session with one from after it. Steps:
   1. Confirm on real Discord that Fortnite is detected for each player (part of item 1). Console players may not show up.
   2. Owner gets a key, turns on public stats and collects everyone's Epic, PlayStation or Xbox names. Check they're happy to have their stats public.
   3. Delay test, before building anything: a small script on the owner's PC that asks for the key privately, checks their stats every minute and shows when a finished match appears. Also note the fields returned, the private-stats response and any rate limits, as the API's page doesn't document them. If totals update too slowly, rethink with the owner.
   4. Add settings: API key (`password`, blank turns the feature off) and a list matching Discord IDs to game account names. Never commit either.
   5. Add a new table for the readings, so a restart doesn't lose them.
   6. Save the "before" reading when a player in voice is first seen playing Fortnite.
   7. Post the recap as normal without waiting. Then fetch again, retrying for as long as the delay test suggests, and silently edit the recap. If nothing changes or the service is down, leave the recap alone.
   8. Ask the owner how to handle matches played after leaving voice. Totals can't separate them reliably, which rubs against "leave me be". A reading as each person leaves would reduce it.
   9. Tests for the rules and the recap edit (with a fake stats server), `DOCS.md`, then a version bump.
3. **Solo join that nobody answered (undecided, ask the owner):** now the live message says "Nobody on right now" when the person leaves, then it is deleted after the end wait, so tapping the old ping later shows nothing. Options: (a) silently edit it to "Sam was on 19:02 to 19:20. Nobody joined." and keep it (recommended), (b) the same, but delete it after a few hours, (c) a real "nobody's around" ping, with the join ping's cooldown and quiet hours, only to those who were pinged. Advised against (c) as noise. Needs a test in `tests/rules.test.ts` and a version bump.
4. **Quick wins:** rotating awards (last to arrive, longest without leaving, last to leave), then "On this day" using old moments.
5. **Slay the Spire 2 stats:** each finished run is a JSON `.run` file in `%APPDATA%\SlayTheSpire2\steam\<SteamID>\profile1\saves\history` (modded: `...\<SteamID>\modded\profile1\saves\history`). Planned as a small C# app on the owner's PC that sends results to the bot over the home network with a shared key. Only runs from during a voice session are sent, plus a manual "Share last run". First check whether a co-op file includes every player.
6. **Fortnite match details (optional, after item 2):** match-by-match results from replay files, using the same PC app and FortniteReplayDecompressor. Only covers matches the owner is in. Test it on a current replay first.
7. **Later ideas:** Squad Wrapped, game picker, tonight's challenge, entrance sounds, Project Zomboid graveyard, themed write-ups.
