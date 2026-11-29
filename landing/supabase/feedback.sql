-- Run once in the existing arden-feedback project. No public read/write policies.
create table if not exists public.feedback_reports (
  id uuid primary key,
  created_at timestamptz not null default now(),
  delivery text not null default 'pending' check (delivery in ('pending', 'received')),
  status text not null default 'open' check (status in ('open', 'resolved')),
  body jsonb not null,
  payload_hash text not null,
  client_hash text not null
);
alter table public.feedback_reports enable row level security;
revoke all on public.feedback_reports from anon, authenticated;
grant select, insert, update, delete on public.feedback_reports to service_role;
create index if not exists feedback_reports_created on public.feedback_reports(created_at);

create or replace function public.reserve_feedback(report_id uuid, report_body jsonb, payload_hash text, client_hash text)
returns text language plpgsql security definer set search_path = '' as $$
declare existing public.feedback_reports%rowtype;
begin
  -- Serializes reservation and quota checks across serverless instances.
  perform pg_advisory_xact_lock(867214908);
  select * into existing from public.feedback_reports where id = report_id;
  if found then
    if existing.payload_hash <> reserve_feedback.payload_hash then return 'conflict'; end if;
    return existing.delivery;
  end if;
  if (select count(*) from public.feedback_reports where created_at > now() - interval '1 hour') >= 200
    or (select count(*) from public.feedback_reports r where r.client_hash = reserve_feedback.client_hash
      and r.created_at > now() - interval '1 hour') >= 5 then return 'limited'; end if;
  insert into public.feedback_reports(id, body, payload_hash, client_hash)
    values(report_id, report_body, reserve_feedback.payload_hash, reserve_feedback.client_hash);
  return 'pending';
end $$;
revoke all on function public.reserve_feedback(uuid,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.reserve_feedback(uuid,jsonb,text,text) to service_role;
