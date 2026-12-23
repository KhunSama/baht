
-- Baht: atomic authentication rate limiting.
-- Stores hashed identifiers, never raw IP addresses.

create table if not exists public.auth_rate_limits (
  bucket_key text not null,
  window_start timestamptz not null,
  request_count integer not null default 1,
  primary key (bucket_key, window_start),
  constraint auth_rate_count_positive
    check (request_count > 0)
);

alter table public.auth_rate_limits
  enable row level security;

revoke all on public.auth_rate_limits
  from public, anon, authenticated;

grant select, insert, update, delete
  on public.auth_rate_limits to service_role;

create or replace function public.check_auth_rate_limit(
  p_bucket_key text,
  p_limit integer default 10,
  p_window_seconds integer default 300
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_window timestamptz;
  v_count integer;
begin
  if length(p_bucket_key) <> 64
     or p_bucket_key !~ '^[0-9a-f]{64}$'
     or p_limit not between 1 and 1000
     or p_window_seconds not between 60 and 3600
  then
    raise exception 'Invalid rate limit parameters';
  end if;

  v_window := to_timestamp(
    floor(extract(epoch from now()) / p_window_seconds)
    * p_window_seconds
  );

  insert into public.auth_rate_limits (
    bucket_key,
    window_start,
    request_count
  )
  values (
    p_bucket_key,
    v_window,
    1
  )
  on conflict (bucket_key, window_start)
  do update
    set request_count =
      public.auth_rate_limits.request_count + 1
    where public.auth_rate_limits.request_count < p_limit
  returning request_count into v_count;

  return v_count is not null;
end;
$$;

revoke all on function
  public.check_auth_rate_limit(text, integer, integer)
from public, anon, authenticated;

grant execute on function
  public.check_auth_rate_limit(text, integer, integer)
to service_role;

-- Remove expired counters.
create or replace function public.purge_auth_rate_limits()
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.auth_rate_limits
  where window_start < now() - interval '2 hours';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function
  public.purge_auth_rate_limits()
from public, anon, authenticated;

grant execute on function
  public.purge_auth_rate_limits()
to service_role;
