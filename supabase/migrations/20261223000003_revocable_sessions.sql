
-- Baht: revocable application sessions.

create table public.user_sessions (
  id_hash text primary key,
  user_id uuid not null
    references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,

  constraint session_hash_valid
    check (id_hash ~ '^[0-9a-f]{64}$'),

  constraint session_expiration_valid
    check (expires_at > created_at)
);

create index user_sessions_user_idx
  on public.user_sessions(user_id);

create index user_sessions_expiry_idx
  on public.user_sessions(expires_at);

alter table public.user_sessions
  enable row level security;

revoke all on public.user_sessions
  from public, anon, authenticated;

grant select, insert, update, delete
  on public.user_sessions to service_role;
