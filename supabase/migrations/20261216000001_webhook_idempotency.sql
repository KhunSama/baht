-- Baht Phase 2: webhook idempotency and retention (context.md sections 6.2, 9.8).
--
-- LINE can deliver the same webhook event more than once (redelivery, retries).
-- claim_webhook_event() lets exactly ONE request "claim" each event id, even if
-- two requests arrive at the same moment, because the unique index on
-- line_webhook_event_id decides the winner.

-- Returns one row:
--   outcome  = 'claimed'   -> you own this event; process it
--              'duplicate' -> already handled or in progress; skip it
--   event_row_id           -> the webhook_events row (use it to record the result)
--
-- A previously FAILED event can be claimed again, so a redelivery retries it.
-- Events with no id (rare) cannot be deduplicated and are always claimed.
create or replace function public.claim_webhook_event(
  p_event_id     text,
  p_message_id   text,
  p_event_type   text,
  p_line_user_id text
)
returns table (outcome text, event_row_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.webhook_events
    (line_webhook_event_id, line_message_id, event_type, line_user_id, status)
  values
    (p_event_id, p_message_id, p_event_type, p_line_user_id, 'processing')
  on conflict (line_webhook_event_id) do nothing
  returning id into v_id;

  if v_id is not null then
    return query select 'claimed'::text, v_id;
    return;
  end if;

  -- Already seen. Re-claim it only if the earlier attempt failed.
  update public.webhook_events
     set status = 'processing', error_code = null, processed_at = null
   where line_webhook_event_id = p_event_id
     and status = 'failed'
  returning id into v_id;

  if v_id is not null then
    return query select 'claimed'::text, v_id;
  else
    return query select 'duplicate'::text, null::uuid;
  end if;
end;
$$;

-- Retention: webhook_events only exist for idempotency and debugging, so old
-- rows can be deleted. Returns how many rows were removed. LINE stops
-- redelivering long before this window, so 30 days is a safe default.
create or replace function public.purge_old_webhook_events(p_older_than_days integer default 30)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_older_than_days < 1 then
    raise exception 'p_older_than_days must be at least 1';
  end if;

  delete from public.webhook_events
   where received_at < now() - make_interval(days => p_older_than_days)
     and status in ('processed', 'failed');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Server-only, like the other functions (see migration 2).
revoke all on function public.claim_webhook_event(text, text, text, text) from public;
revoke all on function public.purge_old_webhook_events(integer) from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function public.claim_webhook_event(text, text, text, text) from %I', r);
      execute format('revoke all on function public.purge_old_webhook_events(integer) from %I', r);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.claim_webhook_event(text, text, text, text) to service_role;
    grant execute on function public.purge_old_webhook_events(integer) to service_role;
  end if;
end;
$$;
