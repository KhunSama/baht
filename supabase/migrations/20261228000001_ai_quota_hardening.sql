-- ============================================================
-- Baht Phase 6: AI Quota & Edit Flow Hardening
-- ============================================================
-- 1. Restore atomic edit_proposal_id handling in
--    enqueue_ai_job_with_quota().
-- 2. Enforce active user status in reserve_gemini_request() and
--    return the reservation's Bangkok usage_date.
-- 3. Allow record_gemini_token_usage() to attribute tokens to
--    the reservation's usage_date across Bangkok midnight.
-- ============================================================

-- ============================================================
-- 1. Atomically enqueue a message, preserve edit state, and
--    reserve daily message quota
-- ============================================================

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
  v_editing_proposal_id uuid;
  v_edit_proposal_id uuid;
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

  -- Verify account ownership and active status, and lock the
  -- user row so concurrent messages cannot claim the same edit.
  select editing_proposal_id
    into v_editing_proposal_id
  from public.users
  where id = p_user_id
    and line_user_id = p_line_user_id
    and is_active = true
  for update;

  if not found then
    raise exception 'Unauthorized AI job user';
  end if;

  -- Bangkok calendar day.
  v_day := (
    now() at time zone 'Asia/Bangkok'
  )::date;

  v_reset_at :=
    ((v_day + 1)::timestamp at time zone 'Asia/Bangkok');

  -- Check for an existing LINE message before reserving quota.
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

  -- Attach the pending edit proposal only if it is still open.
  if v_editing_proposal_id is not null then
    select id
      into v_edit_proposal_id
    from public.transaction_proposals
    where id = v_editing_proposal_id
      and user_id = p_user_id
      and status = 'pending_confirmation'
      and expires_at > now();
  end if;

  -- Insert the AI job.
  insert into public.ai_jobs (
    user_id,
    line_user_id,
    line_message_id,
    message_text,
    status,
    edit_proposal_id
  )
  values (
    p_user_id,
    p_line_user_id,
    p_line_message_id,
    trim(p_message_text),
    'pending',
    v_edit_proposal_id
  )
  returning id into v_job_id;

  -- Consume the pending edit pointer once the job is queued.
  if v_editing_proposal_id is not null then
    update public.users
    set editing_proposal_id = null
    where id = p_user_id;
  end if;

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
-- 2. Reserve a Gemini API request and return usage_date
-- ============================================================

drop function if exists public.reserve_gemini_request(
  uuid, integer, integer
);

create or replace function public.reserve_gemini_request(
  p_user_id uuid,
  p_user_limit integer default 100,
  p_global_limit integer default 500
)
returns jsonb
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

  -- Verify the user still exists and is active.
  if not exists (
    select 1
    from public.users
    where id = p_user_id
      and is_active = true
  ) then
    raise exception 'Unauthorized Gemini user';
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
    return jsonb_build_object(
      'allowed', false,
      'usage_date', v_day
    );
  end if;

  -- Reserve one request in both counters.
  update public.ai_usage_daily
  set gemini_requests = gemini_requests + 1
  where user_id = p_user_id
    and usage_date = v_day;

  update public.ai_usage_global_daily
  set gemini_requests = gemini_requests + 1
  where usage_date = v_day;

  return jsonb_build_object(
    'allowed', true,
    'usage_date', v_day
  );
end;
$$;


-- ============================================================
-- 3. Record Gemini token usage on the reservation's Bangkok day
-- ============================================================

drop function if exists public.record_gemini_token_usage(
  uuid, bigint, bigint
);

create or replace function public.record_gemini_token_usage(
  p_user_id uuid,
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_usage_date date default null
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

  v_day := coalesce(
    p_usage_date,
    (now() at time zone 'Asia/Bangkok')::date
  );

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
-- 4. Restrict RPC execution to service_role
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
    uuid, bigint, bigint, date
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
    uuid, bigint, bigint, date
  )
to service_role;
