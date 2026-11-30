# ZINGO (rebuild)

Telegram Mini App: Free / Pro / VIP football prediction competitions.
- `public/index.html`: the interactive design, wired to the API (when opened outside Telegram it falls back to its built-in demo data, so the design can be reviewed in a browser).
- `worker.js`: the live API — routes, D1 schema, Telegram auth and webhook, points and settlement.
- Old code: tag `legacy-before-rebuild`.

## API (worker.js)
Auth: Telegram `initData` (HMAC) in `X-Telegram-Init-Data`. Tables are created automatically (`z_*`, no clash with the legacy ones).
- `GET /api/me`, `POST /api/profile` (name 30-day lock, emblem, frame)
- `GET /api/round?tier=free|pro|vip`, `POST /api/predict` (a pick can be edited until the round locks; one boost per round), `POST /api/total`, `GET /api/ranking?tier=`
- Friend challenge (تحدي الصديق, free for everyone): `GET /api/challenge/options`, `GET /api/challenge/list`, `GET /api/challenge/state?id=|?code=`, `POST /api/challenge/create`, `/join`, `/pick`, `/captain`, `/lock`, `/abandon`
- `GET /api/admin/lineups` is not exposed; lineups and match ratings are posted with `POST /api/admin/lineup` `{match_id, team:"home"|"away", players:[{id,name,position,shirt,starter,sub_for,rating}]}` — one row per player, exactly 11 starters per team.
- Admin only (`ADMIN_IDS` var, default owner): `POST /api/admin/round`, `/api/admin/settle`, `/api/admin/grant`, `/api/admin/lineup`
- Optional vars: `ADMIN_IDS` (comma list), `DEV_AUTH=1` (previews only, never production).

## Rules the API enforces
- Nothing is saved before the player accepts the terms version (`POST /api/consent`), including the profile.
- Picks and the total-goals guess stay editable until `lock_at`; after that the round is closed. Re-saving never grants the save XP twice.
- Frames are unlocked by `FRAME_RULES` (tier ever subscribed + achievement or level) and are never removed; `admin_crown` is never granted to players.
- Paid contests stay closed until `PAID_OPEN=1`; admins can always test them.
- A challenge drafts 11 players per side from both lineups (goalkeeper first, then 4-3-3), turns alternate A/B, a picked player is closed to both, and each pick has 10 seconds before the server picks at random for the player on the clock.
- A challenge is cancelled when the friend does not join before kickoff, when the lineups are missing 60 minutes before kickoff, or when the draft is still open at kickoff. Both squads must be locked with a captain.
- Challenge points are the match ratings; the captain counts twice. A player who did not play is replaced by the substitute who came on in his position, and scores zero when there is none. Results wait until every rating is in, and challenges never enter the weekly ranking or grant XP.

## Tests
`node --experimental-sqlite test/api.test.mjs` (Node 22+, D1 emulated with node:sqlite). The suite covers Telegram signature auth, the consent gate, names, frames, tier gating, boost, settlement and the football API stubs, and it passes as of this commit.
