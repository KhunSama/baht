-- Atomically finish a leased AI job and enqueue its proposal notification.
create or replace function public.finalize_ai_proposal(
  p_job_id uuid, p_lease_token uuid, p_proposal_id uuid
)
returns boolean language plpgsql set search_path = public as $$
declare
  v_job public.ai_jobs%rowtype;
  v_proposal public.transaction_proposals%rowtype;
begin
  select * into v_job from public.ai_jobs
   where id = p_job_id and status = 'processing'
     and lease_token = p_lease_token and locked_until > now()
   for update;
  if not found then return false; end if;

  select * into v_proposal from public.transaction_proposals
   where id = p_proposal_id and user_id = v_job.user_id
     and line_message_id = v_job.line_message_id
     and status = 'pending_confirmation' and expires_at > now();
  if not found then raise exception 'Proposal is not eligible for delivery'; end if;

  insert into public.line_deliveries(proposal_id, user_id)
  values (v_proposal.id, v_job.user_id)
  on conflict (proposal_id) do nothing;

  update public.ai_jobs set status = 'completed', proposal_id = v_proposal.id,
    locked_until = null, lease_token = null, error_code = null,
    message_text = '[processed]'
   where id = v_job.id;
  return true;
end;
$$;
revoke all on function public.finalize_ai_proposal(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.finalize_ai_proposal(uuid,uuid,uuid) to service_role;

-- Clear financial text once extraction finishes without a proposal.
create or replace function public.complete_ai_job(
  p_job_id uuid, p_lease_token uuid, p_proposal_id uuid default null
)
returns boolean language plpgsql set search_path = public as $$
declare v_updated integer;
begin
  update public.ai_jobs set status = 'completed', proposal_id = p_proposal_id,
    message_text = '[processed]', locked_until = null,
    lease_token = null, error_code = null
  where id = p_job_id and status = 'processing'
    and lease_token = p_lease_token and locked_until > now();
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;
revoke all on function public.complete_ai_job(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.complete_ai_job(uuid,uuid,uuid) to service_role;
