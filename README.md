# ZINGO (rebuild)

Telegram Mini App: Free / Pro / VIP football prediction competitions.
- `public/index.html`: the interactive design, wired to the API (when opened outside Telegram it falls back to its built-in demo data, so the design can be reviewed in a browser).
- `worker.js`: the live API — routes, D1 schema, Telegram auth and webhook, points and settlement.
- Old code: tag `legacy-before-rebuild`.

## API (worker.js)
Auth: Telegram `initData` (HMAC) in `X-Telegram-Init-Data`, or a signed device session in `X-Session-Token` for the standalone Android/PWA build (`POST /api/auth/device`). Both read and write the same D1 database. Tables are created automatically (`z_*`, no clash with the legacy ones).
- `GET /api/me`, `POST /api/profile` (name 30-day lock, emblem, frame)
- `GET /api/round?tier=free|pro|vip`, `POST /api/predict` (a pick can be edited until the round locks; one boost per round), `POST /api/total`, `GET /api/ranking?tier=`
- Friend challenge (تحدي الصديق, free for everyone): `GET /api/challenge/options`, `GET /api/challenge/list`, `GET /api/challenge/state?id=|?code=`, `POST /api/challenge/create`, `/join`, `/pick`, `/captain`, `/lock`, `/abandon`
- `GET /api/admin/lineups` is not exposed; lineups and match ratings are posted with `POST /api/admin/lineup` `{match_id, team:"home"|"away", players:[{id,name,position,shirt,starter,sub_for,rating}]}` — one row per player, exactly 11 starters per team.
- Admin only (`ADMIN_IDS` var, default owner): `POST /api/admin/round`, `/api/admin/settle`, `/api/admin/grant`, `/api/admin/lineup`, `POST /api/admin/sync` (pull real fixtures, lineups and ratings now)
- Optional vars: `ADMIN_IDS` (comma list), `DEV_AUTH=1` (previews only, never production).

## Real matches (Highlightly)
Set `HIGHLIGHTLY_KEY` as a Worker secret (Dashboard → Settings → Variables and Secrets, or `wrangler secret put HIGHLIGHTLY_KEY`). Never commit it.
- Fixtures: `GET /matches?date=YYYY-MM-DD` for the next two days, filtered to the leagues in `highlightly.js`; cached in `z_cmatches`.
- Lineups: `GET /lineups/{id}` (official XI + bench, with photos). Before the official XI is out, an XI is built from `GET /players?teamId=` and stored with `predicted = 1`, so a challenge can start early.
- Ratings: `GET /box-score/{id}` writes `matchRating` and the player photo into `z_match_lineups`; `GET /matches/{id}` writes the final score. A challenge settles once every pick is rated.
- Free plan is 100 requests/day: everything is cached in the Workers cache and in D1, and `/api/health` reports `highlightly: true|false`.

## Outbound webhooks (Svix)
Key events go out through [Svix](https://docs.svix.com/quickstart) (`webhooks.js`): the Worker makes one API call per event, Svix signs it to the Standard Webhooks spec and handles delivery, retries and the delivery log.
- Set `SVIX_API_KEY` as a Worker secret (`wrangler secret put SVIX_API_KEY`); empty in `.env.example`. `SVIX_APP_ID` is optional (default `zingo-pro`). Without a key nothing is sent and the API behaves exactly as before.
- Events: `pick.saved` (a pick was saved or changed — channel `player:<tg>`) and `round.settled` (a round was fully scored, with the round's points table — channel `round:<id>`, one message per round).
- The Svix application and both event types are created on the first send. Add the receiving endpoints (and their subscriptions) for that application in the Svix dashboard — they get every event, signed, with retries.

## The agent's email inbox (AgentMail)
The agent gets its own mailbox through [AgentMail](https://docs.agentmail.to/quickstart) (`agentmail.js`): it creates one inbox, sends and replies through it, and answers replies that AgentMail posts to the signed webhook.
- Set `AGENTMAIL_API_KEY` as a Worker secret (`wrangler secret put AGENTMAIL_API_KEY`); empty in `.env.example`. Without it the integration stays off and the API works as before.
- The inbox is created on the first call and its address is kept in `z_meta` (`agentmail_inbox`), so every deploy sends from the same address.
- `POST /api/agentmail/webhook` receives `message.received`. The body is verified with the Svix signature (`AGENTMAIL_WEBHOOK_SECRET`, starts with `whsec_`) before it is read, with no session needed. The agent answers each thread once, never its own mail, and deduplicates on `event_id`. Create the webhook (event `message.received`) for `https://<worker>/api/agentmail/webhook` in the AgentMail console, then set the secret.
- Admin only: `GET /api/admin/agentmail` shows the inbox and the last reply, `POST /api/admin/agentmail` `{to, subject, text}` sends one email through that inbox. `/api/health` reports `agentmail: true|false`.
- Send one test message with `npm run agentmail:check -- you@example.com` (the recipient is optional; without it the mail goes to the inbox itself).

## Visual check (Browserless)
`browserless_check.mjs` opens the deployed Mini App in a [Browserless](https://docs.browserless.io/baas/quick-start) managed browser over CDP (`puppeteer-core` → `wss://production-sfo.browserless.io`) and writes `artifacts/browserless-check.png` at phone size, next to the existing `artifacts/app-*.png` captures. No local Chrome is downloaded or launched.
- Token: copy `.env.example` to `.env.local` and fill `BROWSERLESS_TOKEN` (from the Browserless dashboard); `.env.local` is git-ignored and never committed. Empty in `.env.example`.
- Run: `npm ci` once, then `npm run check:ui`. A different page: `node browserless_check.mjs https://...`. Without a token the script exits with an error and nothing else in the app is affected.

## Rules the API enforces
- Nothing is saved before the player accepts the terms version (`POST /api/consent`), including the profile.
- Picks and the total-goals guess stay editable until `lock_at`; after that the round is closed. Re-saving never grants the save XP twice.
- Frames are unlocked by `FRAME_RULES` (tier ever subscribed + achievement or level) and are never removed; `admin_crown` is never granted to players.
- Paid contests stay closed until `PAID_OPEN=1`; admins can always test them.
- A challenge drafts 11 players per side from both lineups (goalkeeper first, then 4-3-3), turns alternate A/B, a picked player is closed to both, and each pick has 10 seconds before the server picks at random for the player on the clock.
- Match results and points are saved per match as soon as its score is known; the round itself settles (total goals and weekly XP) only when every match has a result.
- This happens automatically: a Cron Trigger (`*/10 * * * *` in `wrangler.toml`) polls football-data.org for every match past kickoff + 105 minutes, writes the final score, scores the picks and settles the round. Opening the round or the ranking also runs the same pass in the background (at most once every 2 minutes). A match created by hand is linked to its fixture when both club names match, so it gets its result too. Redeploy the Worker after changing the trigger.
- A challenge is cancelled when the friend does not join before kickoff, when the lineups are missing 60 minutes before kickoff, or when the draft is still open at kickoff. Both squads must be locked with a captain.
- Challenge points are the match ratings from the provider; the captain counts twice. A player who did not play is replaced by the substitute who came on in his position, and scores zero when there is none. Results wait until every rating is in, and challenges never enter the weekly ranking or grant XP.

## Tests
`npm ci` once, then `npm test` / `node --experimental-sqlite test/api.test.mjs` (Node 22+, D1 emulated with node:sqlite). The suite covers Telegram signature auth, the consent gate, names, frames, tier gating, boost, settlement and the football API stubs, and it passes as of this commit.
