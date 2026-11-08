import { useState, type FormEvent } from "react"
import { request, type Signer } from "./api"

const shortKey = (key: string): string => `${key.slice(0, 8)}…${key.slice(-6)}`

export function TrustKey({ signer, onChange }: { signer: Signer; onChange: (next: Signer) => void }): React.JSX.Element {
  const [naming, setNaming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  async function save(change: { trust: { key: string; name: string; runsAgent: boolean } } | { untrust: string }): Promise<void> {
    setSaving(true); setError("")
    try {
      const next = await request("", "PATCH", change) as Signer
      onChange({ key: signer.key, name: next.name, runsAgent: next.runsAgent })
      setNaming(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t save. Try again.")
    } finally {
      setSaving(false)
    }
  }
  function trust(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get("name") ?? "").trim()
    if (name) void save({ trust: { key: signer.key, name, runsAgent: form.get("runsAgent") === "on" } })
  }
  return <div className="inbox-trust">
    <span className="inbox-trust-key">Signed with <code>{shortKey(signer.key)}</code>{signer.name && <>, trusted as {signer.name}{signer.runsAgent && ", runs the bug agent"}</>}</span>
    {signer.name
      ? <button className="arden-button" data-variant="ghost" data-size="sm" disabled={saving} onClick={() => void save({ untrust: signer.key })}>Stop trusting</button>
      : naming
        ? <form onSubmit={trust}>
            <input className="arden-field" name="name" placeholder="Name" maxLength={40} required autoFocus aria-label="Name for this key" />
            <label className="inbox-trust-agent"><input type="checkbox" name="runsAgent" />Runs the bug agent</label>
            <button className="arden-button" data-variant="primary" data-size="sm" disabled={saving}>{saving ? "Saving…" : "Trust"}</button>
            <button type="button" className="arden-button" data-variant="ghost" data-size="sm" onClick={() => setNaming(false)}>Cancel</button>
          </form>
        : <button className="arden-button" data-variant="ghost" data-size="sm" onClick={() => setNaming(true)}>Trust this key</button>}
    {error && <p role="alert" className="inbox-error">{error}</p>}
  </div>
}
