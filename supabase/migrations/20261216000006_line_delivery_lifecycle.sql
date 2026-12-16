
-- Baht Phase 3: LINE delivery lifecycle.
-- Only trusted server-side code may execute these functions.

create or replace function public.claim_line_delivery()
returns setof public.line_deliveries
language plpgsql
set search_path = public
as $$
begin
  -- Retire exhausted expired leases.
  update public.line_deliveries
     set status = 'failed',
         error_code = 'MAX_ATTEMPTS',
         locked_until = null,
         lease_token = null
   where status = 'sending'
     and locked_until <= now()
     and attempts >= max_attempts;

  return query
  with candidate as (
    select id
    from public.line_deliveries
    where attempts < max_attempts
      and (
        (status = 'pending' and available_at <= now())
        or
        (status = 'sending' and locked_until <= now())
      )
    order by available_at, created_at
    for update skip locked
    limit 1
  )
  update public.line_deliveries d
     set status = 'sending',
         attempts = d.attempts + 1,
         lease_token = gen_random_uuid(),
         locked_until = now() + interval '2 minutes'
    from candidate
   where d.id = candidate.id
  returning d.*;
end;
$$;

create or replace function public.complete_line_delivery(
  p_delivery_id uuid,
  p_lease_token uuid
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.line_deliveries
     set status = 'sent',
         sent_at = now(),
         locked_until = null,
         lease_token = null,
         error_code = null
   where id = p_delivery_id
     and status = 'sending'
     and lease_token = p_lease_token
     and locked_until > now();

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

create or replace function public.fail_line_delivery(
  p_delivery_id uuid,
  p_lease_token uuid,
  p_error_code text,
  p_retry_delay_seconds integer default 60
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_updated integer;
begin
  if p_error_code !~ '^[A-Z0-9_]{1,40}$' then
    raise exception 'Invalid error code';
  end if;

  if p_retry_delay_seconds < 0
     or p_retry_delay_seconds > 3600 then
    raise exception 'Invalid retry delay';
  end if;

  update public.line_deliveries
     set status = case
           when attempts >= max_attempts then 'failed'
           else 'pending'
         end,
         error_code = p_error_code,
         available_at = case
           when attempts >= max_attempts then available_at
           else now() + make_interval(secs => p_retry_delay_seconds)
         end,
         locked_until = null,
         lease_token = null
   where id = p_delivery_id
     and status = 'sending'
     and lease_token = p_lease_token
     and locked_until > now();

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke all on function public.claim_line_delivery()
  from public, anon, authenticated;

revoke all on function public.complete_line_delivery(uuid, uuid)
  from public, anon, authenticated;

revoke all on function public.fail_line_delivery(uuid, uuid, text, integer)
  from public, anon, authenticated;

grant execute on function public.claim_line_delivery()
  to service_role;

grant execute on function public.complete_line_delivery(uuid, uuid)
  to service_role;

grant execute on function public.fail_line_delivery(uuid, uuid, text, integer)
  to service_role;
