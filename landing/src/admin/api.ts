export type Region = { kind: "point"; x: number; y: number } | { kind: "area"; x: number; y: number; width: number; height: number }
export interface Annotation { screenshot: number; comment: string; region?: Region }
export interface Report {
  id: string
  created_at: string
  status: "open" | "resolved"
  body: { annotations?: Annotation[]; comment: string; email: string; category: string; diagnostics: Record<string, string> | null; screenshots: string[] }
  signer?: Signer | null
}
export interface Signer { key: string; name: string | null; runsAgent: boolean }
export interface Detail extends Report { images: string[] }
export class InboxError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}
function isAnnotation(value: unknown): value is Annotation {
  if (!record(value) || !Number.isInteger(value.screenshot) || Number(value.screenshot) < 0 || Number(value.screenshot) > 2 || typeof value.comment !== "string") return false
  const region = value.region
  if (region === undefined) return true
  if (!record(region) || (region.kind !== "point" && region.kind !== "area")) return false
  const fields = region.kind === "area" ? [region.x, region.y, region.width, region.height] : [region.x, region.y]
  return fields.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1)
}
export function isReport(value: unknown): value is Report {
  if (!record(value) || typeof value.id !== "string" || typeof value.created_at !== "string" || !["open", "resolved"].includes(String(value.status)) || !record(value.body)) return false
  const signer = value.signer
  if (signer !== undefined && signer !== null && !(record(signer) && typeof signer.key === "string" && (signer.name === null || typeof signer.name === "string") && typeof signer.runsAgent === "boolean")) return false
  const body = value.body
  if (body.annotations !== undefined && (!Array.isArray(body.annotations) || !body.annotations.every(isAnnotation))) return false
  return typeof body.comment === "string" && typeof body.email === "string" && typeof body.category === "string" && strings(body.screenshots) && (body.diagnostics === null || (record(body.diagnostics) && Object.values(body.diagnostics).every((item) => typeof item === "string")))
}
export async function request(query = "", method = "GET", body?: unknown): Promise<unknown> {
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("preview")) {
    const { preview } = await import("./fixtures")
    return await preview(query, method, body)
  }
  const response = await fetch(`/api/admin-feedback${query}`, {
    method, headers: { "Content-Type": "application/json" }, credentials: "same-origin",
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000)
  })
  const value: unknown = await response.json()
  if (!response.ok) throw new InboxError(record(value) && typeof value.error === "string" ? value.error : "Request failed. Try again.", response.status)
  return value
}
