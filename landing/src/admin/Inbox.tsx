import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { InboxError, isReport, record, request, strings, type Detail, type Report, type Signer } from "./api"
import { ArrowLeft, Check, ChevronRight, Mail, PanelLeft, Refresh } from "./icons"
import { ReportView } from "./ReportView"
import { TrustKey } from "./TrustKey"
import "@fontsource-variable/geist"
import "./inbox.css"

type Access = "checking" | "signed-out" | "signed-in"
type Filter = "open" | "resolved" | "all"

const diagnosticLabels: Record<string, string> = {
  appVersion: "App version",
  electron: "Electron",
  platform: "Platform",
  architecture: "Architecture",
  osVersion: "OS version"
}
const filters: { value: Filter; label: string }[] = [
  { value: "open", label: "New" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" }
]
const minute = 60_000
function when(value: string): string {
  const stamp = new Date(value)
  const gap = Date.now() - stamp.getTime()
  if (gap < minute) return "just now"
  if (gap < 60 * minute) return `${Math.floor(gap / minute)}m ago`
  if (gap < 24 * 60 * minute) return `${Math.floor(gap / (60 * minute))}h ago`
  if (gap < 7 * 24 * 60 * minute) return `${Math.floor(gap / (24 * 60 * minute))}d ago`
  return stamp.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}
function exactly(value: string): string {
  return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
}
const message = (error: unknown): string => (error instanceof Error ? error.message : "Something went wrong. Try again.")
const sender = (report: Report): string => report.signer?.name ?? (report.body.email || "Anonymous")
function summarize(report: Report): string {
  return report.body.comment.trim() || (report.body.annotations ?? []).map((note) => note.comment).filter(Boolean).join(" · ")
}

export default function Inbox(): React.JSX.Element {
  const [access, setAccess] = useState<Access>("checking")
  const [reports, setReports] = useState<Report[]>([])
  const [filter, setFilter] = useState<Filter>("open")
  const [selected, setSelected] = useState<string>()
  const [detail, setDetail] = useState<Detail>()
  const [error, setError] = useState("")
  const [detailError, setDetailError] = useState("")
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [downloads, setDownloads] = useState<{ total: number; week: number }>()
  const [rail, setRail] = useState(() => localStorage.getItem("arden.inbox.rail") !== "hidden")
  const generation = useRef(0)
  const detailGeneration = useRef(0)
  useEffect(() => { localStorage.setItem("arden.inbox.rail", rail ? "shown" : "hidden") }, [rail])
  useEffect(() => { document.title = "Feedback · Arden" }, [])
  const expire = useCallback((cause: unknown) => {
    if (cause instanceof InboxError && cause.status === 401) {
      setAccess("signed-out"); setReports([]); setDetail(undefined); setSelected(undefined)
    }
  }, [])
  const load = useCallback(async (offset = 0) => {
    const current = ++generation.current
    setLoading(true); setError("")
    try {
      const value = await request(`?status=${filter}&offset=${offset}`)
      if (!record(value) || !Array.isArray(value.reports) || !value.reports.every(isReport) || typeof value.hasMore !== "boolean") throw Error("Unexpected report data.")
      if (current !== generation.current) return
      const rows = value.reports
      setReports((before) => offset ? [...before, ...rows] : rows)
      setHasMore(value.hasMore); setAccess("signed-in"); setRefresh((value) => value + 1)
      if (!offset) setSelected((before) => rows.some((row) => row.id === before) ? before : rows[0]?.id)
      if (!offset) void request("?downloads").then((counts) => {
        if (record(counts) && typeof counts.total === "number" && typeof counts.week === "number") setDownloads({ total: counts.total, week: counts.week })
      }).catch(() => {})
    } catch (cause) { if (current === generation.current) { expire(cause); setError(message(cause)) } }
    finally { if (current === generation.current) setLoading(false) }
  }, [filter, expire])
  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1))
    const accessToken = fragment.get("access_token")
    const refreshToken = fragment.get("refresh_token")
    if (accessToken && refreshToken) {
      history.replaceState({}, "", window.location.pathname)
      void request("", "POST", { action: "session", accessToken, refreshToken }).then(() => load()).catch((cause) => { setAccess("signed-out"); setError(message(cause)) })
    } else {
      if (fragment.has("error")) { history.replaceState({}, "", window.location.pathname); setAccess("signed-out"); setError("This sign-in link has expired. Request a new one.") }
      else void load()
    }
    return () => { generation.current++ }
  }, [load])
  useEffect(() => {
    const current = ++detailGeneration.current
    setDetail(undefined); setDetailError("")
    if (!selected) return
    void request(`?id=${selected}`).then((value) => {
      if (!isReport(value) || !record(value) || !strings(value.images)) throw Error("Unexpected report data.")
      if (current === detailGeneration.current) setDetail({ ...value, images: value.images })
    }).catch((cause) => { if (current === detailGeneration.current) { expire(cause); setDetailError(message(cause)) } })
    return () => { detailGeneration.current++ }
  }, [selected, expire, refresh])
  async function login(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault(); setSaving(true); setError("")
    const email = new FormData(event.currentTarget).get("email")
    try { await request("", "POST", { action: "email", email }); setEmailSent(true) }
    catch (cause) { setError(message(cause)) }
    finally { setSaving(false) }
  }
  async function update(): Promise<void> {
    if (!detail) return
    setSaving(true); setDetailError("")
    const status = detail.status === "open" ? "resolved" : "open"
    const listVersion = generation.current
    const detailVersion = detailGeneration.current
    try {
      await request("", "PATCH", { id: detail.id, status })
      if (listVersion !== generation.current) return
      if (detailVersion === detailGeneration.current) setDetail({ ...detail, status })
      setReports((rows) => rows.map((row) => row.id === detail.id ? { ...row, status } : row))
      if (filter !== "all") await load()
    } catch (cause) {
      if (listVersion === generation.current) {
        expire(cause)
        if (detailVersion === detailGeneration.current) setDetailError(message(cause))
      }
    }
    finally { setSaving(false) }
  }
  function trusted(next: Signer): void {
    const apply = <T extends Report>(report: T): T => report.signer?.key === next.key ? { ...report, signer: next } : report
    setDetail((value) => value && apply(value))
    setReports((rows) => rows.map(apply))
  }
  async function logout(): Promise<void> {
    try { await request("", "DELETE", {}); generation.current++; setAccess("signed-out"); setReports([]); setSelected(undefined); setDetail(undefined); setError("") }
    catch (cause) { setError(message(cause)) }
  }
  return <div className="inbox-app">
    <header className="inbox-header">
      {access === "signed-in" && <button className="arden-icon-button" aria-label={rail ? "Hide the list" : "Show the list"} aria-pressed={!rail} onClick={() => setRail(!rail)}><PanelLeft size={15} /></button>}
      <a className="inbox-brand" href="/">arden<span>Feedback</span></a>
      {access === "signed-in" && <button className="arden-button" data-variant="ghost" data-size="sm" onClick={() => void logout()}>Sign out</button>}
    </header>
    {access !== "signed-in" ? <main className="inbox-sign-in">
      <h1>{access === "checking" ? "Opening your inbox…" : "Your feedback inbox"}</h1>
      {access === "signed-out" && <>
        <p>{emailSent ? "Check your email for a sign-in link." : "Sign in with your owner email."}</p>
        <form onSubmit={(event) => void login(event)}>
          <input className="arden-field" id="owner-email" name="email" type="email" autoComplete="email" placeholder="you@example.com" required autoFocus aria-label="Email" />
          <button className="arden-button" data-variant="primary" disabled={saving}>{saving ? "Sending…" : emailSent ? "Send another link" : "Email me a sign-in link"}</button>
        </form>
      </>}
      {error && <p role="alert" className="inbox-error">{error}</p>}
    </main> : <main className={`inbox-workspace ${selected ? "has-selection" : ""}`} data-rail={rail ? "shown" : "hidden"}>
      <section className="inbox-list" aria-label="Reports">
        <div className="inbox-list-head">
          <h1>Inbox</h1>
          {downloads && <span className="inbox-downloads">{downloads.total.toLocaleString()} downloads · {downloads.week.toLocaleString()} this week</span>}
          <button className="arden-icon-button" aria-label={loading ? "Refreshing" : "Refresh"} disabled={loading} onClick={() => void load()}><Refresh size={15} /></button>
        </div>
        <nav className="inbox-filters" aria-label="Report status">
          {filters.map(({ value, label }) => <button key={value} aria-pressed={filter === value} onClick={() => { setFilter(value); setSelected(undefined) }}>{label}</button>)}
        </nav>
        {error && <p role="alert" className="inbox-error">{error}</p>}
        <div className="inbox-rows">
          {reports.map((report) => {
            const excerpt = summarize(report)
            return <button className="inbox-row" key={report.id} aria-current={report.id === selected} onClick={() => setSelected(report.id)}>
              <span className={excerpt ? "inbox-row-text" : "inbox-row-text inbox-row-empty"}>{excerpt || "A screenshot, with no words"}</span>
              <span className="inbox-row-meta">
                <span>{sender(report)}</span>
                <time dateTime={report.created_at}>· {when(report.created_at)}</time>
                {filter === "all" && report.status === "resolved" && <span>· Resolved</span>}
              </span>
            </button>
          })}
          {!reports.length && !loading && !error && <div className="inbox-empty">
            <Mail size={22} />
            <h2>{filter === "open" ? "All caught up" : "Nothing here"}</h2>
            <p>{filter === "open" ? "New feedback lands here." : "No report matches this view."}</p>
          </div>}
          {hasMore && <button className="arden-button inbox-more" data-size="sm" disabled={loading} onClick={() => void load(reports.length)}>Load more</button>}
        </div>
      </section>
      <section className="inbox-detail" aria-label="Report" aria-busy={Boolean(selected && !detail && !detailError)}>
        {detailError && <p role="alert" className="inbox-error">{detailError}</p>}
        {detail ? <article className="inbox-report">
          <div className="inbox-report-head">
            <div>
              <button className="arden-button inbox-back" data-variant="ghost" data-size="sm" onClick={() => setSelected(undefined)}><ArrowLeft size={15} />Inbox</button>
              <p>{sender(detail)} · {exactly(detail.created_at)}</p>
            </div>
            <button className="arden-button" data-variant={detail.status === "open" ? "primary" : "ghost"} data-size="sm" disabled={saving} onClick={() => void update()}>
              {detail.status === "open" && <Check size={15} />}
              {saving ? "Saving…" : detail.status === "open" ? "Resolve" : "Reopen"}
            </button>
          </div>
          {detail.signer && <TrustKey signer={detail.signer} onChange={trusted} />}
          <ReportView key={detail.id} report={detail} />
          <details className="inbox-context">
            <summary><ChevronRight size={13} />Technical details</summary>
            <dl>
              {Object.entries(detail.body.diagnostics ?? {}).map(([key, value]) => <div key={key} style={{ display: "contents" }}>
                <dt>{diagnosticLabels[key] ?? key}</dt><dd>{value}</dd>
              </div>)}
              <dt>Reply to</dt>
              <dd>{detail.body.email ? <a href={`mailto:${encodeURIComponent(detail.body.email)}`}>{detail.body.email}</a> : "No address — this was sent anonymously"}</dd>
              <dt>Report</dt>
              <dd>{detail.id}</dd>
            </dl>
          </details>
        </article> : !detailError && <div className="inbox-empty">
          <h2>{selected ? "Opening…" : "Pick a report"}</h2>
          <p>{selected ? "" : "It opens here, with its screenshots."}</p>
        </div>}
      </section>
    </main>}
  </div>
}
