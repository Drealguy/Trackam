-- Trackam database setup. Review this, then run it in Supabase's SQL Editor.

create table if not exists public.expenses (
  id bigint generated always as identity primary key,
  telegram_user_id bigint not null,
  telegram_message_id bigint not null,
  -- Whole kobo or cents, to avoid decimal rounding errors.
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency in ('NGN', 'USD')),
  category text not null check (char_length(category) between 1 and 30),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  -- Stops the same Telegram message from being saved twice.
  unique (telegram_user_id, telegram_message_id)
);

create index if not exists expenses_user_created_idx
  on public.expenses (telegram_user_id, created_at desc, id desc);

-- Row-level security with no policies: no public access.
-- Only the bot's server, using the secret key, can reach this table.
alter table public.expenses enable row level security;
revoke all on table public.expenses from public, anon, authenticated;
grant select, insert, delete on table public.expenses to service_role;

-- Adds up one user's expenses from p_start up to, but not including, p_end.
create or replace function public.get_expense_totals(
  p_user_id bigint,
  p_start timestamptz,
  p_end timestamptz
)
returns table (currency text, category text, total_minor bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select e.currency, e.category, sum(e.amount_minor)::bigint
  from public.expenses as e
  where e.telegram_user_id = p_user_id
    and e.created_at >= p_start
    and e.created_at < p_end
  group by e.currency, e.category
  order by e.currency, sum(e.amount_minor) desc, e.category;
$$;

revoke all on function public.get_expense_totals(bigint, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.get_expense_totals(bigint, timestamptz, timestamptz)
  to service_role;

-- Tells the Supabase API about the new table and function.
notify pgrst, 'reload schema';
