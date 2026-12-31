# LINE setup

Baht talks to LINE through a **Messaging API channel** attached to a LINE Official Account. This page documents the deployed LINE integration: Messaging API webhook, tester allowlist, LINE Login and LIFF dashboard. Receipt-image message processing is planned for Phase 5 and is not yet implemented.

## 1. Secrets

Put these in `.env.local` for local work and in your hosting provider's environment settings (Vercel) for production. Never commit them.

| Variable                    | Where to find it (LINE Developers console)        | Visibility  |
| --------------------------- | ------------------------------------------------- | ----------- |
| `LINE_LOGIN_CHANNEL_ID`     | LINE Login channel → Basic settings (channel ID, not LIFF ID) | server-only |
| `LINE_CHANNEL_SECRET`       | Messaging API channel → Basic settings             | server-only |
| `LINE_CHANNEL_ACCESS_TOKEN` | Messaging API channel → Messaging API → Channel access token | server-only |
| `LINE_ALLOWED_USER_IDS`     | Comma-separated LINE user IDs of approved testers | server-only |
| `NEXT_PUBLIC_LIFF_ID`       | LIFF app → LIFF ID                                 | public       |

Changing environment variables on Vercel requires a **redeploy** before they take effect.

## 2. Webhook

1. Channel → **Messaging API** → **Webhook URL**: `https://<your-domain>/api/line/webhook`
2. Turn **Use webhook** on.
3. Click **Verify**. It should report success (LINE sends an empty, signed request).
4. In the LINE Official Account Manager, turn **off** _Auto-reply messages_ and _Greeting messages_, otherwise LINE sends its own replies next to Baht's.

LINE cannot reach `localhost`. For local development, expose your dev server with an HTTPS tunnel and use the tunnel URL as the webhook URL.

## 3. LINE Login and LIFF

The dashboard is served at `/dashboard`. Configure the LIFF app Endpoint URL to `https://<your-production-domain>/dashboard` (currently `https://baht-eight.vercel.app/dashboard`). Set `NEXT_PUBLIC_LIFF_ID` to the LIFF ID. Set `LINE_LOGIN_CHANNEL_ID` to the numeric LINE Login channel ID; do not use the LIFF ID or the Messaging API channel ID. The backend verifies the LIFF ID token with LINE before creating a Baht session.

## 4. Tester allowlist

Only LINE accounts listed in `LINE_ALLOWED_USER_IDS` can use Baht. Everyone else is told it is invite-only.

To approve someone:

1. Ask them to add the Official Account and send any message.
2. Baht replies with their own LINE user ID (it starts with `U`).
3. Add that ID to `LINE_ALLOWED_USER_IDS`, separated by commas, e.g. `Uaaa...,Ubbb...`.
4. Redeploy (or restart `npm run dev`).

Removing an ID revokes access. To block a user who is still listed, set `is_active = false` on their row in the `users` table.

## 5. What the webhook does

1. Reads the **raw** request body and verifies `x-line-signature` (HMAC-SHA256 with the channel secret, constant-time compare). Invalid or missing signatures get `401` and nothing is processed.
2. Parses the events; a malformed event is skipped without dropping the others.
3. Ignores group and room chats (one-to-one only for now).
4. Claims each event in the database so a redelivered event is processed once.
5. Checks the allowlist, creates the internal user on first contact, and replies.
6. Returns `200`, or `500` if an event failed so LINE can redeliver (already-processed events are skipped).

Logs contain counts and safe error codes only, never message text or tokens.

## 6. Troubleshooting

| Symptom                               | Likely cause                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| **Verify** fails with 401             | Wrong `LINE_CHANNEL_SECRET` (or Vercel not redeployed after changing it)       |
| **Verify** fails with 500             | `LINE_CHANNEL_ACCESS_TOKEN` or Supabase variables missing in the deployment    |
| No reply to messages                  | Webhook is off, wrong URL, or the access token is invalid or expired           |
| Two different replies                 | LINE auto-reply / greeting messages are still on                               |
| Approved but still told "invite-only" | ID not in `LINE_ALLOWED_USER_IDS`, a typo or space, or not redeployed          |
| Error `claim_webhook_event` not found | Migration `20261216000001_webhook_idempotency.sql` was not applied to Supabase |

## 7. Background worker

The webhook processes queued messages after it replies. A Supabase Cron job picks up anything left over (retries, timeouts). Run this once in the SQL Editor, with your own domain and `AI_WORKER_SECRET`. Do not commit the real values.

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('YOUR_AI_WORKER_SECRET', 'ai_worker_secret');

select cron.schedule('baht-workers', '* * * * *', $$
  select net.http_post(
    url := 'https://YOUR-DOMAIN/api/internal/ai-worker',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret
        from vault.decrypted_secrets where name = 'ai_worker_secret'),
      'x-baht-worker-mode', 'run-all'
    ),
    timeout_milliseconds := 60000
  );
$$);

select cron.schedule('baht-purge', '0 20 * * *', $$
  select public.purge_old_ai_jobs();
  select public.purge_old_webhook_events();
$$);
```
