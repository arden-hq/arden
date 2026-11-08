-- Trusted keys live here, managed from the owner inbox ("Trust this key"),
-- instead of a list in the deploy. A report keeps the public key that signed
-- it (signed_key, checked on arrival); it reaches the bug agent once that key
-- is trusted, and the agent's own requests are signed with a key marked
-- runs_agent (the owner's own).
-- Runs after feedback-bug-agent-migration.sql; safe to run again.
begin;
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'feedback_reports' and column_name = 'reporter') then
    alter table public.feedback_reports rename column reporter to signed_key;
  end if;
end $$;
alter table public.feedback_reports add column if not exists signed_key text;
-- The renamed column held a reporter's name, never a key: clear those, and
-- hold the column to the key shape from here on.
update public.feedback_reports set signed_key = null where signed_key !~ '^[A-Za-z0-9_-]{43}$';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'feedback_reports_signed_key_shape') then
    alter table public.feedback_reports add constraint feedback_reports_signed_key_shape
      check (signed_key is null or signed_key ~ '^[A-Za-z0-9_-]{43}$');
  end if;
end $$;

create table if not exists public.identity_keys (
  public_key text primary key check (public_key ~ '^[A-Za-z0-9_-]{43}$'),
  name text not null check (char_length(name) between 1 and 40),
  -- Trusting a key lets its reports reach the agent; only a key marked here
  -- may run the agent (claim and close reports), which reads every report.
  runs_agent boolean not null default false,
  trusted_at timestamptz not null default now()
);
alter table public.identity_keys add column if not exists runs_agent boolean not null default false;
alter table public.identity_keys enable row level security;
revoke all on public.identity_keys from public, anon, authenticated;
grant select, insert, update, delete on public.identity_keys to service_role;

-- As before, but a report qualifies when its signing key is trusted, and the
-- claim names the reporter from that key.
create or replace function public.claim_bug_report()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare claimed public.feedback_reports%rowtype; who text;
begin
  perform pg_advisory_xact_lock(867214908);
  if exists (select 1 from public.feedback_reports
             where agent_state = 'working' and agent_claimed_at > now() - interval '3 hours') then
    return jsonb_build_object('result', 'busy');
  end if;
  select r.* into claimed from public.feedback_reports r
    join public.identity_keys k on k.public_key = r.signed_key
    where r.delivery = 'received' and r.status = 'open'
      and (r.agent_state is null or (r.agent_state = 'working' and r.agent_claimed_at <= now() - interval '3 hours'))
    order by r.created_at, r.id limit 1;
  if not found then return jsonb_build_object('result', 'none'); end if;
  select name into who from public.identity_keys where public_key = claimed.signed_key;
  update public.feedback_reports set agent_state = 'working', agent_claimed_at = now() where id = claimed.id;
  return jsonb_build_object('result', 'claimed', 'id', claimed.id, 'created_at', claimed.created_at, 'reporter', who, 'body', claimed.body);
end $$;
revoke all on function public.claim_bug_report() from public, anon, authenticated;
grant execute on function public.claim_bug_report() to service_role;
commit;
