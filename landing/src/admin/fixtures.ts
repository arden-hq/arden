import automations from "./fixtures/automations.jpg"
import home from "./fixtures/main.jpg"
import memory from "./fixtures/memory.jpg"
import { InboxError, type Detail } from "./api"

const hour = 3_600_000
const ago = (hours: number): string => new Date(Date.now() - hours * hour).toISOString()
const diagnostics = {
  appVersion: "0.9.4",
  electron: "42.1.0",
  platform: "darwin",
  architecture: "arm64",
  osVersion: "26.0.0"
}

const seed: Detail[] = [
  {
    id: "8f1c0f4a-9e2b-4a71-9a37-2c8d0e5b1a44",
    created_at: ago(0.4),
    status: "open",
    images: [home, memory],
    signer: { key: "q3Vb7Nw2kXo9Lr4TzPcY8eHs1MdA6uFgJiW0nKpRtE5", name: null, runsAgent: false },
    body: {
      email: "",
      category: "general",
      diagnostics,
      screenshots: ["8f1c0f4a/0.jpg", "8f1c0f4a/1.jpg"],
      comment: "Two things from this morning, both about counts being out of date.",
      annotations: [
        {
          screenshot: 0,
          comment: "This still says 33 after the morning briefing finished. It only catches up when I reopen the window.",
          region: { kind: "point", x: 0.204, y: 0.163 }
        },
        {
          screenshot: 0,
          comment: "These three sit right against the body copy — I keep reading them as part of the sentence above.",
          region: { kind: "area", x: 0.353, y: 0.499, width: 0.222, height: 0.055 }
        },
        {
          screenshot: 1,
          comment: "\"properties 3\" is the only thing on the page that doesn't say what it opens.",
          region: { kind: "point", x: 0.385, y: 0.232 }
        }
      ]
    }
  },
  {
    id: "3b6d5a20-7c14-4f52-8f0a-6d9e2c7b8e10",
    created_at: ago(5),
    status: "open",
    images: [automations],
    body: {
      email: "tim@arden.computer",
      category: "bug",
      diagnostics,
      screenshots: ["3b6d5a20/0.jpg"],
      comment: "",
      annotations: [
        {
          screenshot: 0,
          comment: "Auto-Approve reads as on, but the run still stopped for approval last night. Either the toggle or the run is lying.",
          region: { kind: "point", x: 0.857, y: 0.689 }
        },
        {
          screenshot: 0,
          comment: "Every one of these says the same sentence. If nothing happened, one line saying so would do — I can't tell the runs apart.",
          region: { kind: "area", x: 0.36, y: 0.775, width: 0.525, height: 0.13 }
        }
      ]
    }
  },
  {
    id: "c4a97e63-1d58-4b0e-9c2f-51b7a3d6f082",
    created_at: ago(26),
    status: "open",
    images: [],
    body: {
      email: "",
      category: "idea",
      diagnostics,
      screenshots: [],
      comment:
        "Could the sidebar remember which space I was reading when I quit?\n\nEvery morning it opens on Home and I click through to the same chat. Not urgent — it's the first thing I do every day, so it stands out.",
      annotations: []
    }
  },
  {
    id: "5e2b118d-84c6-4a39-b7d1-0f9c4e6a2b73",
    created_at: ago(50),
    status: "open",
    images: [home],
    body: {
      email: "",
      category: "general",
      diagnostics,
      screenshots: ["5e2b118d/0.jpg"],
      comment: "Nothing wrong — this is the screen I wanted when I asked for a home page. Keep it.",
      annotations: []
    }
  },
  {
    id: "9d7f6c11-3a24-4e88-8b05-7c1e5d2f4a96",
    created_at: ago(96),
    status: "resolved",
    images: [memory],
    body: {
      email: "tim@arden.computer",
      category: "bug",
      diagnostics: { ...diagnostics, appVersion: "0.9.3" },
      screenshots: ["9d7f6c11/0.jpg"],
      comment: "",
      annotations: [
        {
          screenshot: 0,
          comment: "The rail scrolls under the tab bar instead of stopping at it. The top row is half-cut all the way down.",
          region: { kind: "area", x: 0.02, y: 0.115, width: 0.203, height: 0.805 }
        }
      ]
    }
  }
]

const state = seed.map((report) => ({ ...report }))
const page = 3

export async function preview(query: string, method: string, body?: unknown): Promise<unknown> {
  await new Promise((resolve) => setTimeout(resolve, 180))
  const parameters = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query)
  if (method === "PATCH" && body && typeof body === "object" && ("trust" in body || "untrust" in body)) {
    const change = body as { trust?: { key: string; name: string; runsAgent?: boolean }; untrust?: string }
    const key = change.trust?.key ?? change.untrust ?? ""
    const name = change.trust?.name ?? null
    const runsAgent = change.trust?.runsAgent === true
    for (const report of state) if (report.signer?.key === key) report.signer = { key, name, runsAgent }
    return { key, name, runsAgent }
  }
  if (method === "PATCH") {
    const change = body as { id: string; status: "open" | "resolved" }
    const report = state.find((item) => item.id === change.id)
    if (!report) throw new InboxError("Report not found.", 404)
    report.status = change.status
    return { id: report.id, status: report.status }
  }
  if (method !== "GET") return {}
  if (parameters.has("downloads")) return { total: 124, week: 18 }
  const id = parameters.get("id")
  if (id) {
    const report = state.find((item) => item.id === id)
    if (!report) throw new InboxError("Report not found.", 404)
    return report
  }
  const status = parameters.get("status") ?? "open"
  const offset = Number(parameters.get("offset") ?? 0)
  const matching = state.filter((report) => status === "all" || report.status === status)
  return {
    reports: matching.slice(offset, offset + page).map(({ images: _images, ...report }) => report),
    hasMore: matching.length > offset + page
  }
}
