-- Which proposal the user's next message corrects.
-- Deliberately not a foreign key: a second relationship between users and
-- transaction_proposals would make Supabase embeds (users!inner) ambiguous.
-- Ownership and status are checked whenever the value is used.
alter table public.users
  add column editing_proposal_id uuid;

-- Carried on the job so a retry still knows it is an edit.
alter table public.ai_jobs
  add column edit_proposal_id uuid
    references public.transaction_proposals(id) on delete set null;

-- Never keep message text on a permanently failed job.
create or replace function public.scrub_failed_ai_job()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'failed' then
    new.message_text = '[processed]';
  end if;
  return new;
end;
$$;

create trigger ai_jobs_scrub_failed
  before insert or update on public.ai_jobs
  for each row execute function public.scrub_failed_ai_job();

update public.ai_jobs set message_text = '[processed]' where status = 'failed';

-- Retention for finished jobs.
create or replace function public.purge_old_ai_jobs(p_older_than_days integer default 30)
returns integer language plpgsql set search_path = public as $$
declare v_count integer;
begin
  if p_older_than_days < 1 then
    raise exception 'p_older_than_days must be at least 1';
  end if;
  delete from public.ai_jobs
   where status in ('completed', 'failed')
     and created_at < now() - make_interval(days => p_older_than_days);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.purge_old_ai_jobs(integer)
  from public, anon, authenticated;
grant execute on function public.purge_old_ai_jobs(integer) to service_role;
