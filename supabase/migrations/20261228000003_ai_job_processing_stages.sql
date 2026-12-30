
-- ============================================================
-- Baht Phase 6: Durable AI Processing Stages
-- Migration: 20261228000003
-- ============================================================
--
-- Objectives:
-- 1. Persist completed extraction results.
-- 2. Persist completed categorization results.
-- 3. Preserve Gemini request IDs and token usage.
-- 4. Recover completed stages without repeating Gemini calls.
-- 5. Enforce active worker lease ownership.
-- 6. Restrict stage RPCs to service_role.
--
-- Requires:
-- 20261228000002_gemini_usage_ledger.sql
-- ============================================================


-- ============================================================
-- 1. Add extraction and categorization persistence columns
-- ============================================================

alter table public.ai_jobs
  add column extraction_result jsonb,
  add column extraction_request_id uuid
    references public.ai_gemini_usage_events(request_id),
  add column extraction_input_tokens bigint,
  add column extraction_output_tokens bigint,
  add column extraction_accounted boolean not null default false,

  add column categorization_result jsonb,
  add column categorization_request_id uuid
    references public.ai_gemini_usage_events(request_id),
  add column categorization_input_tokens bigint,
  add column categorization_output_tokens bigint,
  add column categorization_accounted boolean not null default false;


-- ============================================================
-- 2. Validate extraction stage consistency
-- ============================================================

alter table public.ai_jobs
  add constraint ai_jobs_extraction_stage_valid
  check (
    (
      extraction_request_id is null
      and extraction_result is null
      and extraction_input_tokens is null
      and extraction_output_tokens is null
      and extraction_accounted = false
    )
    or
    (
      extraction_request_id is not null
      and extraction_result is not null
      and extraction_input_tokens is not null
      and extraction_output_tokens is not null
      and extraction_input_tokens >= 0
      and extraction_output_tokens >= 0
    )
  );


-- ============================================================
-- 3. Validate categorization stage consistency
-- ============================================================

alter table public.ai_jobs
  add constraint ai_jobs_categorization_stage_valid
  check (
    (
      categorization_request_id is null
      and categorization_result is null
      and categorization_input_tokens is null
      and categorization_output_tokens is null
      and categorization_accounted = false
    )
    or
    (
      categorization_request_id is not null
      and categorization_result is not null
      and categorization_input_tokens is not null
      and categorization_output_tokens is not null
      and categorization_input_tokens >= 0
      and categorization_output_tokens >= 0
    )
  );


-- ============================================================
-- 4. Persist an AI processing stage
-- ============================================================
--
-- A stage can only be saved by the worker holding
-- the currently active lease.
--
-- Existing stage results cannot be overwritten.
-- ============================================================

create or replace function public.save_ai_job_stage(
  p_job_id uuid,
  p_lease_token uuid,
  p_stage text,
  p_result jsonb,
  p_request_id uuid,
  p_input_tokens bigint,
  p_output_tokens bigint
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_updated integer;
  v_request_user_id uuid;
  v_request_usage_date date;
begin
  if p_job_id is null
     or p_lease_token is null
     or p_request_id is null
     or p_stage not in ('extraction', 'categorization')
     or p_result is null
     or jsonb_typeof(p_result) <> 'object'
     or p_input_tokens is null
     or p_output_tokens is null
     or p_input_tokens < 0
     or p_output_tokens < 0
     or p_input_tokens > 10000000
     or p_output_tokens > 10000000
  then
    raise exception 'Invalid AI stage data';
  end if;

  -- Ensure the request reservation belongs to this job's user.
  select user_id, usage_date
    into v_request_user_id, v_request_usage_date
  from public.ai_gemini_usage_events
  where request_id = p_request_id
    and status = 'reserved';

  if not found then
    raise exception 'Invalid Gemini request reservation';
  end if;

  if p_stage = 'extraction' then
    update public.ai_jobs
    set
      extraction_result = p_result,
      extraction_request_id = p_request_id,
      extraction_input_tokens = p_input_tokens,
      extraction_output_tokens = p_output_tokens,
      extraction_accounted = false
    where id = p_job_id
      and user_id = v_request_user_id
      and status = 'processing'
      and lease_token = p_lease_token
      and locked_until > now()
      and extraction_request_id is null;
  else
    update public.ai_jobs
    set
      categorization_result = p_result,
      categorization_request_id = p_request_id,
      categorization_input_tokens = p_input_tokens,
      categorization_output_tokens = p_output_tokens,
      categorization_accounted = false
    where id = p_job_id
      and user_id = v_request_user_id
      and status = 'processing'
      and lease_token = p_lease_token
      and locked_until > now()
      and categorization_request_id is null;
  end if;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;


-- ============================================================
-- 5. Mark a persisted AI stage as accounted
-- ============================================================
--
-- Accounting must succeed before the stage can be marked.
-- The request ID must match the saved stage.
-- ============================================================

create or replace function public.mark_ai_job_stage_accounted(
  p_job_id uuid,
  p_lease_token uuid,
  p_stage text,
  p_request_id uuid
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_updated integer;
  v_ledger_status text;
begin
  if p_job_id is null
     or p_lease_token is null
     or p_request_id is null
     or p_stage not in ('extraction', 'categorization')
  then
    raise exception 'Invalid AI stage accounting request';
  end if;

  -- The ledger must already confirm successful accounting.
  select status
    into v_ledger_status
  from public.ai_gemini_usage_events
  where request_id = p_request_id;

  if not found or v_ledger_status <> 'accounted' then
    raise exception 'Gemini request has not been accounted';
  end if;

  if p_stage = 'extraction' then
    update public.ai_jobs
    set extraction_accounted = true
    where id = p_job_id
      and status = 'processing'
      and lease_token = p_lease_token
      and locked_until > now()
      and extraction_request_id = p_request_id
      and extraction_accounted = false;
  else
    update public.ai_jobs
    set categorization_accounted = true
    where id = p_job_id
      and status = 'processing'
      and lease_token = p_lease_token
      and locked_until > now()
      and categorization_request_id = p_request_id
      and categorization_accounted = false;
  end if;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;


-- ============================================================
-- 6. Restrict execution to trusted server-side code
-- ============================================================

revoke all on function public.save_ai_job_stage(
  uuid,
  uuid,
  text,
  jsonb,
  uuid,
  bigint,
  bigint
)
from public, anon, authenticated;

revoke all on function public.mark_ai_job_stage_accounted(
  uuid,
  uuid,
  text,
  uuid
)
from public, anon, authenticated;

grant execute on function public.save_ai_job_stage(
  uuid,
  uuid,
  text,
  jsonb,
  uuid,
  bigint,
  bigint
)
to service_role;

grant execute on function public.mark_ai_job_stage_accounted(
  uuid,
  uuid,
  text,
  uuid
)
to service_role;


-- ============================================================
-- End migration
-- ============================================================
