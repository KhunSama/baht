-- Baht: initial schema (context.md section 9)
--
-- Conventions
--   * UUID primary keys.
--   * Money is NUMERIC(14,2): exact decimal, never floating point.
--   * Amounts are always positive; direction is carried by `type`.
--   * Timestamps are TIMESTAMPTZ (stored in UTC). `transaction_date` is a
--     plain DATE because it is the user's local financial date.
--   * Enumerations are TEXT + CHECK constraints (easy to extend in a migration).

-- ---------------------------------------------------------------------------
-- Shared helper: keep updated_at fresh
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- users: one internal account per approved LINE user
-- ---------------------------------------------------------------------------
create table public.users (
  id               uuid primary key default gen_random_uuid(),
  line_user_id     text not null unique,
  display_name     text,
  picture_url      text,
  preferred_locale text not null default 'th',
  timezone         text not null default 'Asia/Bangkok',
  currency         char(3) not null default 'THB',
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint users_line_user_id_not_blank check (length(btrim(line_user_id)) > 0),
  constraint users_currency_format check (currency ~ '^[A-Z]{3}$')
);

create trigger users_set_updated_at
  before update on public.users
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- categories: global defaults (user_id IS NULL) or user-owned
-- ---------------------------------------------------------------------------
create table public.categories (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references public.users (id) on delete cascade,
  name       text not null,
  name_th    text,
  type       text not null,
  icon       text,
  color      text,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  constraint categories_type_valid check (type in ('income', 'expense')),
  constraint categories_name_length check (length(btrim(name)) between 1 and 60),
  -- Default categories are global, never owned by a single user.
  constraint categories_default_is_global check (not is_default or user_id is null)
);

-- One name per owner and type (case-insensitive). Global categories have a
-- NULL owner, and NULLs are never equal in a plain UNIQUE index, so we map
-- NULL to a fixed all-zero UUID inside the index expression.
create unique index categories_owner_type_name_key
  on public.categories (
    coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid),
    type,
    lower(name)
  );

-- ---------------------------------------------------------------------------
-- transaction_proposals: AI-extracted data that is NOT yet confirmed
-- ---------------------------------------------------------------------------
create table public.transaction_proposals (
  id                       uuid primary key default gen_random_uuid(),
  user_id                  uuid not null references public.users (id) on delete cascade,
  type                     text,
  amount                   numeric(14, 2),
  currency                 char(3) not null default 'THB',
  description              text,
  category_id              uuid references public.categories (id) on delete set null,
  merchant                 text,
  transaction_date         date,
  source                   text not null,
  status                   text not null default 'processing',
  clarification_reason     text,
  line_message_id          text,
  -- Filled in when the proposal is confirmed (lets repeated confirmations
  -- return the same transaction instead of creating a duplicate).
  confirmed_transaction_id uuid,
  expires_at               timestamptz not null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint proposals_type_valid check (type is null or type in ('income', 'expense')),
  constraint proposals_amount_positive check (amount is null or amount > 0),
  constraint proposals_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint proposals_source_valid check (source in ('chat', 'receipt')),
  constraint proposals_status_valid check (
    status in (
      'processing', 'needs_clarification', 'pending_confirmation',
      'confirmed', 'cancelled', 'expired', 'failed'
    )
  ),
  constraint proposals_description_length check (
    description is null or length(description) <= 200
  ),
  -- A proposal can only be shown to the user (or confirmed) when it is complete.
  constraint proposals_complete_when_pending check (
    status not in ('pending_confirmation', 'confirmed')
    or (
      type is not null
      and amount is not null
      and description is not null
      and transaction_date is not null
    )
  )
);

create trigger proposals_set_updated_at
  before update on public.transaction_proposals
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- receipts: metadata for privately stored receipt images
-- ---------------------------------------------------------------------------
create table public.receipts (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.users (id) on delete cascade,
  transaction_id    uuid,  -- FK added below (circular reference with transactions)
  proposal_id       uuid references public.transaction_proposals (id) on delete set null,
  storage_path      text not null unique,
  mime_type         text not null,
  file_size_bytes   bigint not null,
  extraction_status text not null default 'pending',
  created_at        timestamptz not null default now(),
  constraint receipts_mime_valid check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  constraint receipts_size_valid check (file_size_bytes > 0 and file_size_bytes <= 20971520),
  constraint receipts_status_valid check (
    extraction_status in ('pending', 'processing', 'succeeded', 'needs_review', 'failed')
  ),
  -- Defense against path traversal; real paths are generated by the server.
  constraint receipts_path_safe check (
    storage_path !~ '\.\.' and left(storage_path, 1) <> '/'
  )
);

-- ---------------------------------------------------------------------------
-- transactions: confirmed financial records (the only source for dashboards)
-- ---------------------------------------------------------------------------
create table public.transactions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.users (id) on delete cascade,
  category_id      uuid references public.categories (id) on delete set null,
  type             text not null,
  amount           numeric(14, 2) not null,
  currency         char(3) not null default 'THB',
  description      text not null,
  merchant         text,
  transaction_date date not null,
  source           text not null,
  receipt_id       uuid references public.receipts (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint transactions_type_valid check (type in ('income', 'expense')),
  constraint transactions_amount_positive check (amount > 0),
  constraint transactions_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint transactions_source_valid check (source in ('chat', 'receipt', 'manual')),
  constraint transactions_description_length check (length(btrim(description)) between 1 and 200),
  constraint transactions_merchant_length check (merchant is null or length(merchant) <= 120)
);

create trigger transactions_set_updated_at
  before update on public.transactions
  for each row execute function public.set_updated_at();

-- Close the circular references.
alter table public.receipts
  add constraint receipts_transaction_id_fkey
  foreign key (transaction_id) references public.transactions (id) on delete set null;

alter table public.transaction_proposals
  add constraint proposals_confirmed_transaction_id_fkey
  foreign key (confirmed_transaction_id) references public.transactions (id) on delete set null;

-- A transaction can come from at most one proposal.
create unique index proposals_confirmed_transaction_key
  on public.transaction_proposals (confirmed_transaction_id)
  where confirmed_transaction_id is not null;

-- ---------------------------------------------------------------------------
-- ai_insights: generated summaries tied to a period and numeric facts
-- ---------------------------------------------------------------------------
create table public.ai_insights (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.users (id) on delete cascade,
  period_start date not null,
  period_end   date not null,
  content      text not null,
  facts_json   jsonb not null default '{}'::jsonb,
  model        text,
  created_at   timestamptz not null default now(),
  constraint ai_insights_period_valid check (period_end >= period_start),
  constraint ai_insights_content_length check (length(btrim(content)) between 1 and 2000)
);

-- ---------------------------------------------------------------------------
-- webhook_events: idempotency + operational tracking (no raw payloads!)
-- ---------------------------------------------------------------------------
create table public.webhook_events (
  id                    uuid primary key default gen_random_uuid(),
  line_webhook_event_id text unique,
  line_message_id       text,
  event_type            text not null,
  line_user_id          text,
  status                text not null default 'received',
  received_at           timestamptz not null default now(),
  processed_at          timestamptz,
  error_code            text,
  constraint webhook_events_status_valid check (
    status in ('received', 'processing', 'processed', 'failed')
  )
);

-- ---------------------------------------------------------------------------
-- Indexes for common queries
-- ---------------------------------------------------------------------------
create index transactions_user_date_idx
  on public.transactions (user_id, transaction_date desc);
create index transactions_user_type_date_idx
  on public.transactions (user_id, type, transaction_date desc);
create index transactions_user_category_date_idx
  on public.transactions (user_id, category_id, transaction_date desc);

create index proposals_user_status_idx
  on public.transaction_proposals (user_id, status);
create index proposals_expiry_idx
  on public.transaction_proposals (expires_at)
  where status in ('processing', 'needs_clarification', 'pending_confirmation');
-- The same LINE message can never create two proposals for one user.
create unique index proposals_user_message_key
  on public.transaction_proposals (user_id, line_message_id)
  where line_message_id is not null;

create index receipts_user_idx on public.receipts (user_id);
create index receipts_proposal_idx on public.receipts (proposal_id);

create index ai_insights_user_period_idx
  on public.ai_insights (user_id, period_start desc);

create index webhook_events_received_at_idx
  on public.webhook_events (received_at);
create index webhook_events_message_idx
  on public.webhook_events (line_message_id)
  where line_message_id is not null;
