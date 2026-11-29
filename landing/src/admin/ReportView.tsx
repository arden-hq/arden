import { useState } from "react"
import type { Annotation, Detail, Region } from "./api"

interface Pinned extends Annotation {
  index: number
}

function placementOf(region: Region): { x: number; y: number; where: string } {
  if (region.kind === "point")
    return { x: region.x, y: region.y, where: `${region.x > .62 ? "left" : "right"}${region.y > .6 ? "-up" : ""}` }
  const above = region.y > .3
  return {
    x: region.x,
    y: above ? region.y : region.y + region.height,
    where: `${above ? "above" : "below"}${region.x > .72 ? "-end" : ""}`
  }
}

export function ReportView({ report }: { report: Detail }): React.JSX.Element {
  const [chosen, setChosen] = useState<number>()
  const [hovered, setHovered] = useState<number>()
  const [zoomed, setZoomed] = useState<number>()
  const active = hovered ?? chosen
  const annotations: Pinned[] = (report.body.annotations ?? []).map((note, index) => ({ ...note, index }))
  const loose = annotations.filter((note) => !report.images[note.screenshot] || !note.region)
  return <>
    {report.body.comment && <p className="inbox-message">{report.body.comment}</p>}
    {report.images.map((src, screenshot) => {
      const pinned = annotations.filter((note) => note.screenshot === screenshot && note.region)
      const zoom = zoomed === screenshot
      return <section className="inbox-capture" key={src} aria-label={`Screenshot ${screenshot + 1}`}>
        <div className="inbox-capture-head">
          <span>{report.images.length > 1 ? `Screenshot ${screenshot + 1} of ${report.images.length}` : ""}</span>
          <button className="arden-button" data-variant="ghost" data-size="sm" onClick={() => setZoomed(zoom ? undefined : screenshot)}>
            {zoom ? "Fit to width" : "Zoom in"}
          </button>
        </div>
        <div className="inbox-shot" data-zoom={zoom}>
          <div className="inbox-shot-frame">
            <img
              src={src}
              alt="The screen this report is about"
              referrerPolicy="no-referrer"
              onError={(event) => { event.currentTarget.alt = "This screenshot's link has expired. Refresh the inbox." }}
            />
            {pinned.map((note) => note.region && <button
              key={note.index}
              className={note.region.kind === "area" ? "inbox-marker inbox-marker-area" : "inbox-marker inbox-marker-point"}
              data-active={active === note.index}
              style={{
                left: `${note.region.x * 100}%`,
                top: `${note.region.y * 100}%`,
                ...(note.region.kind === "area" ? { width: `${note.region.width * 100}%`, height: `${note.region.height * 100}%` } : {})
              }}
              aria-label={`Comment ${note.index + 1}: ${note.comment || "no words, just this mark"}`}
              onMouseEnter={() => setHovered(note.index)}
              onMouseLeave={() => setHovered(undefined)}
              onFocus={() => setHovered(note.index)}
              onBlur={() => setHovered(undefined)}
              onClick={() => setChosen(chosen === note.index ? undefined : note.index)}
            ><span>{note.index + 1}</span></button>)}
            {pinned.map((note) => {
              const place = placementOf(note.region!)
              return <button
                key={`note-${note.index}`}
                className="inbox-note"
                data-active={active === note.index}
                data-place={place.where}
                style={{ left: `${place.x * 100}%`, top: `${place.y * 100}%` }}
                aria-label={`Comment ${note.index + 1}`}
                onMouseEnter={() => setHovered(note.index)}
                onMouseLeave={() => setHovered(undefined)}
                onFocus={() => setHovered(note.index)}
                onBlur={() => setHovered(undefined)}
                onClick={() => setChosen(chosen === note.index ? undefined : note.index)}
              >
                {note.comment || <span className="inbox-comment-empty">Marked this, without words</span>}
              </button>
            })}
          </div>
        </div>
      </section>
    })}
    {loose.length > 0 && <ol className="inbox-comments" aria-label="Comments without a mark">
      {loose.map((note) => <li key={note.index}>
        <div className="inbox-comment"><b>{note.index + 1}</b><span>{note.comment}</span></div>
      </li>)}
    </ol>}
  </>
}
