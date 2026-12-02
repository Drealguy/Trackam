-- OPay email update. Review this, then run it in Supabase's SQL Editor after schema.sql.
-- It keeps your existing expenses. It is safe to run more than once.

begin;

-- Expenses from bank emails have a bank transaction ID instead of a Telegram message ID.
alter table public.expenses alter column telegram_message_id drop not null;
alter table public.expenses
  add column if not exists bank_transaction_id text,
  add column if not exists needs_category boolean not null default false,
  add column if not exists asked_at timestamptz;

create index if not exists expenses_needs_category_idx
  on public.expenses (telegram_user_id, created_at)
  where needs_category;

-- The bot can change an expense's category, but not its amount, date or owner.
grant update (category, needs_category, asked_at) on table public.expenses to service_role;

-- Remembers every imported transaction, so deleted expenses aren't imported again.
create table if not exists public.bank_imports (
  telegram_user_id bigint not null,
  transaction_id text not null,
  imported_at timestamptz not null default now(),
  primary key (telegram_user_id, transaction_id)
);

-- Stores a one-way hash of each person's import key, never the key itself.
create table if not exists public.import_keys (
  telegram_user_id bigint primary key,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$')
);

-- No public access to either table.
alter table public.bank_imports enable row level security;
alter table public.import_keys enable row level security;
revoke all on table public.bank_imports from public, anon, authenticated;
revoke all on table public.import_keys from public, anon, authenticated;
grant select, insert, update on table public.import_keys to service_role;

-- The only thing the Gmail script can use. It needs a valid import key, can only
-- add a naira bank expense for that key's owner, and can't read any expenses.
create or replace function public.import_bank_expense(
  p_key text,
  p_transaction_id text,
  p_amount_minor bigint,
  p_recipient text,
  p_occurred_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id bigint;
begin
  select k.telegram_user_id into v_user_id
  from public.import_keys as k
  where k.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex');

  if v_user_id is null then
    raise exception 'Invalid import key' using errcode = '28000';
  end if;

  if (
    p_transaction_id ~ '^[0-9]{10,40}$'
    and p_amount_minor between 1 and 100000000000
    and char_length(p_recipient) between 1 and 200
    and p_occurred_at between timestamptz '2020-01-01' and now() + interval '10 minutes'
  ) is not true then
    raise exception 'Invalid transaction' using errcode = '22023';
  end if;

  insert into public.bank_imports (telegram_user_id, transaction_id)
  values (v_user_id, p_transaction_id)
  on conflict do nothing;

  if not found then
    return 'duplicate';
  end if;

  insert into public.expenses (
    telegram_user_id, bank_transaction_id, amount_minor, currency,
    category, note, created_at, needs_category
  )
  values (
    v_user_id, p_transaction_id, p_amount_minor, 'NGN',
    'uncategorized', p_recipient, p_occurred_at, true
  );
  return 'saved';
end;
$$;

revoke all on function public.import_bank_expense(text, text, bigint, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.import_bank_expense(text, text, bigint, text, timestamptz)
  to anon;

commit;

-- Tells the Supabase API about the changes.
notify pgrst, 'reload schema';
