
-- Baht Phase 3: Durable AI transaction jobs
-- Stores minimal message data temporarily.
-- Access restricted to trusted server code.

create table public.ai_jobs (
  id uuid primary key default gen_random_uuid(),

  user_id uuid not null
    references public.users(id) on delete cascade,

  line_message_id text not null,
  line_user_id text not null,

  message_text text not null,

  status text not null default 'pending'
    check (status in (
      'pending', 'processing', 'completed', 'failed'
    )),

  attempts integer not null default 0
    check (attempts >= 0 and attempts <= 3),

  max_attempts integer not null default 3
    check (max_attempts between 1 and 3),

  available_at timestamptz not null default now(),
  locked_until timestamptz,
  lease_token uuid,

  error_code text,
  proposal_id uuid references
    public.transaction_proposals(id) on delete set null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint ai_jobs_message_length
    check (length(message_text) between 1 and 1000),

  constraint ai_jobs_unique_message
    unique (user_id, line_message_id)
);

create index ai_jobs_claim_idx
  on public.ai_jobs (available_at, created_at)
  where status in ('pending', 'processing');

create trigger ai_jobs_set_updated_at
  before update on public.ai_jobs
  for each row execute function public.set_updated_at();

alter table public.ai_jobs enable row level security;

revoke all on public.ai_jobs from public;
revoke all on public.ai_jobs from anon, authenticated;
grant select, insert, update, delete
  on public.ai_jobs to service_role;

-- Atomically claim one available job.
-- Expired leases may be reclaimed.
create or replace function public.claim_ai_job()
returns setof public.ai_jobs
language plpgsql
set search_path = public
as $$
begin
  return query
  with candidate as (
    select id
    from public.ai_jobs
    where (
      status = 'pending'
      and available_at <= now()
    ) or (
      status = 'processing'
      and locked_until <= now()
    )
    order by available_at, created_at
    for update skip locked
    limit 1
  )
  update public.ai_jobs j
  set
    status = 'processing',
    attempts = j.attempts + 1,
    lease_token = gen_random_uuid(),
    locked_until = now() + interval '2 minutes'
  from candidate
  where j.id = candidate.id
    and j.attempts < j.max_attempts
  returning j.*;
end;
$$;

revoke all on function public.claim_ai_job()
  from public, anon, authenticated;

grant execute on function public.claim_ai_job()
  to service_role;
