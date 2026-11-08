import { createHash, createHmac } from "node:crypto"
import { reportId as uuid } from "../lib/feedback-attachments.mjs"
import { signerOf } from "../lib/identity.mjs"
function parseAnnotations(value, screenshots) {
  if (!Array.isArray(value) || value.length > 50) throw new Error("Invalid annotations")
  return value.map((note) => {
    if (
      !note ||
      !Number.isInteger(note.screenshot) ||
      note.screenshot < 0 ||
      note.screenshot >= screenshots.length ||
      typeof note.comment !== "string" ||
      note.comment.length > 1000
    )
      throw new Error("Invalid annotation")
    const region = note.region
    if (region !== undefined) {
      if (!region || !["point", "area"].includes(region.kind)) throw new Error("Invalid region")
      const fields =
        region.kind === "area"
          ? [region.x, region.y, region.width, region.height]
          : [region.x, region.y]
      if (fields.some((n) => !Number.isFinite(n) || n < 0 || n > 1))
        throw new Error("Invalid coordinates")
      if (
        region.kind === "area" &&
        (region.width <= 0 ||
          region.height <= 0 ||
          region.x + region.width > 1.000001 ||
          region.y + region.height > 1.000001)
      )
        throw new Error("Invalid bounds")
    }
    return {
      screenshot: note.screenshot,
      comment: note.comment.trim(),
      ...(region
        ? {
            region:
              region.kind === "point"
                ? { kind: "point", x: region.x, y: region.y }
                : {
                    kind: "area",
                    x: region.x,
                    y: region.y,
                    width: region.width,
                    height: region.height
                  }
          }
        : {})
    }
  })
}

function parseProblem(value) {
  if (value === undefined || value === null) return null
  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.reason !== "string" ||
    !/^[a-z_]{1,64}$/.test(value.reason) ||
    typeof value.detail !== "string" ||
    value.detail.length > 1000
  )
    throw new Error("Invalid problem")
  const log = value.log
  if (
    log !== null &&
    (!Array.isArray(log) ||
      log.length > 200 ||
      log.some((line) => typeof line !== "string" || line.length > 2100) ||
      Buffer.byteLength(log.join("\n")) > 64 * 1024)
  )
    throw new Error("Invalid log")
  return { reason: value.reason, detail: value.detail, log }
}

export function parseReport(value) {
  if (
    !value ||
    !uuid.test(value.id) ||
    typeof value.comment !== "string" ||
    value.comment.length > 4000 ||
    typeof value.email !== "string" ||
    value.email.length > 254 ||
    (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) ||
    !["general", "bug", "idea"].includes(value.category)
  )
    throw new Error("Invalid report")
  if (!Array.isArray(value.screenshots) || value.screenshots.length > 3)
    throw new Error("Invalid screenshots")
  const screenshots = value.screenshots.map((image) => {
    if (
      typeof image !== "string" ||
      image.length > 1400000 ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image)
    )
      throw new Error("Invalid image")
    const bytes = Buffer.from(image.split(",")[1], "base64")
    if (bytes.length > 1000000 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255)
      throw new Error("Invalid JPEG")
    return bytes
  })
  const details = value.diagnostics
  if (
    details !== null &&
    (!details ||
      typeof details !== "object" ||
      Array.isArray(details) ||
      Object.keys(details).length > 5 ||
      Object.values(details).some((v) => typeof v !== "string" || v.length > 100))
  ) {
    throw new Error("Invalid diagnostics")
  }
  const diagnostics =
    details === null
      ? null
      : Object.fromEntries(
          ["appVersion", "electron", "platform", "architecture", "osVersion"].flatMap((key) =>
            typeof details[key] === "string" ? [[key, details[key]]] : []
          )
        )
  const annotations = parseAnnotations(value.annotations ?? [], value.screenshots)
  const problem = parseProblem(value.problem)
  if (!value.comment.trim() && !annotations.some((note) => note.comment) && !problem)
    throw new Error("Missing comment")
  return {
    id: value.id,
    screenshots,
    body: {
      comment: value.comment.trim(),
      annotations,
      email: value.email.trim(),
      category: value.category,
      diagnostics,
      screenshots: screenshots.map((_, index) => `${value.id}/${index}.jpg`),
      ...(problem ? { problem } : {})
    }
  }
}

export function createHandler({ url, key, fetch: request = fetch }) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST")
      return res.status(405).json({ error: "method" })
    }
    if (!url || !key) return res.status(503).json({ error: "unavailable" })
    if (!String(req.headers["content-type"]).startsWith("application/json"))
      return res.status(415).json({ error: "content_type" })
    if (Number(req.headers["content-length"]) > 4100000)
      return res.status(413).json({ error: "size" })
    let report
    let signedKey = null
    try {
      const value = typeof req.body === "string" ? JSON.parse(req.body) : req.body
      if (JSON.stringify(value)?.length > 4100000) return res.status(413).json({ error: "size" })
      report = parseReport(value)
      signedKey = signerOf({
        key: req.headers["x-arden-key"],
        signature: req.headers["x-arden-signature"],
        body: typeof req.body === "string" ? req.body : JSON.stringify(value),
        purpose: "feedback"
      })
    } catch {
      return res.status(400).json({ error: "invalid_report" })
    }
    const headers = {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    }
    const call = (route, options) =>
      request(`${url}${route}`, {
        ...options,
        headers: { ...headers, ...options.headers },
        signal: AbortSignal.timeout(15000),
        redirect: "error"
      })
    try {
      // Vercel replaces x-vercel-forwarded-for with the connecting client's address.
      const address = String(req.headers["x-vercel-forwarded-for"] ?? "unknown")
        .split(",")[0]
        .trim()
      const fingerprint = createHmac("sha256", key).update(address).digest("hex")
      const hash = createHash("sha256")
        .update(JSON.stringify(report.body))
        .update(Buffer.concat(report.screenshots))
        .digest("hex")
      const reservation = await call("/rest/v1/rpc/reserve_feedback", {
        method: "POST",
        body: JSON.stringify({
          report_id: report.id,
          report_body: report.body,
          payload_hash: hash,
          client_hash: fingerprint
        })
      })
      if (!reservation.ok) return res.status(503).json({ error: "unavailable" })
      const result = await reservation.json()
      if (result === "limited") return res.status(429).json({ error: "rate_limit" })
      if (result === "conflict") return res.status(409).json({ error: "conflict" })
      if (!["pending", "received"].includes(result))
        return res.status(503).json({ error: "unavailable" })
      if (result === "pending") {
        for (const [index, image] of report.screenshots.entries()) {
          const upload = await call(
            `/storage/v1/object/feedback-attachments/${report.id}/${index}.jpg`,
            {
              method: "POST",
              headers: { "Content-Type": "image/jpeg", "x-upsert": "true" },
              body: image
            }
          )
          if (!upload.ok) return res.status(503).json({ error: "upload" })
        }
        const complete = await call(`/rest/v1/feedback_reports?id=eq.${report.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            delivery: "received",
            ...(signedKey === null ? {} : { signed_key: signedKey })
          })
        })
        if (!complete.ok) return res.status(503).json({ error: "unavailable" })
      }
      return res.status(200).json({ id: report.id, status: "received" })
    } catch {
      return res.status(503).json({ error: "unavailable" })
    }
  }
}
export default createHandler({
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY
})
