-- Opening balance update. Review this, then run it in Supabase's SQL Editor after 004_income.sql.
-- It doesn't change your existing entries. It is safe to run more than once.

begin;

-- One opening balance per person, month and currency. These never count as income.
create table if not exists public.opening_balances (
  telegram_user_id bigint not null,
  -- The first day of the month.
  month date not null check (extract(day from month) = 1),
  currency text not null check (currency in ('NGN', 'USD')),
  -- Whole kobo or cents, to avoid decimal rounding errors.
  amount_minor bigint not null check (amount_minor >= 0),
  primary key (telegram_user_id, month, currency)
);

-- No public access. Only the bot's server, using the secret key, can use this table.
alter table public.opening_balances enable row level security;
revoke all on table public.opening_balances from public, anon, authenticated;
grant select, insert, update on table public.opening_balances to service_role;

commit;

-- Tells the Supabase API about the new table.
notify pgrst, 'reload schema';
