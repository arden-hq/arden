import { retireBackfill } from "./retire-backfill.js"

export const retireRunOutcome = retireBackfill({
  version: 235,
  backfill: "run_outcome",
  remaining: `SELECT 1 FROM automation_runs AS run
    WHERE run.outcome IS NULL AND run.status <> 'running'
      AND (CASE
        WHEN run.skip_json IS NOT NULL THEN CASE json_extract(run.skip_json, '$.reason')
          WHEN 'prefilter' THEN 'skipped:prefilter' END
        WHEN run.disposition = 'superseded' THEN 'superseded'
        WHEN run.status IN ('failed', 'cancelled', 'interrupted') THEN run.status
        WHEN run.disposition = 'needs_you' THEN 'needs_you'
        WHEN EXISTS (SELECT 1 FROM run_sidecars AS sidecar WHERE sidecar.run_id = run.chat_run_id
          AND json_extract(sidecar.evidence_json, '$.automation_outcome') IS NOT NULL) THEN 'blocked'
        WHEN run.disposition IN ('no_change', 'skipped_no_input') THEN 'no_change'
        ELSE 'finished' END) IS NOT NULL`
})
