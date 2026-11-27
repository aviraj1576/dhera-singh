# Dhera Singh Jewellers — AGENTS.md

Next.js 16.2.9 (App Router) + React 19 admin dashboard and webhook handler for Instagram comments/DMs and WhatsApp. Backend = Next.js serverless API routes; data = Supabase; intent/pricing = Anthropic Claude. Deployed on Vercel as `dhera-singh-v15`; webhook callback: `https://dhera-singh-v15.vercel.app/api/webhook`.

## Commands
- `npm run dev` — `next dev --webpack`. The `--webpack` flag is required; plain `next dev` behaves differently in this version.
- `npm run build` — `next build` (also runs typecheck via `tsc`).
- `npm run start` — `next start`
- `npm run lint` — `eslint` (flat config in `eslint.config.mjs`; extends `eslint-config-next`).
- `npm test` — Node's built-in runner on `tests/*.test.mts` (unit tests for the pure text rules in `src/lib/webhook/text-rules.ts`). `tests/` is excluded from `tsconfig.json` because the tests import `.ts` files directly.

## Environment
- Create `.env.local` at the root (`.env*` is gitignored). Required: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, `INSTAGRAM_PAGE_ID`, `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_VERIFY_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, `SESSION_SECRET` (signs staff login cookies; `auth-custom.ts` has a hardcoded dev fallback, so it **must** be set in production).
- `.env.local` already exists locally with real secrets. **Never commit, print, or log tokens/keys.** Show only the first 4 characters when diagnosing. Never put secrets in `NEXT_PUBLIC_*` variables.
- WhatsApp broadcasts (optional until connected): `WHATSAPP_ACCESS_TOKEN` (System User token with `whatsapp_business_messaging` + `whatsapp_business_management`), `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, and `META_APP_ID` (only for uploading template sample photos). Optional `CLAUDE_MODEL` overrides the Claude model.
- `ADMIN_SECRET_KEY` is only for the legacy cron path (`requireAdminKey()` / `requireCronOrAdmin()`, header `x-admin-key`); if unset those return 500. Dashboard/admin API routes use staff sessions instead (see Staff auth below).

## Structure & entrypoints
- `src/app/page.tsx` — dashboard (tabs: `DashboardTab`, `AutomationTab`, `UpdatePriceTab`, `LeadsTab`; admin-only `broadcast/BroadcastTab` and `StaffTab`)
- `src/app/privacy/page.tsx`
- `src/app/api/webhook/route.ts` — Meta webhook: `GET` verify handshake, `POST` Instagram/WhatsApp events
- `src/app/api/{add-product, dashboard-stats, human-reply, update-prices, add-context, cleanup, test}/route.ts` — admin routes
- `src/lib/supabase.ts` — public + service-role (`supabaseAdmin`) Supabase clients
- `src/lib/anthropic.ts` — Claude intent detection and replies (`runJewelleryAgent`)
- `src/lib/price-calculator.ts` — jewellery price math
- `src/lib/auth.ts` — `requireStaff(request, roles?)` guards API routes (verifies the `staff_session` cookie); also legacy `requireAdminKey()` / `requireCronOrAdmin()` for cron
- `src/lib/auth-custom.ts` — `login()`, `verifySession()`, session cookie + `staff_sessions` storage, bcrypt helpers
- `src/lib/login-rate-limit.ts` — brute-force limiter on `login_attempts` (fails open if the table is missing)
- `src/proxy.ts` — redirects unauthenticated page requests to `/login`
- `src/app/api/{auth/login, auth/logout, me, staff}/route.ts` — sign in/out, current user, admin-only staff list/add
- `src/lib/whatsapp/` — WhatsApp Cloud API: `client.ts` (all Graph calls), `templates.ts` (pure: template validation, create payload, per-contact send components), `contacts-import.ts` (pure CSV/paste parsing), `broadcast.ts` (campaign queue + sender), `webhook.ts` (delivery statuses, replies, STOP opt-out, WhatsApp leads)
- `src/app/api/whatsapp/{status, templates, media, contacts, broadcasts, broadcasts/[id]}/route.ts` — admin-only Broadcast APIs
- `src/sql/` — one-off SQL to run in the Supabase SQL editor (`auth-schema.sql`, `login-attempts.sql`, `whatsapp-broadcast.sql`)
- Path alias `@/*` → `./src/*`

## Critical quirks (verified in code)
1. **Webhook signatures** are checked against `INSTAGRAM_APP_SECRET` / `META_APP_SECRET` (`src/lib/webhook/signature.ts`). Production rejects bad signatures with 401; `WEBHOOK_SIGNATURE_MODE=observe` (used in `.env.local`) only logs. If no secret is set at all, verification is skipped with a warning.
2. **Event flow:** `webhook/route.ts` answers 200 at once and processes in `after()`: `event-normaliser.ts` → `bot-logic.ts` (comments, DMs, ice-breaker postbacks, echoes). Text decisions (comment intent, product picks, phone/name parsing, DELETE/STOP) live in `text-rules.ts`. Products are matched by `products.reel_code` (the post shortcode), so `/p/` and `/reel/` links to the same post match. An echo whose message ID isn't in `outbound_messages` means staff typed in the Instagram app: the bot pauses 12 h for that customer.
3. **Next.js 16 differs from older versions.** There is no `middleware.ts`; the bundled docs under `node_modules/next/dist/docs/` describe `proxy.ts` and the `after()` helper. Read them before adding middleware or background work.
4. **Staff auth (email + password).** `staff_profiles` has **no `id` or `email` column** — the key is `user_id` and the login email is `username` (stored lowercase). `user_id` has a FOREIGN KEY to Supabase `auth.users(id)`, so adding staff = create an Auth user, then a `staff_profiles` row with a bcrypt `password_hash`; admins do this from the dashboard **Staff** tab (`POST /api/staff`). Login uses `staff_profiles.password_hash` only — the Auth user's own password is unused. Roles: `admin` | `agent`. Don't reintroduce Supabase Auth cookie checks (`@supabase/ssr` is no longer used by any code). Never commit real passwords, including in SQL comments.
5. Graph API base is `https://graph.facebook.com/${META_GRAPH_VERSION:-v25.0}`; the token goes in the `Authorization: Bearer` header (`graph-client.ts`). Error 190 sets `admin_config.token_status = invalid` and the Dashboard tab shows a red banner. The Page token's data access expires 2027-01-08 and must be renewed before then.
5a. Claude: default model `claude-opus-5-5` (override with `CLAUDE_MODEL`); `claude-sonnet-4-20250514` was retired 2026-06-15. Claude only answers shop questions from `company_info`; prices, weights and purities always come from the database. A reply starting `[HANDOFF]` escalates and pauses the bot 12 h for that customer.
6. Tables: `products`, `metal_prices`, `company_info`, `conversations`, `processed_events`, `sender_rate_limits`, `message_buffer`, `recent_replies`, `admin_config`, `staff_profiles`, `staff_sessions`, `login_attempts`. Also `leads`, `lead_interests`, `reel_context`, `outbound_messages`. RLS is on everywhere; `metal_prices` allows anonymous read. Writes use the service-role client. supabase-js **returns** errors instead of throwing, so check `error` on every write. `admin_config` has only `key`, `value` (text) and `created_at`, and `leads` has **no `updated_at`** either; writing a missing column fails the whole statement. `lead_interests` has no unique constraint, so don't `upsert` with `onConflict` on it.
6a. **WhatsApp broadcasts.** Templates live on Meta (not in our DB); only `APPROVED` ones can be sent, and the server re-reads the template from Meta before sending. Tables `wa_contacts`, `wa_broadcasts`, `wa_broadcast_recipients` and view `wa_broadcast_stats` come from `src/sql/whatsapp-broadcast.sql`. Campaigns go only to `opted_in = true` contacts with no `opted_out_at`; STOP / "Stop promotions" replies and Meta errors 131050/130403 opt people out. Sending claims recipients `queued → sending` atomically in batches inside `after()` (`maxDuration = 300`); a stalled campaign is resumed from the dashboard (`POST /api/whatsapp/broadcasts/[id]` `{action: "resume"}`), which is safe to run in parallel. Instagram leads are copied in as **not** opted in (they agreed to a call, not marketing). Count-only (`head: true`) selects return no error on a missing table, so probe tables with a normal select.
7. Ice breakers: stored on Instagram, not in the Meta app dashboard. Default wording is in `src/lib/webhook/ice-breakers.ts`; edits made in the Automation tab are saved in `admin_config.ice_breakers_questions` and only reach Instagram on **Sync** (`POST /api/ice-breakers/sync`); `DELETE /api/ice-breakers` removes them from Instagram and keeps the saved wording. `payload` values are fixed (`bot-logic.ts` replies by payload), only the question text is editable.

## Verification
- `npm run dev`, open http://localhost:3000. Test the webhook handshake with `GET /api/webhook?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=<challenge>`.

## Existing instruction sources
- `CLAUDE.md` contains only `@AGENTS.md` — this file is the source of truth.
- `dhera-singh-fix-guide.md` — separate phased remediation plan (security, webhook hardening, DM flow, leads, ice breakers). It is a task plan, not repo convention; its proposed code does not exist yet.
