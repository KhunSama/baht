
-- Baht Phase 3: LINE confirmation delivery outbox.
-- No messages are sent by this migration.

create table public.line_deliveries (
  id uuid primary key default gen_random_uuid(),

  proposal_id uuid not null unique
    references public.transaction_proposals(id)
    on delete cascade,

  user_id uuid not null
    references public.users(id)
    on delete cascade,

  -- Stable retry key used for LINE Push API retries.
  retry_key uuid not null default gen_random_uuid(),

  status text not null default 'pending'
    check (status in (
      'pending',
      'sending',
      'sent',
      'failed'
    )),

  attempts integer not null default 0
    check (attempts >= 0),

  max_attempts integer not null default 3
    check (max_attempts between 1 and 3),

  available_at timestamptz not null default now(),

  locked_until timestamptz,
  lease_token uuid,

  error_code text,

  sent_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint line_deliveries_retry_key_unique
    unique (retry_key)
);

create index line_deliveries_pending_idx
  on public.line_deliveries (
    available_at,
    created_at
  )
  where status in ('pending', 'sending');

create trigger line_deliveries_set_updated_at
  before update on public.line_deliveries
  for each row
  execute function public.set_updated_at();

-- No browser access.
alter table public.line_deliveries
  enable row level security;

revoke all on public.line_deliveries
  from public, anon, authenticated;

grant select, insert, update, delete
  on public.line_deliveries
  to service_role;
