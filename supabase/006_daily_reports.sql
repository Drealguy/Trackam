-- Daily message update. Review this, then run it in Supabase's SQL Editor after
-- 005_opening_balance.sql. It doesn't change your entries. It is safe to run more than once.

begin;

-- Remembers which daily messages were sent, so each one is only sent once.
create table if not exists public.daily_reports (
  telegram_user_id bigint not null,
  day date not null,
  kind text not null check (kind in ('morning', 'night')),
  sent_at timestamptz not null default now(),
  primary key (telegram_user_id, day, kind)
);

-- No public access. Only the bot's server, using the secret key, can use this table.
alter table public.daily_reports enable row level security;
revoke all on table public.daily_reports from public, anon, authenticated;
grant select, insert, delete on table public.daily_reports to service_role;

commit;

-- Tells the Supabase API about the new table.
notify pgrst, 'reload schema';
