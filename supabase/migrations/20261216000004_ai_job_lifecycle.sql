
-- Baht Phase 3: AI job lifecycle management.

-- Prevent claiming jobs that have exhausted retries.
create or replace function public.claim_ai_job()
returns setof public.ai_jobs
language plpgsql
set search_path = public
as $$
begin
  -- First, retire jobs whose lease expired and attempts are exhausted.
  update public.ai_jobs
     set status = 'failed',
         error_code = 'MAX_ATTEMPTS',
         locked_until = null,
         lease_token = null
   where status = 'processing'
     and locked_until <= now()
     and attempts >= max_attempts;

  return query
  with candidate as (
    select id
    from public.ai_jobs
    where attempts < max_attempts
      and (
        (status = 'pending' and available_at <= now())
        or
        (status = 'processing' and locked_until <= now())
      )
    order by available_at, created_at
    for update skip locked
    limit 1
  )
  update public.ai_jobs j
     set status = 'processing',
         attempts = j.attempts + 1,
         lease_token = gen_random_uuid(),
         locked_until = now() + interval '2 minutes'
    from candidate
   where j.id = candidate.id
  returning j.*;
end;
$$;

-- Complete only if the caller still owns the active lease.
create or replace function public.complete_ai_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_proposal_id uuid default null
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.ai_jobs
     set status = 'completed',
         proposal_id = p_proposal_id,
         locked_until = null,
         lease_token = null,
         error_code = null
   where id = p_job_id
     and status = 'processing'
     and lease_token = p_lease_token
     and locked_until > now();

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

-- Schedule a retry, or permanently fail if attempts are exhausted.
create or replace function public.fail_ai_job(
  p_job_id uuid,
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

  update public.ai_jobs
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
   where id = p_job_id
     and status = 'processing'
     and lease_token = p_lease_token
     and locked_until > now();

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

-- Keep these functions server-only.
revoke all on function public.claim_ai_job()
  from public, anon, authenticated;
revoke all on function public.complete_ai_job(uuid, uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.fail_ai_job(uuid, uuid, text, integer)
  from public, anon, authenticated;

grant execute on function public.claim_ai_job()
  to service_role;
grant execute on function public.complete_ai_job(uuid, uuid, uuid)
  to service_role;
grant execute on function public.fail_ai_job(uuid, uuid, text, integer)
  to service_role;
