
-- ============================================================
-- Baht Phase 6: AI Usage Quotas
-- ============================================================
-- Daily quotas reset at midnight Asia/Bangkok.
--
-- Initial limits:
--   50 accepted messages per user per day
--   100 Gemini requests per user per day
--   500 Gemini requests globally per day
--
-- All quota reservations are atomic.
-- Only trusted server-side service_role can execute functions.
-- ============================================================


-- ============================================================
-- 1. Per-user daily usage
-- ============================================================

create table public.ai_usage_daily (
  user_id uuid not null
    references public.users(id) on delete cascade,

  usage_date date not null,

  messages_accepted integer not null default 0
    check (messages_accepted >= 0),

  gemini_requests integer not null default 0
    check (gemini_requests >= 0),

  input_tokens bigint not null default 0
    check (input_tokens >= 0),

  output_tokens bigint not null default 0
    check (output_tokens >= 0),

  primary key (user_id, usage_date)
);


-- ============================================================
-- 2. Global daily usage
-- ============================================================

create table public.ai_usage_global_daily (
  usage_date date primary key,

  gemini_requests integer not null default 0
    check (gemini_requests >= 0),

  input_tokens bigint not null default 0
    check (input_tokens >= 0),

  output_tokens bigint not null default 0
    check (output_tokens >= 0)
);


-- ============================================================
-- 3. Restrict direct database access
-- ============================================================

alter table public.ai_usage_daily
  enable row level security;

alter table public.ai_usage_global_daily
  enable row level security;

revoke all on public.ai_usage_daily
  from public, anon, authenticated;

revoke all on public.ai_usage_global_daily
  from public, anon, authenticated;

grant select, insert, update, delete
  on public.ai_usage_daily to service_role;

grant select, insert, update, delete
  on public.ai_usage_global_daily to service_role;


-- ============================================================
-- 4. Atomically enqueue a message and reserve its quota
-- ============================================================
-- Results:
--   queued
--   duplicate
--   quota_exceeded
--
-- Duplicate messages never consume quota twice.

create or replace function public.enqueue_ai_job_with_quota(
  p_user_id uuid,
  p_line_user_id text,
  p_line_message_id text,
  p_message_text text,
  p_message_limit integer default 50
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_day date;
  v_reset_at timestamptz;
  v_count integer;
  v_job_id uuid;
begin
  -- Validate input.
  if p_message_limit not between 1 and 1000
     or p_user_id is null
     or p_line_user_id is null
     or length(p_line_user_id) = 0
     or p_line_message_id is null
     or length(p_line_message_id) = 0
     or p_message_text is null
     or length(trim(p_message_text)) not between 1 and 1000
  then
    raise exception 'Invalid AI job input';
  end if;

  -- Verify account ownership and active status.
  if not exists (
    select 1
    from public.users
    where id = p_user_id
      and line_user_id = p_line_user_id
      and is_active = true
  ) then
    raise exception 'Unauthorized AI job user';
  end if;

  -- Bangkok calendar day.
  v_day := (
    now() at time zone 'Asia/Bangkok'
  )::date;

  v_reset_at :=
    ((v_day + 1)::timestamp at time zone 'Asia/Bangkok');

  -- Check for an existing LINE message.
  if exists (
    select 1
    from public.ai_jobs
    where user_id = p_user_id
      and line_message_id = p_line_message_id
  ) then
    return jsonb_build_object(
      'status', 'duplicate'
    );
  end if;

  -- Create the user's daily usage record.
  insert into public.ai_usage_daily (
    user_id,
    usage_date
  )
  values (
    p_user_id,
    v_day
  )
  on conflict (user_id, usage_date) do nothing;

  -- Serialize reservations for this user.
  select messages_accepted
    into v_count
  from public.ai_usage_daily
  where user_id = p_user_id
    and usage_date = v_day
  for update;

  -- Recheck after acquiring the lock.
  if exists (
    select 1
    from public.ai_jobs
    where user_id = p_user_id
      and line_message_id = p_line_message_id
  ) then
    return jsonb_build_object(
      'status', 'duplicate'
    );
  end if;

  -- Reject if the user's quota is exhausted.
  if v_count >= p_message_limit then
    return jsonb_build_object(
      'status', 'quota_exceeded',
      'retry_at', v_reset_at
    );
  end if;

  -- Insert the AI job.
  insert into public.ai_jobs (
    user_id,
    line_user_id,
    line_message_id,
    message_text,
    status
  )
  values (
    p_user_id,
    p_line_user_id,
    p_line_message_id,
    trim(p_message_text),
    'pending'
  )
  returning id into v_job_id;

  -- Reserve one accepted message.
  update public.ai_usage_daily
  set messages_accepted = messages_accepted + 1
  where user_id = p_user_id
    and usage_date = v_day;

  return jsonb_build_object(
    'status', 'queued',
    'job_id', v_job_id
  );
end;
$$;


-- ============================================================
-- 5. Reserve a Gemini API request
-- ============================================================
-- Called immediately before each Gemini model request.
--
-- Both user and global counters are updated atomically.
-- Failed Gemini calls still consume a reservation.

create or replace function public.reserve_gemini_request(
  p_user_id uuid,
  p_user_limit integer default 100,
  p_global_limit integer default 500
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_day date;
  v_user_count integer;
  v_global_count integer;
begin
  if p_user_id is null
     or p_user_limit not between 1 and 10000
     or p_global_limit not between 1 and 100000
  then
    raise exception 'Invalid Gemini quota parameters';
  end if;

  v_day := (
    now() at time zone 'Asia/Bangkok'
  )::date;

  -- Ensure both records exist.
  insert into public.ai_usage_daily (
    user_id,
    usage_date
  )
  values (
    p_user_id,
    v_day
  )
  on conflict (user_id, usage_date) do nothing;

  insert into public.ai_usage_global_daily (
    usage_date
  )
  values (
    v_day
  )
  on conflict (usage_date) do nothing;

  -- Always acquire locks in the same order.
  select gemini_requests
    into v_user_count
  from public.ai_usage_daily
  where user_id = p_user_id
    and usage_date = v_day
  for update;

  select gemini_requests
    into v_global_count
  from public.ai_usage_global_daily
  where usage_date = v_day
  for update;

  -- Enforce both quotas.
  if v_user_count >= p_user_limit
     or v_global_count >= p_global_limit
  then
    return false;
  end if;

  -- Reserve one request in both counters.
  update public.ai_usage_daily
  set gemini_requests = gemini_requests + 1
  where user_id = p_user_id
    and usage_date = v_day;

  update public.ai_usage_global_daily
  set gemini_requests = gemini_requests + 1
  where usage_date = v_day;

  return true;
end;
$$;


-- ============================================================
-- 6. Record Gemini token usage
-- ============================================================
-- Token usage is recorded after a successful response.
-- Usage is attributed to the Bangkok day when recorded.

create or replace function public.record_gemini_token_usage(
  p_user_id uuid,
  p_input_tokens bigint,
  p_output_tokens bigint
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_day date;
begin
  if p_user_id is null
     or p_input_tokens < 0
     or p_output_tokens < 0
     or p_input_tokens > 10000000
     or p_output_tokens > 10000000
  then
    raise exception 'Invalid token usage';
  end if;

  v_day := (
    now() at time zone 'Asia/Bangkok'
  )::date;

  update public.ai_usage_daily
  set
    input_tokens = input_tokens + p_input_tokens,
    output_tokens = output_tokens + p_output_tokens
  where user_id = p_user_id
    and usage_date = v_day;

  if not found then
    return false;
  end if;

  update public.ai_usage_global_daily
  set
    input_tokens = input_tokens + p_input_tokens,
    output_tokens = output_tokens + p_output_tokens
  where usage_date = v_day;

  return found;
end;
$$;


-- ============================================================
-- 7. Restrict RPC execution to service_role
-- ============================================================

revoke all on function
  public.enqueue_ai_job_with_quota(
    uuid, text, text, text, integer
  )
from public, anon, authenticated;

revoke all on function
  public.reserve_gemini_request(
    uuid, integer, integer
  )
from public, anon, authenticated;

revoke all on function
  public.record_gemini_token_usage(
    uuid, bigint, bigint
  )
from public, anon, authenticated;

grant execute on function
  public.enqueue_ai_job_with_quota(
    uuid, text, text, text, integer
  )
to service_role;

grant execute on function
  public.reserve_gemini_request(
    uuid, integer, integer
  )
to service_role;

grant execute on function
  public.record_gemini_token_usage(
    uuid, bigint, bigint
  )
to service_role;
