-- Applied 2026-10-25. Do not run again: feedback-identity-trust-migration.sql
-- builds on it (renames reporter to signed_key, replaces claim_bug_report),
-- and re-running this file would bring the old claim back.
--
-- The bug agent's columns and its one-at-a-time claim, as first applied.
begin;
alter table public.feedback_reports add column if not exists reporter text;
alter table public.feedback_reports add column if not exists agent_state text
  check (agent_state in ('working', 'fixed', 'question'));
alter table public.feedback_reports add column if not exists agent_claimed_at timestamptz;

-- One claim at a time: 'busy' while a claim younger than 3 h is working,
-- else the oldest open report from a known reporter nobody holds (a claim older than 3 h is
-- a crashed run and is taken again; a 'question' waits for the owner and is
-- never taken again), else 'none'.
create or replace function public.claim_bug_report()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare claimed public.feedback_reports%rowtype;
begin
  -- The same lock reserve_feedback serializes on.
  perform pg_advisory_xact_lock(867214908);
  if exists (select 1 from public.feedback_reports
             where agent_state = 'working' and agent_claimed_at > now() - interval '3 hours') then
    return jsonb_build_object('result', 'busy');
  end if;
  select * into claimed from public.feedback_reports
    where reporter is not null and delivery = 'received' and status = 'open'
      and (agent_state is null or (agent_state = 'working' and agent_claimed_at <= now() - interval '3 hours'))
    order by created_at, id limit 1;
  if not found then return jsonb_build_object('result', 'none'); end if;
  update public.feedback_reports set agent_state = 'working', agent_claimed_at = now() where id = claimed.id;
  return jsonb_build_object('result', 'claimed', 'id', claimed.id, 'created_at', claimed.created_at, 'reporter', claimed.reporter, 'body', claimed.body);
end $$;
revoke all on function public.claim_bug_report() from public, anon, authenticated;
grant execute on function public.claim_bug_report() to service_role;
commit;
