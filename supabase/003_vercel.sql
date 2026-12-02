-- Vercel update. Review this, then run it in Supabase's SQL Editor after 002_bank_emails.sql.
-- It doesn't change your expenses. It is safe to run more than once.

begin;

-- Remembers recent Telegram updates, so a repeated /undo can't delete a second expense.
create table if not exists public.telegram_updates (
  update_id bigint primary key,
  received_at timestamptz not null default now()
);

alter table public.telegram_updates enable row level security;
revoke all on table public.telegram_updates from public, anon, authenticated;
grant select, insert, delete on table public.telegram_updates to service_role;

-- Returns true the first time it sees an update, and false if it's a repeat.
create or replace function public.claim_telegram_update(p_update_id bigint)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Telegram keeps updates for up to 24 hours, so older records aren't needed.
  delete from public.telegram_updates where received_at < now() - interval '3 days';
  insert into public.telegram_updates (update_id)
  values (p_update_id)
  on conflict do nothing;
  return found;
end;
$$;

revoke all on function public.claim_telegram_update(bigint) from public, anon, authenticated;
grant execute on function public.claim_telegram_update(bigint) to service_role;

commit;

-- Tells the Supabase API about the changes.
notify pgrst, 'reload schema';
