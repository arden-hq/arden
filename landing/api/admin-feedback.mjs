import { createOwnerAuth } from "../lib/admin-auth.mjs"
import { reportId as uuid, signAttachments } from "../lib/feedback-attachments.mjs"

export function createAdminHandler({ url, key, ownerEmail, fetch: request = fetch }) {
  const auth = createOwnerAuth({ url, key, ownerEmail, fetch: request })
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    if (!url || !key || !ownerEmail) return res.status(503).json({ error: "Inbox is not configured yet." })
    if (!["GET", "POST", "PATCH", "DELETE"].includes(req.method)) return res.status(405).json({ error: "Method not allowed." })
    if (req.method !== "GET") {
      if (req.headers.origin !== `https://${req.headers.host}`) return res.status(403).json({ error: "Invalid origin." })
      if (!String(req.headers["content-type"]).startsWith("application/json")) return res.status(415).json({ error: "Expected JSON." })
    }
    try {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body
      if (await auth.handle(req, res, body) !== true) return
      const call = (path, { prefer, ...options } = {}) => request(`${url}${path}`, {
        ...options, headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: prefer ?? "return=representation" }, signal: AbortSignal.timeout(15000)
      })
      if (req.method === "PATCH") {
        if (!uuid.test(body?.id ?? "") || !["open", "resolved"].includes(body?.status)) return res.status(400).json({ error: "Invalid report update." })
        const result = await call(`/rest/v1/feedback_reports?id=eq.${body.id}&delivery=eq.received&select=id,status`, { method: "PATCH", body: JSON.stringify({ status: body.status }) })
        if (!result.ok) throw Error("update")
        const rows = await result.json()
        if (!Array.isArray(rows) || rows.length !== 1) return res.status(404).json({ error: "Report not found." })
        return res.status(200).json(rows[0])
      }
      const query = new URL(req.url, "https://admin.invalid").searchParams
      if (query.has("downloads")) {
        const result = await call("/rest/v1/rpc/download_counts", { method: "POST", body: "{}" })
        if (!result.ok) throw Error("downloads")
        const counts = await result.json()
        if (!Number.isSafeInteger(counts?.total) || !Number.isSafeInteger(counts?.week)) throw Error("downloads")
        return res.status(200).json({ total: counts.total, week: counts.week })
      }
      const id = query.get("id")
      if (id) {
        if (!uuid.test(id)) return res.status(400).json({ error: "Invalid report." })
        const result = await call(`/rest/v1/feedback_reports?id=eq.${id}&delivery=eq.received&select=id,created_at,status,body`)
        if (!result.ok) throw Error("read")
        const rows = await result.json()
        const report = Array.isArray(rows) ? rows[0] : undefined
        if (!report) return res.status(404).json({ error: "Report not found." })
        const images = await signAttachments({ id, paths: report.body?.screenshots, url, call })
        return res.status(200).json({ ...report, images })
      }
      const status = query.get("status") ?? "open"
      const offset = Number(query.get("offset") ?? 0)
      if (!["open", "resolved", "all"].includes(status) || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) return res.status(400).json({ error: "Invalid filter." })
      const filter = status === "all" ? "" : `&status=eq.${status}`
      const result = await call(`/rest/v1/feedback_reports?delivery=eq.received${filter}&select=id,created_at,status,body&order=created_at.desc,id.desc&limit=51&offset=${offset}`)
      if (!result.ok) throw Error("list")
      const rows = await result.json()
      if (!Array.isArray(rows)) throw Error("list")
      return res.status(200).json({ reports: rows.slice(0, 50), hasMore: rows.length > 50 })
    } catch {
      return res.status(503).json({ error: "Couldn't load feedback. Please try again." })
    }
  }
}

export default createAdminHandler({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, ownerEmail: process.env.ARDEN_ADMIN_EMAIL })
