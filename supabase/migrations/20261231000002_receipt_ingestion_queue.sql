-- Baht Phase 5.2A: durable LINE image-ingestion queue.
-- This queue only retrieves and stores LINE images. Gemini receipt extraction
-- remains in the separate public.receipt_jobs queue (Phase 5.4).

create table public.receipt_ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  line_user_id text not null check (length(btrim(line_user_id)) > 0),
  line_message_id text not null check (length(btrim(line_message_id)) > 0),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 5),
  available_at timestamptz not null default now(),
  locked_until timestamptz,
  lease_token uuid,
  receipt_id uuid,
  error_code text check (error_code is null or error_code ~ '^[A-Z0-9_]{1,40}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint receipt_ingestion_attempts_within_limit check (attempts <= max_attempts),
  constraint receipt_ingestion_user_message_key unique (user_id, line_message_id),
  constraint receipt_ingestion_receipt_owner_fkey
    foreign key (user_id, receipt_id)
    references public.receipts (user_id, id)
    on delete set null (receipt_id),
  constraint receipt_ingestion_lease_state_valid check (
    (status = 'processing' and lease_token is not null and locked_until is not null)
    or
    (status <> 'processing' and lease_token is null and locked_until is null)
  ),
  constraint receipt_ingestion_completed_has_receipt check (
    status <> 'completed' or receipt_id is not null
  )
);

create index receipt_ingestion_claim_idx
  on public.receipt_ingestion_jobs (available_at, created_at)
  where status in ('pending', 'processing');

create index receipt_ingestion_user_created_idx
  on public.receipt_ingestion_jobs (user_id, created_at desc);

create trigger receipt_ingestion_jobs_set_updated_at
  before update on public.receipt_ingestion_jobs
  for each row execute function public.set_updated_at();

alter table public.receipt_ingestion_jobs enable row level security;
revoke all on public.receipt_ingestion_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.receipt_ingestion_jobs to service_role;

-- Enqueue idempotently. A repeated LINE message returns its original job ID.
create or replace function public.enqueue_receipt_ingestion_job(
  p_user_id uuid,
  p_line_user_id text,
  p_line_message_id text
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_job_id uuid;
begin
  if p_user_id is null
     or p_line_user_id is null or length(btrim(p_line_user_id)) = 0
     or p_line_message_id is null or length(btrim(p_line_message_id)) = 0 then
    raise exception 'Invalid receipt ingestion parameters';
  end if;

  perform 1 from public.users
   where id = p_user_id
     and line_user_id = p_line_user_id
     and is_active = true
   for share;

  if not found then
    raise exception 'Approved user not found' using errcode = 'P0002';
  end if;

  insert into public.receipt_ingestion_jobs (
    user_id, line_user_id, line_message_id
  ) values (
    p_user_id, p_line_user_id, p_line_message_id
  )
  on conflict (user_id, line_message_id) do nothing
  returning id into v_job_id;

  if v_job_id is null then
    select id into v_job_id
      from public.receipt_ingestion_jobs
     where user_id = p_user_id
       and line_message_id = p_line_message_id;
  end if;

  return v_job_id;
end;
$$;

-- Claim one due job. Expired leases are reclaimable; exhausted leases fail.
create or replace function public.claim_receipt_ingestion_job()
returns setof public.receipt_ingestion_jobs
language plpgsql
set search_path = public
as $$
begin
  update public.receipt_ingestion_jobs j
     set status = 'failed',
         lease_token = null,
         locked_until = null,
         error_code = 'MAX_ATTEMPTS'
   where j.status = 'processing'
     and j.locked_until <= now()
     and j.attempts >= j.max_attempts;

  return query
  with candidate as (
    select j.id
      from public.receipt_ingestion_jobs j
     where j.attempts < j.max_attempts
       and (
         (j.status = 'pending' and j.available_at <= now())
         or (j.status = 'processing' and j.locked_until <= now())
       )
     order by j.available_at, j.created_at
     for update skip locked
     limit 1
  ), claimed as (
    update public.receipt_ingestion_jobs j
       set status = 'processing',
           attempts = j.attempts + 1,
           lease_token = gen_random_uuid(),
           locked_until = now() + interval '2 minutes',
           error_code = null
      from candidate c
     where j.id = c.id
     returning j.*
  )
  select c.* from claimed c;
end;
$$;

-- Complete only for the current, unexpired lease and a matching stored receipt.
create or replace function public.complete_receipt_ingestion_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_receipt_id uuid
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_job public.receipt_ingestion_jobs%rowtype;
begin
  if p_job_id is null or p_lease_token is null or p_receipt_id is null then
    raise exception 'Invalid receipt ingestion completion parameters';
  end if;

  select * into v_job
    from public.receipt_ingestion_jobs
   where id = p_job_id
     and status = 'processing'
     and lease_token = p_lease_token
     and locked_until > now()
   for update;

  if not found then
    return false;
  end if;

  perform 1
    from public.receipts r
   where r.id = p_receipt_id
     and r.user_id = v_job.user_id
     and r.line_message_id = v_job.line_message_id
   for update;

  if not found then
    raise exception 'Stored receipt does not match ingestion job';
  end if;

  update public.receipt_ingestion_jobs
     set status = 'completed',
         receipt_id = p_receipt_id,
         lease_token = null,
         locked_until = null,
         error_code = null
   where id = v_job.id;

  return true;
end;
$$;

-- Retry with a bounded delay; after the final attempt mark the job failed.
create or replace function public.fail_receipt_ingestion_job(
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
  v_job public.receipt_ingestion_jobs%rowtype;
  v_new_status text;
begin
  if p_job_id is null or p_lease_token is null
     or p_error_code is null
     or p_error_code !~ '^[A-Z0-9_]{1,40}$'
     or p_retry_delay_seconds is null
     or p_retry_delay_seconds < 0
     or p_retry_delay_seconds > 3600 then
    raise exception 'Invalid receipt ingestion failure parameters';
  end if;

  select * into v_job
    from public.receipt_ingestion_jobs
   where id = p_job_id
     and status = 'processing'
     and lease_token = p_lease_token
     and locked_until > now()
   for update;

  if not found then
    return false;
  end if;

  v_new_status := case
    when v_job.attempts >= v_job.max_attempts then 'failed'
    else 'pending'
  end;

  update public.receipt_ingestion_jobs
     set status = v_new_status,
         available_at = case
           when v_new_status = 'pending'
             then now() + make_interval(secs => p_retry_delay_seconds)
           else available_at
         end,
         lease_token = null,
         locked_until = null,
         error_code = p_error_code
   where id = v_job.id;

  return true;
end;
$$;

revoke all on function public.enqueue_receipt_ingestion_job(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.claim_receipt_ingestion_job()
  from public, anon, authenticated;
revoke all on function public.complete_receipt_ingestion_job(uuid, uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.fail_receipt_ingestion_job(uuid, uuid, text, integer)
  from public, anon, authenticated;

grant execute on function public.enqueue_receipt_ingestion_job(uuid, text, text) to service_role;
grant execute on function public.claim_receipt_ingestion_job() to service_role;
grant execute on function public.complete_receipt_ingestion_job(uuid, uuid, uuid) to service_role;
grant execute on function public.fail_receipt_ingestion_job(uuid, uuid, text, integer) to service_role;
