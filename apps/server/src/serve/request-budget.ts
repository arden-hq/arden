import { ToolChoice, type ModelProviderRequest } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import type { RequestActor, SessionRequestBudget } from "../models/provider.js"

const DELIVERY_REQUESTS = 3

export interface RequestUsage {
  modelRequests: number
  agentWrapUps?: number
  agentLaunchesRefused?: number
  agentRequestsRefused?: number
}

const finalAnswer = (request: ModelProviderRequest, content: string): ModelProviderRequest => ({
  ...request,
  toolChoice: ToolChoice.NONE,
  messages: [...request.messages, { role: ROLE.developer, content }]
})

export type PrepareRequest = (request: ModelProviderRequest) => ModelProviderRequest

interface RequestBudget {
  readonly reserveAgent: SessionRequestBudget["reserveAgent"]
  readonly prepareFor: (actor: RequestActor | undefined) => PrepareRequest
}

export const makeRequestBudget = (
  limit: number,
  usage: RequestUsage,
  save: () => void
): RequestBudget => {
  const held = new Set<AbortSignal>()
  const remaining = () => limit - usage.modelRequests
  const available = () => remaining() > DELIVERY_REQUESTS + held.size
  const hold = (signal: AbortSignal): boolean => {
    if (signal.aborted) return false
    if (held.has(signal)) return true
    if (!available()) return false
    held.add(signal)
    signal.addEventListener("abort", () => held.delete(signal), { once: true })
    return true
  }
  const reserveAgent = (signal: AbortSignal): boolean => {
    if (hold(signal)) return true
    usage.agentLaunchesRefused = (usage.agentLaunchesRefused ?? 0) + 1
    save()
    return false
  }
  const prepare = (
    request: ModelProviderRequest,
    actor: RequestActor | undefined
  ): ModelProviderRequest => {
    if (actor?.kind === "agent") {
      if (!held.has(actor.signal)) {
        usage.agentRequestsRefused = (usage.agentRequestsRefused ?? 0) + 1
        save()
        throw new Error("The remaining model requests are reserved for final delivery.")
      }
      if (!available()) {
        held.delete(actor.signal)
        usage.agentWrapUps = (usage.agentWrapUps ?? 0) + 1
        return finalAnswer(
          request,
          "This is your last request. Return your findings now. Include what you verified, what remains unchecked and how to resume. Be explicit about incomplete coverage."
        )
      }
    } else {
      if (held.size > 0 && remaining() <= held.size + 1)
        throw new Error("The remaining model requests are reserved for agents and final delivery.")
      if (actor === undefined) return request
      if (remaining() === 1 || (held.size > 0 && !available())) {
        return finalAnswer(
          request,
          held.size > 0
            ? "Agents are still working. Give a brief progress update now. Their results arrive automatically. Keep pending work open."
            : "This is the last request. Deliver the result from available evidence now. Identify any unchecked requirements or incomplete work."
        )
      }
    }
    if (remaining() > DELIVERY_REQUESTS + held.size + 1 && usage.modelRequests > 0) return request
    const content = `There are ${remaining()} model requests left including this one, shared across this server. Child agents share that allowance. Preserve time for verification and delivery.${available() ? "" : " Finish with the available evidence. Do not delegate more work."}`
    return { ...request, messages: [...request.messages, { role: ROLE.developer, content }] }
  }

  return {
    reserveAgent,
    prepareFor: (actor) => {
      if (actor?.kind === "agent") hold(actor.signal)
      return (request) => prepare(request, actor)
    }
  }
}
