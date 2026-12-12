import { RUN_RESULT, RUN_STATUS } from "../libs/protocol/dist/runs/index.js"

export const resultText = (run) =>
  run?.result?.kind === RUN_RESULT.none ? "" : (run?.result?.result?.text ?? "")

export const promptResult = async (client, sessionId, submittedId) => {
  const { runs } = await client.listRuns({ sessionId })
  const first = runs.findIndex(({ run_id }) => run_id === submittedId)
  if (first < 0) throw new Error("Submitted run missing from the session")
  const current = await Promise.all(runs.slice(first).map(({ run_id }) => client.getRun(run_id)))
  return (
    current.find((run) => run.status !== RUN_STATUS.completed) ??
    current.findLast((run) => resultText(run).trim().length > 0) ??
    current[0]
  )
}
