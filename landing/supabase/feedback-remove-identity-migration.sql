-- Identity keys and the bug agent are removed (2026-11-21). Safe to run again.
begin;
drop function if exists public.claim_bug_report();
drop table if exists public.identity_keys;
alter table public.feedback_reports drop constraint if exists feedback_reports_signed_key_shape;
alter table public.feedback_reports drop column if exists signed_key;
alter table public.feedback_reports drop column if exists reporter;
alter table public.feedback_reports drop column if exists agent_state;
alter table public.feedback_reports drop column if exists agent_claimed_at;
commit;
