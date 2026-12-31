# Database

> Updated 31 December 2026. This document describes the current migration set in `supabase/migrations/`.

Baht uses **Supabase PostgreSQL**. The schema lives in `supabase/migrations/` and is the single source of truth. Never change tables by clicking in the dashboard; add a new migration instead. The current schema includes receipt metadata and a private Storage bucket, but the application does not yet implement the complete LINE image-ingestion and Gemini receipt-extraction workflow (Phase 5).

## Migrations

| File                                         | Purpose                                                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `20261214000001_initial_schema.sql`          | Seven tables, constraints, indexes, `updated_at` triggers                                                  |
| `20261214000002_integrity_and_security.sql`  | Ownership triggers, atomic `confirm_transaction_proposal()`, Row Level Security, private `receipts` bucket |
| `20261214000003_seed_default_categories.sql` | 10 expense + 6 income default categories (safe to re-run)                                                  |
| `20261216000001_webhook_idempotency.sql`     | `claim_webhook_event()` (exactly-once event claiming) and `purge_old_webhook_events()` (retention)         |
| `20261216000002_atomic_cancellation.sql`     | `cancel_transaction_proposal()`                                                                            |
| `20261216000003_ai_jobs.sql`                 | `ai_jobs` queue and `claim_ai_job()`                                                                       |
| `20261216000004_ai_job_lifecycle.sql`        | Job retries, completion and failure                                                                        |
| `20261216000005_line_deliveries.sql`         | `line_deliveries` outbox                                                                                   |
| `20261216000006_line_delivery_lifecycle.sql` | Delivery claim, completion and failure                                                                     |
| `20261216000007_finalize_ai_delivery.sql`    | `finalize_ai_proposal()`                                                                                   |
| `20261217000001_edit_and_privacy.sql`        | Edit state, text scrubbing, `purge_old_ai_jobs()`                                                          |
| `20261223000001_atomic_proposal_edit.sql`    | Atomic transaction-proposal edit lifecycle |
| `20261223000002_auth_rate_limit.sql`          | Hashed-identifier authentication rate limiting |
| `20261223000003_revocable_sessions.sql`       | Revocable application sessions |
| `20261223000004_ai_usage_quotas.sql`          | Per-user and global AI usage quotas |
| `20261223000005_ai_job_quota_deferral.sql`    | Defer AI jobs until the next Bangkok quota reset |
| `20261228000001_ai_quota_hardening.sql`       | Harden AI quota enforcement |
| `20261228000002_gemini_usage_ledger.sql`      | Idempotent Gemini request reservations and token accounting |
| `20261228000003_ai_job_processing_stages.sql` | Persist extraction/categorization stages and accounting state |

Migrations run in filename order. Create new ones with a later timestamp prefix.

## Tables

```text
users ─┬─< categories (user_id NULL = global default)
       ├─< transactions >─ categories
       │        ▲
       │        └─ receipts ─ transaction_proposals
       ├─< transaction_proposals
       ├─< receipts
       └─< ai_insights

webhook_events   (standalone: idempotency + operations)
```

- **users**: one row per approved LINE account (`line_user_id` is unique).
- **categories**: global defaults have `user_id IS NULL`. Names are unique per owner and type, ignoring case.
- **transaction_proposals**: AI-extracted data that is **not yet confirmed**. Never counted in totals.
- **transactions**: confirmed records only. The only source for dashboard numbers.
- **receipts**: metadata for private images (the image itself is in Storage).
- **ai_insights**: generated summaries with the numeric facts they were based on.
- **webhook_events**: LINE event ids for idempotency. No raw payloads are stored.

### Deviations from `context.md` §9 (small, deliberate)

| Change                                           | Why                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `categories.name_th` added                       | The bot replies in Thai (e.g. อาหารและเครื่องดื่ม); `name` stays English.                      |
| `transaction_proposals.confirmed_transaction_id` | Lets a repeated "Confirm" return the original transaction instead of creating a duplicate. |

## Money

All amounts are `NUMERIC(14,2)`: exact decimals, never floating point. Amounts are always **positive**; `type` (`income` / `expense`) carries the direction. In TypeScript, treat amounts as **strings** (e.g. `"120.00"`) at boundaries.

## Integrity rules enforced by the database

- Amount must be greater than zero; type, source and status must be valid values.
- A proposal cannot be `pending_confirmation` or `confirmed` unless type, amount, description and date are all filled in.
- A category must be global or owned by the same user, and its type must match the record's type.
- A transaction can only link to a receipt owned by the same user.
- Receipt `storage_path` cannot contain `..` or start with `/`; MIME type is limited to JPEG/PNG/WebP.
- The same LINE message cannot create two proposals for one user.

## Confirming a proposal (atomic)

```sql
select * from confirm_transaction_proposal(:user_id, :proposal_id);
-- returns: outcome, new_transaction_id
```

| `outcome`           | Meaning                                                                     |
| ------------------- | --------------------------------------------------------------------------- |
| `confirmed`         | Transaction created (and linked receipt updated) in one database step       |
| `already_confirmed` | Repeat tap: returns the **original** transaction id, creates nothing        |
| `expired`           | Past `expires_at`; the proposal is marked `expired`                         |
| `not_confirmable`   | Status is cancelled, failed, processing, needs_clarification, or expired    |
| `not_found`         | No such proposal **for this user** (another user's proposal looks the same) |

The proposal row is locked with `FOR UPDATE`, so two simultaneous confirmations cannot both succeed. Expiry is enforced here, in the database.

`expire_stale_proposals()` marks overdue open proposals as expired (housekeeping; call it on a schedule later).

## Webhook idempotency and retention

LINE may deliver the same event more than once. `claim_webhook_event(event_id, message_id, event_type, line_user_id)` returns `outcome` and `event_row_id`:

| `outcome`   | Meaning                                                                     |
| ----------- | --------------------------------------------------------------------------- |
| `claimed`   | First delivery (or a retry of a **failed** event). The caller processes it. |
| `duplicate` | Already processed, or still in progress. The caller skips it.               |

The unique index on `line_webhook_event_id` decides the winner, so two simultaneous requests cannot both claim an event. `webhook_events` stores metadata only (ids, type, status, a safe error code), never message text.

`purge_old_webhook_events(days default 30)` deletes finished (`processed` / `failed`) rows older than the window. Run it occasionally (for example from the SQL Editor, or a scheduled job later): `select purge_old_webhook_events(30);`

## Security model

- **Row Level Security is ON for every table with no policies.** The browser-facing roles (`anon`, `authenticated`) can read and write nothing, and their default privileges are revoked.
- Only server code using `SUPABASE_SERVICE_ROLE_KEY` can access data. That key **bypasses RLS**, so every query for private data must be filtered by the authenticated user's internal id. Access goes through `src/lib/supabase/server.ts`, which is `server-only`.
- The `receipts` Storage bucket is **private** (10 MB, JPEG/PNG/WebP). The initial receipt metadata constraint allows up to 20 MB, so Phase 5 must reconcile this mismatch and enforce one effective limit before upload. Serve images only through short-lived signed URLs.
- When you add a table in a later migration, enable RLS on it and revoke privileges from `anon`/`authenticated` as the second migration does.

## Seed data and re-running

The default categories are inserted by a migration with a `WHERE NOT EXISTS` guard, so applying it again adds nothing.

## Tests

`npm test` applies every migration to a throwaway in-memory PostgreSQL ([PGlite](https://pglite.dev)) and checks constraints, ownership rules, seed idempotency, exact decimals, confirmation atomicity, expiry and RLS. No Docker or Supabase project is needed.

## Applying migrations to your Supabase project

**Option A: SQL Editor (simplest)**

1. Supabase Dashboard → **SQL Editor** → **New query**.
2. Paste the contents of each migration file, **one at a time, in order**, and click **Run** each time.

**Option B: Supabase CLI**

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

Then verify with `npm run db:check`.
