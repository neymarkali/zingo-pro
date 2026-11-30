# ZINGO (rebuild)

Telegram Mini App: Free / Pro / VIP football prediction competitions.
- `public/index.html`: the interactive design, wired to the API (when opened outside Telegram it falls back to its built-in demo data, so the design can be reviewed in a browser).
- `worker.js`: the live API — routes, D1 schema, Telegram auth and webhook, points and settlement.
- Old code: tag `legacy-before-rebuild`.

## API (worker.js)
Auth: Telegram `initData` (HMAC) in `X-Telegram-Init-Data`. Tables are created automatically (`z_*`, no clash with the legacy ones).
- `GET /api/me`, `POST /api/profile` (name 30-day lock, emblem, frame)
- `GET /api/round?tier=free|pro|vip`, `POST /api/predict` (a pick can be edited until the round locks; one boost per round), `POST /api/total`, `GET /api/ranking?tier=`
- Admin only (`ADMIN_IDS` var, default owner): `POST /api/admin/round`, `/api/admin/settle`, `/api/admin/grant`
- Optional vars: `ADMIN_IDS` (comma list), `DEV_AUTH=1` (previews only, never production).

## Rules the API enforces
- Nothing is saved before the player accepts the terms version (`POST /api/consent`), including the profile.
- Picks and the total-goals guess stay editable until `lock_at`; after that the round is closed. Re-saving never grants the save XP twice.
- Frames are unlocked by `FRAME_RULES` (tier ever subscribed + achievement or level) and are never removed; `admin_crown` is never granted to players.
- Paid contests stay closed until `PAID_OPEN=1`; admins can always test them.

## Tests
`node --experimental-sqlite test/api.test.mjs` (Node 22+, D1 emulated with node:sqlite). The suite covers Telegram signature auth, the consent gate, names, frames, tier gating, boost, settlement and the football API stubs, and it passes as of this commit.
