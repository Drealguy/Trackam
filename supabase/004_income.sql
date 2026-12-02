-- Money in update. Review this, then run it in Supabase's SQL Editor after 002_bank_emails.sql.
-- It keeps your existing expenses. It is safe to run more than once.

begin;

-- Marks each entry as money out or money in. Existing entries and OPay transfers
-- are money out.
alter table public.expenses
  add column if not exists kind text not null default 'expense'
  check (kind in ('expense', 'income'));

-- Adds up one user's money in or money out, from p_start up to, but not including, p_end.
create or replace function public.get_totals(
  p_user_id bigint,
  p_kind text,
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
    and e.kind = p_kind
    and e.created_at >= p_start
    and e.created_at < p_end
  group by e.currency, e.category
  order by e.currency, sum(e.amount_minor) desc, e.category;
$$;

revoke all on function public.get_totals(bigint, text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.get_totals(bigint, text, timestamptz, timestamptz)
  to service_role;

commit;

-- Tells the Supabase API about the changes.
notify pgrst, 'reload schema';
