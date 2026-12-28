
-- ============================================================
-- Baht Phase 6: AI job quota deferral
-- ============================================================
-- Defers a claimed job until midnight Asia/Bangkok.
-- Does not consume a normal retry attempt.
-- Requires the current valid lease token.
-- ============================================================

create or replace function public.defer_ai_job(
  p_job_id uuid,
  p_lease_token uuid
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_updated integer;
  v_next_reset timestamptz;
begin
  -- Calculate the next Bangkok midnight.
  v_next_reset :=
    (
      (
        (now() at time zone 'Asia/Bangkok')::date + 1
      )::timestamp
      at time zone 'Asia/Bangkok'
    );

  update public.ai_jobs
  set
    status = 'pending',

    -- Undo the attempt increment performed by claim_ai_job().
    attempts = greatest(attempts - 1, 0),

    available_at = v_next_reset,
    locked_until = null,
    lease_token = null,
    error_code = null

  where id = p_job_id
    and status = 'processing'
    and lease_token = p_lease_token
    and locked_until > now();

  get diagnostics v_updated = row_count;

  return v_updated = 1;
end;
$$;

-- Restrict execution to trusted server-side code.

revoke all on function
  public.defer_ai_job(uuid, uuid)
from public, anon, authenticated;

grant execute on function
  public.defer_ai_job(uuid, uuid)
to service_role;
