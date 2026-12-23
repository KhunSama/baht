
-- Atomically begin editing a transaction proposal.
-- The proposal must belong to the user, remain pending,
-- and have a valid expiration time.

create or replace function public.start_transaction_proposal_edit(
  p_user_id uuid,
  p_proposal_id uuid
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_proposal_id uuid;
begin
  -- Lock the proposal row to prevent concurrent
  -- confirmation, cancellation, or expiration
  -- from changing it during this operation.
  select id
    into v_proposal_id
  from public.transaction_proposals
  where id = p_proposal_id
    and user_id = p_user_id
    and status = 'pending_confirmation'
    and expires_at > now()
  for update;

  if v_proposal_id is null then
    return false;
  end if;

  -- Update only the owner of the proposal.
  update public.users
  set editing_proposal_id = v_proposal_id
  where id = p_user_id
    and is_active = true;

  return found;
end;
$$;

-- Restrict execution to the server-side service role.
revoke all on function
  public.start_transaction_proposal_edit(uuid, uuid)
from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (
      select 1 from pg_roles where rolname = r
    ) then
      execute format(
        'revoke all on function public.start_transaction_proposal_edit(uuid, uuid) from %I',
        r
      );
    end if;
  end loop;

  if exists (
    select 1 from pg_roles
    where rolname = 'service_role'
  ) then
    grant execute on function
      public.start_transaction_proposal_edit(uuid, uuid)
    to service_role;
  end if;
end;
$$;
