# Archived: Phase 3 handoff (historical)

> **Archived on 31 December 2026.** This document describes an earlier Phase 3 checkpoint and is not current setup or deployment guidance. Do not follow its migration instructions or environment-variable list as authoritative.

Baht has since implemented Phases 0–4, completed additional security hardening, and deployed the application to `https://baht-eight.vercel.app`. The current source of truth is [`context.md`](./context.md), with setup details in [`README.md`](./README.md), [`docs/database.md`](./docs/database.md), and [`docs/line-setup.md`](./docs/line-setup.md).

The original handoff is retained below for historical context only.

---

# Baht Phase 3: what to do after unzipping

Not yet tested against live Supabase, LINE or Gemini.

1. Apply any migration in `supabase/migrations/` you have not run yet, in order. The new one is `20261217000001_edit_and_privacy.sql`. Apply it before running the new code.
2. In `.env.local` (and Vercel) set `GEMINI_API_KEY`, `AI_WORKER_SECRET` (32+ characters) and `AI_WORKER_ENABLED=true`.
3. Run `npm ci`, `npm test`, `npm run build`, `npm run db:check`.
4. After deploying, set up the Supabase Cron job in `docs/line-setup.md` ("Background worker").
5. Try in LINE: an expense, an income, "120 บาท", an entry with a date, then Confirm, Edit and Cancel.

## Known limits

- A clarification is answered by resending the whole entry in one message; Baht does not merge a follow-up with the earlier message.
- Tapping Edit and sending a correction cancels the old proposal. If the correction is unclear, send the whole entry again.
- Amounts are still JavaScript numbers in application code (the database stores exact decimals).
- Proposals expire after 30 minutes.
- Confirmations use LINE push messages, which count toward the monthly quota; so do the new "could not process" replies.
