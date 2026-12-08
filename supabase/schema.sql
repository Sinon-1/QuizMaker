-- Quiz Maker database schema for Supabase.
-- Run this in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.

-- Live quiz rooms. The whole room state is stored as JSON so any serverless
-- instance can pick up the same room. version is used for optimistic locking.
create table if not exists public.quiz_rooms (
  code text primary key,
  data jsonb not null,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists quiz_rooms_created_at_idx on public.quiz_rooms (created_at);

-- Saved quiz library. owner is a SHA-256 hash of the sync key (or 'public'
-- when no key is used) and id is the quiz id from the browser.
create table if not exists public.quiz_library (
  owner text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (owner, id)
);

create index if not exists quiz_library_owner_idx on public.quiz_library (owner);

-- These tables are only accessed by the Express server with the service role
-- key, which bypasses RLS. Enabling RLS with no public policies keeps the
-- anon key from reading or writing them directly.
alter table public.quiz_rooms enable row level security;
alter table public.quiz_library enable row level security;

-- Optional: delete rooms older than 4 hours on a schedule (Supabase Cron /
-- pg_cron). The app also ignores stale rooms, so this is just housekeeping.
-- select cron.schedule('delete-old-quiz-rooms', '0 * * * *', $$
--   delete from public.quiz_rooms where created_at < now() - interval '4 hours';
-- $$);
