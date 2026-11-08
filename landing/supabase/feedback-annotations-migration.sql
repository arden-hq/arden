begin;
create table if not exists public.feedback_annotation_backup as
  select id, body from public.feedback_reports;
alter table public.feedback_annotation_backup enable row level security;
revoke all on public.feedback_annotation_backup from public, anon, authenticated;

do $$
declare r record; notes jsonb; main_comment text;
begin
  for r in select id, body from public.feedback_reports where not (body ? 'annotations') or body->'annotations' = '[]'::jsonb loop
    select coalesce(jsonb_agg(jsonb_build_object('screenshot',left(part,1)::int-1,'comment',substring(part from 4)) order by ordinal), '[]'::jsonb)
    into notes from regexp_split_to_table(r.body->>'comment', '(?:^|\n\n)Screenshot ') with ordinality as parts(part,ordinal)
    where part ~ '^[1-3]: ' and left(part,1)::int <= jsonb_array_length(r.body->'screenshots');
    main_comment := r.body->>'comment';
    if jsonb_array_length(notes) > 0 then
      main_comment := trim(regexp_replace(main_comment, '(?:^|\n\n)Screenshot ([1-3]): (.*?)(?=\n\nScreenshot [1-3]: |$)', '', 'gs'));
    elsif jsonb_array_length(r.body->'screenshots') = 1 then
      notes := jsonb_build_array(jsonb_build_object('screenshot',0,'comment',main_comment));
      main_comment := '';
    end if;
    update public.feedback_reports set body = body || jsonb_build_object('comment',main_comment,'annotations',notes) where id=r.id;
  end loop;
end $$;
commit;
select count(*) as reports, count(*) filter (where jsonb_array_length(body->'annotations') > 0) as annotated_reports from public.feedback_reports;
