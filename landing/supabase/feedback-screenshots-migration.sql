-- Applied 2026-09-08 after private backup. Updates only the two old reports.
update public.feedback_reports
set body = (body - 'screenshot' - 'target') || jsonb_build_object(
  'screenshots', case
    when jsonb_typeof(body->'screenshot') = 'string'
      then jsonb_build_array(body->>'screenshot')
    else '[]'::jsonb
  end
)
where not (body ? 'screenshots')
  and id in ('e7c425bf-725f-4d15-a186-6ef266a346c7', '9801a3dd-c8d3-4952-a5da-5347379132b3')
returning id;
