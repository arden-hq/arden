-- Run once in the existing arden-feedback project. One row per press of the
-- website's download button: when, and the country Vercel reports. No IP.
create table if not exists public.downloads (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  country text check (country ~ '^[A-Z]{2}$')
);
alter table public.downloads enable row level security;
revoke all on public.downloads from anon, authenticated;
grant select, insert on public.downloads to service_role;
create index if not exists downloads_created on public.downloads(created_at);

-- Per-day totals for the Table Editor.
create or replace view public.downloads_daily with (security_invoker = true) as
  select created_at::date as day, count(*) as downloads from public.downloads group by 1 order by 1 desc;
revoke all on public.downloads_daily from anon, authenticated;
grant select on public.downloads_daily to service_role;

-- The owner inbox's one line: all time and the last seven days.
create or replace function public.download_counts()
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'total', count(*),
    'week', count(*) filter (where created_at > now() - interval '7 days'))
  from public.downloads
$$;
revoke all on function public.download_counts() from public, anon, authenticated;
grant execute on function public.download_counts() to service_role;
