-- Baht: ownership triggers, atomic confirmation, Row Level Security,
-- and the private receipts bucket (context.md sections 9.4, 9.9, 14).

-- ---------------------------------------------------------------------------
-- Ownership guard: a category must be global or belong to the same user, and
-- its type must match the transaction/proposal type.
-- ---------------------------------------------------------------------------
create or replace function public.enforce_category_ownership()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_cat_owner uuid;
  v_cat_type  text;
begin
  if new.category_id is null then
    return new;
  end if;

  select c.user_id, c.type
    into v_cat_owner, v_cat_type
    from public.categories c
   where c.id = new.category_id;

  if not found then
    raise exception 'Category does not exist' using errcode = '23503';
  end if;

  if v_cat_owner is not null and v_cat_owner <> new.user_id then
    raise exception 'Category belongs to another user' using errcode = '23514';
  end if;

  if new.type is not null and new.type <> v_cat_type then
    raise exception 'Category type does not match record type' using errcode = '23514';
  end if;

  return new;
end;
$$;

create trigger transactions_category_ownership
  before insert or update of category_id, type, user_id on public.transactions
  for each row execute function public.enforce_category_ownership();

create trigger proposals_category_ownership
  before insert or update of category_id, type, user_id on public.transaction_proposals
  for each row execute function public.enforce_category_ownership();

-- ---------------------------------------------------------------------------
-- Ownership guard: a transaction may only link to the same user's receipt.
-- ---------------------------------------------------------------------------
create or replace function public.enforce_receipt_ownership()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.receipt_id is not null and not exists (
    select 1 from public.receipts r
     where r.id = new.receipt_id and r.user_id = new.user_id
  ) then
    raise exception 'Receipt belongs to another user' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger transactions_receipt_ownership
  before insert or update of receipt_id, user_id on public.transactions
  for each row execute function public.enforce_receipt_ownership();

-- ---------------------------------------------------------------------------
-- Atomic confirmation: proposal -> transaction, exactly once.
--
-- The proposal row is locked (FOR UPDATE), so two simultaneous taps on
-- "Confirm" are serialized: the second one sees status = 'confirmed' and
-- gets the original transaction id back instead of creating a duplicate.
--
-- Returns one row: outcome is one of
--   'confirmed' | 'already_confirmed' | 'expired' | 'not_confirmable' | 'not_found'
-- It never raises for expected business outcomes, so the 'expired' status
-- update is not rolled back.
-- ---------------------------------------------------------------------------
create or replace function public.confirm_transaction_proposal(
  p_user_id     uuid,
  p_proposal_id uuid
)
returns table (outcome text, new_transaction_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_p          public.transaction_proposals%rowtype;
  v_receipt_id uuid;
  v_tx_id      uuid;
begin
  -- Ownership is part of the lookup: another user's proposal is "not found".
  select * into v_p
    from public.transaction_proposals
   where id = p_proposal_id and user_id = p_user_id
     for update;

  if not found then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;

  if v_p.status = 'confirmed' then
    return query select 'already_confirmed'::text, v_p.confirmed_transaction_id;
    return;
  end if;

  if v_p.status <> 'pending_confirmation' then
    return query select 'not_confirmable'::text, null::uuid;
    return;
  end if;

  -- Expiry is enforced here, in the database, not only in the UI.
  if v_p.expires_at <= now() then
    update public.transaction_proposals set status = 'expired' where id = v_p.id;
    return query select 'expired'::text, null::uuid;
    return;
  end if;

  select r.id into v_receipt_id
    from public.receipts r
   where r.proposal_id = v_p.id and r.user_id = p_user_id
   order by r.created_at desc
   limit 1;

  insert into public.transactions (
    user_id, category_id, type, amount, currency, description,
    merchant, transaction_date, source, receipt_id
  ) values (
    v_p.user_id, v_p.category_id, v_p.type, v_p.amount, v_p.currency,
    v_p.description, v_p.merchant, v_p.transaction_date, v_p.source, v_receipt_id
  )
  returning id into v_tx_id;

  if v_receipt_id is not null then
    update public.receipts set transaction_id = v_tx_id where id = v_receipt_id;
  end if;

  update public.transaction_proposals
     set status = 'confirmed', confirmed_transaction_id = v_tx_id
   where id = v_p.id;

  return query select 'confirmed'::text, v_tx_id;
end;
$$;

-- Housekeeping: mark stale open proposals as expired. Returns how many.
create or replace function public.expire_stale_proposals()
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
begin
  update public.transaction_proposals
     set status = 'expired'
   where status in ('needs_clarification', 'pending_confirmation')
     and expires_at <= now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security: defense in depth.
--
-- RLS is ON for every table and we create NO policies, so the browser-facing
-- roles (anon, authenticated) can read and write nothing. Only trusted server
-- code using the service-role key (which bypasses RLS) can touch the data,
-- and that code must still filter by the authenticated user's id.
-- ---------------------------------------------------------------------------
alter table public.users                 enable row level security;
alter table public.categories            enable row level security;
alter table public.transactions          enable row level security;
alter table public.transaction_proposals enable row level security;
alter table public.receipts              enable row level security;
alter table public.ai_insights           enable row level security;
alter table public.webhook_events        enable row level security;

-- Also remove the default table/function privileges Supabase hands to the
-- browser roles. Guarded so the migration still runs on plain PostgreSQL.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
      execute format('revoke all on all sequences in schema public from %I', r);
      execute format('revoke all on all functions in schema public from %I', r);
    end if;
  end loop;
end;
$$;

-- Functions are executable by PUBLIC by default; lock them to the server.
revoke all on function public.confirm_transaction_proposal(uuid, uuid) from public;
revoke all on function public.expire_stale_proposals() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.confirm_transaction_proposal(uuid, uuid) to service_role;
    grant execute on function public.expire_stale_proposals() to service_role;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Private receipts bucket (Supabase Storage). Skipped on plain PostgreSQL.
-- With no storage policies, only the service role can read or write objects,
-- and the app hands out short-lived signed URLs when needed.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'receipts', 'receipts', false, 10485760,
      array['image/jpeg', 'image/png', 'image/webp']
    )
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
end;
$$;
