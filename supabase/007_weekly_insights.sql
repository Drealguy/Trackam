-- Weekly insights update. Review this, then run it in Supabase's SQL Editor after
-- 006_daily_reports.sql. It doesn't change your entries. It is safe to run more than once.

begin;

-- Lets the bot remember that it sent the Sunday insights message, as well as the
-- morning and night messages.
alter table public.daily_reports drop constraint if exists daily_reports_kind_check;
alter table public.daily_reports
  add constraint daily_reports_kind_check check (kind in ('morning', 'night', 'weekly'));

commit;

-- Tells the Supabase API about the change.
notify pgrst, 'reload schema';
