-- Baht Phase 5.1: durable receipt-processing queue.
-- Receipt images remain in the existing private Storage bucket.
-- This migration adds queue metadata and lease-protected lifecycle RPCs.

-- Align the database limit with the existing private Storage bucket (10 MiB).
alter table public.receipts
  drop constraint if exists receipts_size_valid;

alter table public.receipts
  add constraint receipts_size_valid
  check (file_size_bytes > 0 and file_size_bytes <= 10485760);

-- LINE message idempotency. NULL remains available for non-LINE/manual flows.
alter table public.receipts
  add column line_message_id text;

create unique index receipts_user_line_message_key
  on public.receipts (user_id, line_message_id)
  where line_message_id is not null;

-- Composite uniqueness supports an ownership-preserving FK from receipt_jobs.
create unique index receipts_user_id_id_key
  on public.receipts (user_id, id);

create table public.receipt_jobs (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null unique,
  user_id uuid not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'failed')),
  attempts integer not null default 0
    check (attempts >= 0 and attempts <= 3),
  max_attempts integer not null default 3
    check (max_attempts between 1 and 3),
  available_at timestamptz not null default now(),
  locked_until timestamptz,
  lease_token uuid,
  error_code text
    check (error_code is null or error_code ~ '^[A-Z0-9_]{1,40}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint receipt_jobs_attempts_within_limit
    check (attempts <= max_attempts),
  constraint receipt_jobs_receipt_owner_fkey
    foreign key (user_id, receipt_id)
    references public.receipts (user_id, id)
    on delete cascade,
  constraint receipt_jobs_lease_state_valid
    check (
      (status = 'processing' and lease_token is not null and locked_until is not null)
      or
      (status <> 'processing' and lease_token is null and locked_until is null)
    )
);

create index receipt_jobs_claim_idx
  on public.receipt_jobs (available_at, created_at)
  where status in ('pending', 'processing');

create index receipt_jobs_user_created_idx
  on public.receipt_jobs (user_id, created_at desc);

create trigger receipt_jobs_set_updated_at
  before update on public.receipt_jobs
  for each row execute function public.set_updated_at();

alter table public.receipt_jobs enable row level security;
revoke all on public.receipt_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.receipt_jobs to service_role;

-- Enqueue exactly one job per receipt. Repeated calls return the existing job.
create or replace function public.enqueue_receipt_job(
  p_receipt_id uuid,
  p_user_id uuid
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_job_id uuid;
begin
  if p_receipt_id is null or p_user_id is null then
    raise exception 'Invalid receipt job parameters';
  end if;

  perform 1
    from public.receipts
   where id = p_receipt_id and user_id = p_user_id
   for update;

  if not found then
    raise exception 'Receipt not found' using errcode = 'P0002';
  end if;

  insert into public.receipt_jobs (receipt_id, user_id)
  values (p_receipt_id, p_user_id)
  on conflict (receipt_id) do nothing
  returning id into v_job_id;

  if v_job_id is null then
    select id into v_job_id
      from public.receipt_jobs
     where receipt_id = p_receipt_id and user_id = p_user_id;
  end if;

  if v_job_id is null then
    raise exception 'Receipt job ownership mismatch';
  end if;

  return v_job_id;
end;
$$;

-- Atomically claim one due job. Expired leases are recoverable; exhausted
-- jobs are retired and their receipt is marked failed.
create or replace function public.claim_receipt_job()
returns setof public.receipt_jobs
language plpgsql
set search_path = public
as $$
begin
  update public.receipt_jobs j
     set status = 'failed',
         error_code = 'MAX_ATTEMPTS',
         lease_token = null,
         locked_until = null
   where j.status = 'processing'
     and j.locked_until <= now()
     and j.attempts >= j.max_attempts;

  update public.receipts r
     set extraction_status = 'failed'
   where r.id in (
     select j.receipt_id
       from public.receipt_jobs j
      where j.status = 'failed'
        and j.error_code = 'MAX_ATTEMPTS'
   )
     and r.extraction_status <> 'failed';

  return query
  with candidate as (
    select j.id
      from public.receipt_jobs j
     where j.attempts < j.max_attempts
       and (
         (j.status = 'pending' and j.available_at <= now())
         or (j.status = 'processing' and j.locked_until <= now())
       )
     order by j.available_at, j.created_at
     for update skip locked
     limit 1
  ), claimed as (
    update public.receipt_jobs j
       set status = 'processing',
           attempts = j.attempts + 1,
           lease_token = gen_random_uuid(),
           locked_until = now() + interval '2 minutes',
           error_code = null
      from candidate c
     where j.id = c.id
     returning j.*
  ), receipt_update as (
    update public.receipts r
       set extraction_status = 'processing'
      from claimed c
     where r.id = c.receipt_id
       and r.user_id = c.user_id
     returning r.id
  )
  select c.* from claimed c;
end;
$$;

-- Complete only while the worker owns an unexpired lease. The proposal must
-- belong to the same user and originate from this receipt's LINE message.
-- The job and receipt updates commit or roll back together.
create or replace function public.complete_receipt_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_proposal_id uuid
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_job public.receipt_jobs%rowtype;
  v_receipt public.receipts%rowtype;
  v_proposal public.transaction_proposals%rowtype;
begin
  if p_job_id is null or p_lease_token is null or p_proposal_id is null then
    raise exception 'Invalid receipt completion parameters';
  end if;

  select * into v_job
    from public.receipt_jobs
   where id = p_job_id
     and status = 'processing'
     and lease_token = p_lease_token
     and locked_until > now()
   for update;

  if not found then
    return false;
  end if;

  select * into v_receipt
    from public.receipts
   where id = v_job.receipt_id
     and user_id = v_job.user_id
   for update;

  if not found then
    raise exception 'Receipt not found';
  end if;

  select * into v_proposal
    from public.transaction_proposals
   where id = p_proposal_id
     and user_id = v_job.user_id
     and source = 'receipt'
     and status in ('needs_clarification', 'pending_confirmation')
     and (v_receipt.line_message_id is null or line_message_id = v_receipt.line_message_id)
   for update;

  if not found then
    raise exception 'Receipt proposal is not eligible';
  end if;

  update public.receipts
     set proposal_id = v_proposal.id,
         extraction_status = case
           when v_proposal.status = 'pending_confirmation' then 'succeeded'
           else 'needs_review'
         end
   where id = v_receipt.id;

  update public.receipt_jobs
     set status = 'completed',
         lease_token = null,
         locked_until = null,
         error_code = null
   where id = v_job.id;

  return true;
end;
$$;

-- Retry with a bounded delay, or permanently fail after max_attempts.
create or replace function public.fail_receipt_job(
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
  v_job public.receipt_jobs%rowtype;
  v_new_status text;
begin
  if p_job_id is null or p_lease_token is null
     or p_error_code is null
     or p_error_code !~ '^[A-Z0-9_]{1,40}$'
     or p_retry_delay_seconds is null
     or p_retry_delay_seconds < 0
     or p_retry_delay_seconds > 3600 then
    raise exception 'Invalid receipt failure parameters';
  end if;

  select * into v_job
    from public.receipt_jobs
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

  update public.receipt_jobs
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

  -- Keep the receipt's business status synchronized with the queue.
  -- A retryable job returns its receipt to pending; an exhausted job fails it.
  update public.receipts
     set extraction_status = v_new_status
   where id = v_job.receipt_id
     and user_id = v_job.user_id;

  return true;
end;
$$;

revoke all on function public.enqueue_receipt_job(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.claim_receipt_job()
  from public, anon, authenticated;
revoke all on function public.complete_receipt_job(uuid, uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.fail_receipt_job(uuid, uuid, text, integer)
  from public, anon, authenticated;

grant execute on function public.enqueue_receipt_job(uuid, uuid) to service_role;
grant execute on function public.claim_receipt_job() to service_role;
grant execute on function public.complete_receipt_job(uuid, uuid, uuid) to service_role;
grant execute on function public.fail_receipt_job(uuid, uuid, text, integer) to service_role;
