# Baht Phase 3 — MVP integration patch

This is an implementation candidate based on the uploaded source ZIP, **not yet verified against your live Supabase/LINE environment**.

## What changed
- Verified/allowlisted LINE text events enqueue one durable AI job keyed by user and LINE message ID; a quick acknowledgement is sent.
- A new SQL RPC (`finalize_ai_proposal`) atomically marks a leased AI job completed and creates a unique LINE delivery outbox row for its pending proposal.
- AI worker calls that RPC instead of completing the job without creating a notification.
- Delivery worker validates proposal status/expiry, linked LINE user activity/allowlist, and the database result before sending.
- LINE Push uses a stable retry key, and only accepts HTTP 409 as a duplicate when LINE supplies its accepted-request-id header.
- Protected worker endpoint now supports `process-one` and `deliver-one` modes.
- Existing LINE processor tests updated for queueing behavior.

## Required setup
1. Back up your project. Copy the changed files from this ZIP into your project (or review the patch before merging).
2. Apply `supabase/migrations/20261216000007_finalize_ai_delivery.sql` **once**, using your existing migration process. If using the SQL Editor, reconcile migration history before later using CLI migration push.
3. Keep `AI_WORKER_ENABLED=false` until after running all checks: `npx tsc --noEmit`, `npx vitest run`, `npm run build`.
4. When ready to run an isolated test, enable the worker **locally only** (`AI_WORKER_ENABLED=true`, restart dev server). Send one fictional LINE text message from your allowlisted user.
5. In PowerShell from your project root, load `$secret` from `.env.local` as before and call the worker manually:
   - AI processing: `curl.exe -i -X POST http://localhost:3000/api/internal/ai-worker -H "Authorization: Bearer $secret" -H "x-baht-worker-mode: process-one"`
   - LINE delivery: `curl.exe -i -X POST http://localhost:3000/api/internal/ai-worker -H "Authorization: Bearer $secret" -H "x-baht-worker-mode: deliver-one"`
6. Confirm the proposal via LINE, then verify exactly one record exists in `public.transactions` for that test. Turn the feature flag off afterward.

## Limitations / important next work
- **Manual worker trigger only**: Vercel Hobby does not provide a near-real-time worker scheduler in this patch. The two endpoint calls are separate and require an authenticated caller. Never expose the worker secret in the browser.
- **No complete Edit or clarification workflow**: Edit is a placeholder; ambiguous/non-transaction messages complete without user notification.
- **15-minute proposal expiry**: call the delivery worker promptly after AI processing; stale confirmations are skipped.
- **Free tier**: Gemini free quota and LINE push quota are finite; no guarantee of zero charges if you enable paid billing elsewhere.
- **Delivery retry**: stable LINE retry keys reduce duplicate acceptance within LINE's retention window; exactly-once delivery cannot be guaranteed indefinitely. No automated cron/reconciliation is included.
- **Lease timeout**: long Gemini calls can expire the 2-minute lease; an expired worker cannot complete its job.
- **Money precision and user-facing validation**: still use JS numbers; before production usage adopt decimal-safe money and improve date/category clarification.
- **No real end-to-end tests were run in this environment**: dependencies were unavailable to install here. Do not deploy before local tests and a controlled LINE test pass.
