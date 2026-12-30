
-- Baht Phase 6: Idempotent Gemini usage accounting.

create table public.ai_gemini_usage_events (
  request_id uuid primary key default gen_random_uuid(),

  user_id uuid not null
    references public.users(id) on delete cascade,

  usage_date date not null,

  status text not null default 'reserved'
    check (status in ('reserved', 'accounted')),

  input_tokens bigint,
  output_tokens bigint,

  reserved_at timestamptz not null default now(),
  accounted_at timestamptz,

  constraint ai_gemini_usage_tokens_valid check (
    (
      status = 'reserved'
      and input_tokens is null
      and output_tokens is null
      and accounted_at is null
    )
    or
    (
      status = 'accounted'
      and input_tokens is not null
      and output_tokens is not null
      and input_tokens >= 0
      and output_tokens >= 0
      and accounted_at is not null
    )
  )
);

create index ai_gemini_usage_user_date_idx
  on public.ai_gemini_usage_events(user_id, usage_date);

alter table public.ai_gemini_usage_events
  enable row level security;

revoke all on public.ai_gemini_usage_events
  from public, anon, authenticated;

grant select, insert, update, delete
  on public.ai_gemini_usage_events to service_role;


-- Return a unique request ID with every successful reservation.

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
  v_request_id uuid;
begin
  if p_user_id is null
     or p_user_limit not between 1 and 10000
     or p_global_limit not between 1 and 100000
  then
    raise exception 'Invalid Gemini quota parameters';
  end if;

  perform 1
  from public.users
  where id = p_user_id
    and is_active = true
  for update;

  if not found then
    raise exception 'Unauthorized Gemini user';
  end if;

  v_day := (now() at time zone 'Asia/Bangkok')::date;

  insert into public.ai_usage_daily(user_id, usage_date)
  values (p_user_id, v_day)
  on conflict (user_id, usage_date) do nothing;

  insert into public.ai_usage_global_daily(usage_date)
  values (v_day)
  on conflict (usage_date) do nothing;

  select gemini_requests into v_user_count
  from public.ai_usage_daily
  where user_id = p_user_id and usage_date = v_day
  for update;

  select gemini_requests into v_global_count
  from public.ai_usage_global_daily
  where usage_date = v_day
  for update;

  if v_user_count >= p_user_limit
     or v_global_count >= p_global_limit
  then
    return jsonb_build_object(
      'allowed', false,
      'usage_date', v_day,
      'request_id', null
    );
  end if;

  insert into public.ai_gemini_usage_events(user_id, usage_date)
  values (p_user_id, v_day)
  returning request_id into v_request_id;

  update public.ai_usage_daily
  set gemini_requests = gemini_requests + 1
  where user_id = p_user_id and usage_date = v_day;

  update public.ai_usage_global_daily
  set gemini_requests = gemini_requests + 1
  where usage_date = v_day;

  return jsonb_build_object(
    'allowed', true,
    'usage_date', v_day,
    'request_id', v_request_id
  );
end;
$$;


-- Idempotent and atomic token accounting.

drop function if exists public.record_gemini_token_usage(
  uuid, bigint, bigint, date
);

create function public.record_gemini_token_usage(
  p_request_id uuid,
  p_input_tokens bigint,
  p_output_tokens bigint
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_user_id uuid;
  v_day date;
  v_status text;
  v_old_input bigint;
  v_old_output bigint;
  v_updated integer;
begin
  if p_request_id is null
     or p_input_tokens is null
     or p_output_tokens is null
     or p_input_tokens < 0
     or p_output_tokens < 0
     or p_input_tokens > 10000000
     or p_output_tokens > 10000000
  then
    raise exception 'Invalid Gemini token usage';
  end if;

  select user_id, usage_date, status, input_tokens, output_tokens
  into v_user_id, v_day, v_status, v_old_input, v_old_output
  from public.ai_gemini_usage_events
  where request_id = p_request_id
  for update;

  if not found then
    return false;
  end if;

  if v_status = 'accounted' then
    if v_old_input = p_input_tokens
       and v_old_output = p_output_tokens
    then
      return true;
    end if;

    raise exception 'Conflicting Gemini accounting retry';
  end if;

  perform 1
  from public.ai_usage_daily
  where user_id = v_user_id and usage_date = v_day
  for update;

  if not found then
    raise exception 'Gemini user usage record missing';
  end if;

  perform 1
  from public.ai_usage_global_daily
  where usage_date = v_day
  for update;

  if not found then
    raise exception 'Gemini global usage record missing';
  end if;

  update public.ai_usage_daily
  set
    input_tokens = input_tokens + p_input_tokens,
    output_tokens = output_tokens + p_output_tokens
  where user_id = v_user_id and usage_date = v_day;

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'Gemini user accounting failed';
  end if;

  update public.ai_usage_global_daily
  set
    input_tokens = input_tokens + p_input_tokens,
    output_tokens = output_tokens + p_output_tokens
  where usage_date = v_day;

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'Gemini global accounting failed';
  end if;

  update public.ai_gemini_usage_events
  set
    status = 'accounted',
    input_tokens = p_input_tokens,
    output_tokens = p_output_tokens,
    accounted_at = now()
  where request_id = p_request_id
    and status = 'reserved';

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'Gemini ledger update failed';
  end if;

  return true;
end;
$$;


revoke all on function public.reserve_gemini_request(uuid, integer, integer)
  from public, anon, authenticated;

revoke all on function public.record_gemini_token_usage(uuid, bigint, bigint)
  from public, anon, authenticated;

grant execute on function public.reserve_gemini_request(uuid, integer, integer)
  to service_role;

grant execute on function public.record_gemini_token_usage(uuid, bigint, bigint)
  to service_role;
