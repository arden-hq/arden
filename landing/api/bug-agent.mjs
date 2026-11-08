import { reportId, signAttachments } from "../lib/feedback-attachments.mjs"
import { signerOf, trustedKeys } from "../lib/identity.mjs"

const SKEW_MS = 5 * 60_000

export function createBugAgentHandler({ url, key, fetch: request = fetch, now = () => Date.now() }) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    if (!["POST", "PATCH"].includes(req.method)) {
      res.setHeader("Allow", "POST, PATCH")
      return res.status(405).json({ error: "method" })
    }
    if (!url || !key) return res.status(503).json({ error: "unavailable" })
    let body
    try {
      body = typeof req.body === "string" ? JSON.parse(req.body) : req.body
    } catch {
      return res.status(400).json({ error: "invalid" })
    }
    const signer = signerOf({
      key: req.headers["x-arden-key"],
      signature: req.headers["x-arden-signature"],
      body: typeof req.body === "string" ? req.body : JSON.stringify(body),
      purpose: "agent"
    })
    const at = Date.parse(String(body?.at ?? ""))
    if (signer === null || !Number.isFinite(at) || Math.abs(now() - at) > SKEW_MS)
      return res.status(401).json({ error: "unauthorized" })
    const call = (route, options = {}) =>
      request(`${url}${route}`, {
        ...options,
        headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=representation" },
        signal: AbortSignal.timeout(15000),
        redirect: "error"
      })
    try {
      if (!(await trustedKeys(call)).get(signer)?.runsAgent) return res.status(401).json({ error: "unauthorized" })
      if (req.method === "POST") {
        const result = await call("/rest/v1/rpc/claim_bug_report", { method: "POST", body: "{}" })
        if (!result.ok) return res.status(503).json({ error: "unavailable" })
        const claim = await result.json()
        if (claim?.result !== "claimed") return res.status(200).json({ result: claim?.result === "busy" ? "busy" : "none" })
        if (!reportId.test(String(claim.id))) return res.status(503).json({ error: "unavailable" })
        const images = await signAttachments({ id: claim.id, paths: claim.body?.screenshots, url, call })
        return res.status(200).json({ result: "claimed", id: claim.id, created_at: claim.created_at, reporter: claim.reporter, body: claim.body, images })
      }
      if (!reportId.test(String(body?.id ?? "")) || !["fixed", "question", "release"].includes(body?.state))
        return res.status(400).json({ error: "invalid" })
      const change = body.state === "release" ? { agent_state: null, agent_claimed_at: null } : { agent_state: body.state }
      const result = await call(`/rest/v1/feedback_reports?id=eq.${body.id}&signed_key=not.is.null&agent_state=in.(working,question)&select=id,agent_state`, {
        method: "PATCH",
        body: JSON.stringify(change)
      })
      if (!result.ok) return res.status(503).json({ error: "unavailable" })
      const rows = await result.json()
      if (!Array.isArray(rows) || rows.length !== 1) return res.status(404).json({ error: "not_claimed" })
      return res.status(200).json(rows[0])
    } catch {
      return res.status(503).json({ error: "unavailable" })
    }
  }
}

export default createBugAgentHandler({
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY
})
