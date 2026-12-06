import { CHANGE_ENTRY_OUTCOME } from "@arden-hq/protocol/chat"
import { ToolExecutionError } from "@arden-hq/loop"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { createBrowserBrokerBridge } from "../src/browser/bridge.js"
import {
  BrowserClient,
  BrowserClientError,
  type BrowserOutput,
  type BrowserRequest,
  type ScopedBrowserRequest
} from "../src/browser/service.js"
import { makeCallEffectLedger } from "../src/execution/tool-effect.js"
import {
  createParentPortRpc,
  PARENT_PORT_FAILURE,
  PARENT_PORT_RESPONSE,
  type ParentPortFailure,
  type ParentPortResponse
} from "../src/runtime/parent-port-rpc.js"
import { OUTCOME_UNKNOWN_PREVIEW, runBrowserForRun } from "../src/tools/browser-support.js"
import { serverRunContext } from "./kit.js"

const decodeTestResponse = (input: unknown): ParentPortResponse<string, string> | undefined => {
  if (typeof input !== "object" || input === null || !("kind" in input) || !("requestId" in input))
    return undefined
  if (typeof input.requestId !== "string") return undefined
  if (
    input.kind === PARENT_PORT_RESPONSE.value &&
    "value" in input &&
    typeof input.value === "string"
  )
    return { kind: PARENT_PORT_RESPONSE.value, requestId: input.requestId, value: input.value }
  if (
    input.kind === PARENT_PORT_RESPONSE.error &&
    "error" in input &&
    typeof input.error === "string"
  )
    return { kind: PARENT_PORT_RESPONSE.error, requestId: input.requestId, error: input.error }
  return undefined
}

const requestIdOf = (message: unknown): string => {
  if (
    typeof message === "object" &&
    message !== null &&
    "requestId" in message &&
    typeof message.requestId === "string"
  )
    return message.requestId
  throw new Error("Expected requestId on posted message")
}

describe("parent-port-rpc cancel grace", () => {
  it("preserves confirmed desktop reply arriving within cancelGraceMs", async () => {
    const sent: Array<unknown> = []
    const rpc = createParentPortRpc(
      { postMessage: (msg) => sent.push(msg) },
      {
        type: "test_req",
        timeoutMs: 5_000,
        decode: decodeTestResponse,
        cancelMessage: "test_cancel",
        cancelGraceMs: 80
      }
    )
    const ac = new AbortController()
    const promise = rpc.request({ op: "mutate" }, { signal: ac.signal, fail: (failure) => failure })
    const id = requestIdOf(sent[0])

    ac.abort("user_stop")
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual({ type: "test_cancel", requestId: id })

    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(
      rpc.handleMessage({ kind: PARENT_PORT_RESPONSE.value, requestId: id, value: "confirmed" })
    ).toBe(true)
    await expect(promise).resolves.toBe("confirmed")
  })

  it("returns desktop error arriving within cancelGraceMs instead of aborted", async () => {
    const sent: Array<unknown> = []
    const rpc = createParentPortRpc(
      { postMessage: (msg) => sent.push(msg) },
      {
        type: "test_req",
        timeoutMs: 5_000,
        decode: decodeTestResponse,
        cancelMessage: "test_cancel",
        cancelGraceMs: 80
      }
    )
    const ac = new AbortController()
    const promise = rpc.request({ op: "mutate" }, { signal: ac.signal, fail: (failure) => failure })
    const id = requestIdOf(sent[0])

    ac.abort("user_stop")
    await new Promise((resolve) => setTimeout(resolve, 10))
    rpc.handleMessage({
      kind: PARENT_PORT_RESPONSE.error,
      requestId: id,
      error: "stopped_cleanly"
    })
    const failure: ParentPortFailure<string> = await promise.catch(
      (cause: ParentPortFailure<string>) => cause
    )
    expect(failure).toEqual({ kind: PARENT_PORT_FAILURE.rejected, error: "stopped_cleanly" })
  })

  it("rejects with aborted when no reply arrives before cancelGraceMs elapses", async () => {
    const sent: Array<unknown> = []
    const rpc = createParentPortRpc(
      { postMessage: (msg) => sent.push(msg) },
      {
        type: "test_req",
        timeoutMs: 5_000,
        decode: decodeTestResponse,
        cancelMessage: "test_cancel",
        cancelGraceMs: 30
      }
    )
    const ac = new AbortController()
    const promise = rpc.request({ op: "mutate" }, { signal: ac.signal, fail: (failure) => failure })
    ac.abort("user_stop")

    const failure: ParentPortFailure<string> = await promise.catch(
      (cause: ParentPortFailure<string>) => cause
    )
    expect(failure).toEqual({
      kind: PARENT_PORT_FAILURE.aborted,
      dispatched: true,
      reason: "user_stop"
    })
    expect(sent).toHaveLength(2)
  })

  it("rejects immediately on abortAll during cancel grace without sending a duplicate cancel", async () => {
    const sent: Array<unknown> = []
    const rpc = createParentPortRpc(
      { postMessage: (msg) => sent.push(msg) },
      {
        type: "test_req",
        timeoutMs: 5_000,
        decode: decodeTestResponse,
        cancelMessage: "test_cancel",
        cancelGraceMs: 500
      }
    )
    const ac = new AbortController()
    const promise = rpc.request({ op: "mutate" }, { signal: ac.signal, fail: (failure) => failure })
    ac.abort("user_stop")
    rpc.abortAll()

    const failure: ParentPortFailure<string> = await promise.catch(
      (cause: ParentPortFailure<string>) => cause
    )
    expect(failure).toEqual({ kind: PARENT_PORT_FAILURE.stopped })
    expect(sent).toHaveLength(2)
  })

  it("rejects pre-aborted signals immediately without dispatching", async () => {
    const sent: Array<unknown> = []
    const rpc = createParentPortRpc(
      { postMessage: (msg) => sent.push(msg) },
      {
        type: "test_req",
        timeoutMs: 5_000,
        decode: decodeTestResponse,
        cancelMessage: "test_cancel",
        cancelGraceMs: 100
      }
    )
    const ac = new AbortController()
    ac.abort("already_aborted")
    const failure: ParentPortFailure<string> = await rpc
      .request({ op: "mutate" }, { signal: ac.signal, fail: (err) => err })
      .catch((cause: ParentPortFailure<string>) => cause)
    expect(failure).toEqual({
      kind: PARENT_PORT_FAILURE.aborted,
      dispatched: false,
      reason: "already_aborted"
    })
    expect(sent).toHaveLength(0)
  })

  it("wires 250ms cancel grace in createBrowserBrokerBridge", async () => {
    const sent: Array<unknown> = []
    const bridge = createBrowserBrokerBridge({ postMessage: (msg) => sent.push(msg) }, 5_000)
    const req: ScopedBrowserRequest = {
      sessionId: "sess-1",
      scope: { kind: "session", sessionId: "sess-1" },
      operation: {
        type: "act",
        tabRef: "tab-1",
        profileRef: "default",
        origin: "https://example.com",
        expectedRevision: 1,
        action: "click",
        target: { nodeRef: "@e1", exact: false }
      }
    }

    const ac1 = new AbortController()
    const confirmed = bridge.request(req, ac1.signal)
    const id1 = requestIdOf(sent[0])
    ac1.abort()
    expect(sent[1]).toEqual({ type: "browser_cancel", requestId: id1 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    bridge.handleMessage({
      type: "browser_response",
      requestId: id1,
      ok: true,
      output: { result: "Clicked Submit", preview: "Clicked" }
    })
    await expect(confirmed).resolves.toEqual({ result: "Clicked Submit", preview: "Clicked" })

    const ac2 = new AbortController()
    const timedOutCancel = bridge.request(req, ac2.signal)
    ac2.abort()
    const err = await timedOutCancel.catch((cause: unknown) => cause)
    expect(err).toBeInstanceOf(BrowserClientError)
    if (err instanceof BrowserClientError) {
      expect(err.code).toBe("browser_cancelled")
      expect(err.outcomeUnknown).toBe(true)
      expect(err.retryable).toBe(false)
    }
  })

  it("records applied and sent effects in runBrowserForRun when cancelled during desktop reply grace", async () => {
    const run = serverRunContext()
    const op: BrowserRequest["operation"] = {
      type: "act",
      tabRef: "tab-1",
      profileRef: "default",
      origin: "https://example.com",
      expectedRevision: 1,
      action: "click",
      target: { nodeRef: "@e1", exact: false }
    }

    const appliedLedger = makeCallEffectLedger(async () => undefined)
    const ac1 = new AbortController()
    let markAppliedDispatched: (() => void) | undefined
    const appliedDispatched = new Promise<void>((resolve) => {
      markAppliedDispatched = resolve
    })
    const appliedBrowser = BrowserClient.of({
      execute: (_req, signal) =>
        Effect.promise(
          () =>
            new Promise<BrowserOutput>((resolve) => {
              markAppliedDispatched?.()
              signal.addEventListener(
                "abort",
                () => {
                  setTimeout(() => resolve({ result: "Clicked", preview: "Clicked" }), 15)
                },
                { once: true }
              )
            })
        )
    })
    const appliedPromise = runBrowserForRun(
      appliedBrowser,
      { run, toolCallId: "act-cancel-applied" },
      op,
      ac1.signal,
      { effects: appliedLedger }
    )
    await appliedDispatched
    ac1.abort()
    await expect(appliedPromise).resolves.toEqual({ result: "Clicked", preview: "Clicked" })
    expect(appliedLedger.outcome("succeeded")).toEqual({
      outcome: CHANGE_ENTRY_OUTCOME.applied,
      recorded: true
    })

    const sentLedger = makeCallEffectLedger(async () => undefined)
    const ac2 = new AbortController()
    let markSentDispatched: (() => void) | undefined
    const sentDispatched = new Promise<void>((resolve) => {
      markSentDispatched = resolve
    })
    const uncertainBrowser = BrowserClient.of({
      execute: (_req, signal) =>
        Effect.tryPromise({
          try: () =>
            new Promise<BrowserOutput>((_resolve, reject) => {
              markSentDispatched?.()
              signal.addEventListener(
                "abort",
                () => {
                  setTimeout(
                    () =>
                      reject(
                        new BrowserClientError({
                          code: "browser_cancelled",
                          message: "Cancelled after dispatch",
                          retryable: false,
                          outcomeUnknown: true
                        })
                      ),
                    15
                  )
                },
                { once: true }
              )
            }),
          catch: (cause) =>
            cause instanceof BrowserClientError
              ? cause
              : new BrowserClientError({
                  code: "browser_internal_error",
                  message: String(cause),
                  retryable: false,
                  outcomeUnknown: true
                })
        })
    })
    const sentPromise = runBrowserForRun(
      uncertainBrowser,
      { run, toolCallId: "act-cancel-sent" },
      op,
      ac2.signal,
      { effects: sentLedger }
    )
    await sentDispatched
    ac2.abort()
    const err = await sentPromise.catch((cause: unknown) => cause)
    expect(err).toBeInstanceOf(ToolExecutionError)
    if (err instanceof ToolExecutionError) {
      expect(err.preview).toBe(OUTCOME_UNKNOWN_PREVIEW)
      expect(err.retryable).toBe(false)
    }
    expect(sentLedger.outcome("threw")).toEqual({
      outcome: CHANGE_ENTRY_OUTCOME.unconfirmed,
      recorded: true
    })
  })
})
