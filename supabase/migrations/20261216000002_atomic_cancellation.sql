-- Phase 3: Atomic cancellation of transaction proposals.
-- Never modifies confirmed financial transactions.

create or replace function public.cancel_transaction_proposal(
  p_user_id uuid,
  p_proposal_id uuid
)
returns table (outcome text)
language plpgsql
set search_path = public
as $$
declare
  v_p public.transaction_proposals%rowtype;
begin
  -- Lock the proposal row and verify ownership.
  select *
    into v_p
    from public.transaction_proposals
   where id = p_proposal_id
     and user_id = p_user_id
   for update;

  if not found then
    return query select 'not_found'::text;
    return;
  end if;

  if v_p.status = 'cancelled' then
    return query select 'already_cancelled'::text;
    return;
  end if;

  if v_p.status not in (
    'pending_confirmation',
    'needs_clarification'
  ) then
    return query select 'not_cancelable'::text;
    return;
  end if;

  if v_p.expires_at <= now() then
    update public.transaction_proposals
       set status = 'expired'
     where id = v_p.id;

    return query select 'expired'::text;
    return;
  end if;

  update public.transaction_proposals
     set status = 'cancelled'
   where id = v_p.id;

  return query select 'cancelled'::text;
end;
$$;

-- Restrict execution to trusted server-side code.
revoke all on function
  public.cancel_transaction_proposal(uuid, uuid)
  from public;

revoke all on function
  public.cancel_transaction_proposal(uuid, uuid)
  from anon, authenticated;

grant execute on function
  public.cancel_transaction_proposal(uuid, uuid)
  to service_role;
