import {
  SESSION_MODEL,
  SESSION_NAME,
  SESSION_ORIGIN,
  SESSION_SPACE
} from "../libs/protocol/dist/sessions/index.js"
import {
  ANSWER_SHAPE,
  APPROVAL_ASKED,
  APPROVAL_REPLY,
  CHAT_CAPTURE,
  CONNECTION_RESULT,
  DECISION_ASKED,
  RELAY_COMMAND,
  REQUESTED_MODE,
  SENT_FROM,
  STANDING_GRANT,
  TOOL_DECISION
} from "../libs/protocol/dist/chat/index.js"
import { SERVER_EVENT_TYPE } from "../libs/protocol/dist/index.js"

export const createTrialSession = (client, name) =>
  client.createSession({
    name: { kind: SESSION_NAME.named, name },
    space: { kind: SESSION_SPACE.none },
    chat_model: { kind: SESSION_MODEL.inherited },
    origin: SESSION_ORIGIN.ordinary
  })

export const submitTrialMessage = (client, sessionId, clientId, message) =>
  client.submit({
    sessionId,
    clientId,
    message,
    images: [],
    replyTo: [],
    approvalReply: { kind: APPROVAL_REPLY.none },
    approvalMode: { kind: REQUESTED_MODE.current },
    sentFrom: { kind: SENT_FROM.typed },
    capture: { kind: CHAT_CAPTURE.none },
    outputSchema: { kind: ANSWER_SHAPE.free }
  })

const DECLINED = "No one is here to answer this, so it was declined. Carry on without it."
export const declineTrialRequest = (client, runId, declined) => async (event) => {
  const data = event.data
  if (
    data.type !== SERVER_EVENT_TYPE.approvalNeeded &&
    data.type !== SERVER_EVENT_TYPE.connectionNeeded
  )
    return
  if (declined.some((entry) => entry.toolId === data.tool_id)) return
  const toolId = data.tool_id
  const answeredRunId = data.run_id ?? runId
  declined.push({
    runId: answeredRunId,
    toolId,
    result: DECLINED,
    approved: false,
    kind: data.type,
    name: data.name ?? data.label
  })
  if (data.type === SERVER_EVENT_TYPE.approvalNeeded)
    await client.answerApproval({
      runId: answeredRunId,
      toolId,
      result: DECLINED,
      decision: { kind: TOOL_DECISION.denied, grant: { kind: STANDING_GRANT.once } },
      asked:
        data.asked.kind === APPROVAL_ASKED.recorded
          ? { kind: DECISION_ASKED.at, at: data.asked.at }
          : { kind: DECISION_ASKED.unstated },
      command: { kind: RELAY_COMMAND.none }
    })
  else
    await client.answerConnection({
      runId: answeredRunId,
      toolId,
      connectionId: data.connection_id,
      result: { kind: CONNECTION_RESULT.stated, text: DECLINED },
      approved: false
    })
}
