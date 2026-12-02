import type { AsideChannel, AsideTranscriptLine } from "@arden-hq/protocol/aside"
import { currentMillis } from "../runtime/clock.js"

export interface TranscriptEntry {
  readonly seq: number
  readonly atMs: number
  readonly channel: AsideChannel
  readonly text: string
}

export interface WindowMark {
  readonly seq: number
  readonly atMs: number
  readonly label: string
}

export interface TranscriptDelta {
  readonly text: string
  readonly entrySeq: number
  readonly windowSeq: number
}

const ECHO_WINDOW_MS = 6_000
const ECHO_MIN_WORDS = 3
const ECHO_OVERLAP_RATIO = 0.65
const MAX_STORED_ENTRIES = 600
const MAX_STORED_WINDOWS = 60
const DEFAULT_UTTERANCE_KEY = "default"

function normalizeWords(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0)
}

export function isEchoOfThem(
  meText: string,
  atMs: number,
  recentThem: readonly TranscriptEntry[]
): boolean {
  const meWords = normalizeWords(meText)
  if (meWords.length < ECHO_MIN_WORDS) return false

  const themWords = new Set<string>()
  const themBigrams = new Set<string>()
  for (let i = recentThem.length - 1; i >= 0; i--) {
    const entry = recentThem[i]
    if (entry === undefined) continue
    if (atMs - entry.atMs > ECHO_WINDOW_MS) break
    const words = normalizeWords(entry.text)
    for (let j = 0; j < words.length; j++) {
      const w = words[j]
      if (w !== undefined) themWords.add(w)
      const next = words[j + 1]
      if (w !== undefined && next !== undefined) themBigrams.add(`${w} ${next}`)
    }
  }
  if (themWords.size === 0) return false

  let matchedWords = 0
  for (const w of meWords) {
    if (themWords.has(w)) matchedWords += 1
  }
  const wordRatio = matchedWords / meWords.length
  if (wordRatio < ECHO_OVERLAP_RATIO) return false

  if (meWords.length >= 4) {
    let matchedBigrams = 0
    for (let j = 0; j < meWords.length - 1; j++) {
      if (themBigrams.has(`${meWords[j]} ${meWords[j + 1]}`)) matchedBigrams += 1
    }
    return matchedBigrams / (meWords.length - 1) >= 0.5
  }
  return true
}

function formatOffset(offsetMs: number): string {
  const totalSec = Math.max(0, Math.floor(offsetMs / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
}

export class TranscriptBuffer {
  private readonly startedAtMs: number
  private readonly entries: TranscriptEntry[] = []
  private readonly themEntries: TranscriptEntry[] = []
  private readonly windows: WindowMark[] = []
  private readonly partials: Record<AsideChannel, Map<string, { atMs: number; text: string }>> = {
    me: new Map(),
    them: new Map()
  }
  private meCount = 0
  private themCount = 0
  private droppedEchoes = 0
  private lastWindowLabel: string | undefined
  private nextEntrySeq = 0
  private nextWindowSeq = 0
  private cursorEntrySeq = 0
  private cursorWindowSeq = 0

  constructor(startedAtMs: number = currentMillis()) {
    this.startedAtMs = startedAtMs
  }

  get startedAt(): number {
    return this.startedAtMs
  }

  get meLines(): number {
    return this.meCount
  }

  get themLines(): number {
    return this.themCount
  }

  get totalLines(): number {
    return this.entries.length + this.partials.me.size + this.partials.them.size
  }

  get echoDrops(): number {
    return this.droppedEchoes
  }

  hasPartials(channel?: AsideChannel): boolean {
    if (channel !== undefined) return this.partials[channel].size > 0
    return this.partials.me.size > 0 || this.partials.them.size > 0
  }

  recordWindow(
    appName: string | undefined,
    windowTitle: string | undefined,
    atMs: number = currentMillis()
  ): void {
    const app = appName?.trim() ?? ""
    const title = windowTitle?.trim() ?? ""
    if (app === "" && title === "") return
    const label = title === "" || title === app ? app : `${app} — ${title}`
    if (label === this.lastWindowLabel) return
    this.lastWindowLabel = label
    this.nextWindowSeq += 1
    this.windows.push({ seq: this.nextWindowSeq, atMs, label })
    if (this.windows.length > MAX_STORED_WINDOWS) {
      this.windows.shift()
    }
  }

  appendDelta(
    channel: AsideChannel,
    delta: string,
    atMs: number = currentMillis(),
    utteranceKey: string = DEFAULT_UTTERANCE_KEY
  ): void {
    if (delta.length === 0) return
    const map = this.partials[channel]
    const current = map.get(utteranceKey)
    if (current === undefined) {
      map.set(utteranceKey, { atMs, text: delta })
    } else {
      current.text += delta
    }
  }

  commitFinal(
    channel: AsideChannel,
    transcript: string | undefined,
    atMs: number = currentMillis(),
    utteranceKey: string = DEFAULT_UTTERANCE_KEY
  ): boolean {
    const map = this.partials[channel]
    const partial = map.get(utteranceKey)
    map.delete(utteranceKey)
    const raw = (transcript ?? partial?.text ?? "").trim()
    if (raw === "") return false

    const stamp = partial?.atMs ?? atMs
    if (channel === "me" && isEchoOfThem(raw, stamp, this.themEntries)) {
      this.droppedEchoes += 1
      return false
    }

    this.nextEntrySeq += 1
    const entry: TranscriptEntry = { seq: this.nextEntrySeq, atMs: stamp, channel, text: raw }
    this.entries.push(entry)
    if (channel === "me") {
      this.meCount += 1
    } else {
      this.themCount += 1
      this.themEntries.push(entry)
      if (this.themEntries.length > 120) this.themEntries.shift()
    }
    if (this.entries.length > MAX_STORED_ENTRIES) {
      this.entries.shift()
    }
    return true
  }

  flushPartials(
    channel: AsideChannel,
    keyPrefix?: string,
    atMs: number = currentMillis()
  ): boolean {
    const map = this.partials[channel]
    const keys = [...map.keys()].filter(
      (key) => keyPrefix === undefined || key.startsWith(keyPrefix)
    )
    let committed = false
    for (const key of keys) {
      if (this.commitFinal(channel, undefined, atMs, key)) {
        committed = true
      }
    }
    return committed
  }

  peekDelta(options: { readonly maxChars?: number } = {}): TranscriptDelta {
    const maxChars = options.maxChars ?? 24_000
    const combined: Array<{ readonly atMs: number; readonly line: string }> = []
    let latestEntrySeq = this.cursorEntrySeq
    let latestWindowSeq = this.cursorWindowSeq

    for (const entry of this.entries) {
      if (entry.seq <= this.cursorEntrySeq) continue
      if (entry.seq > latestEntrySeq) latestEntrySeq = entry.seq
      const who = entry.channel === "me" ? "Me" : "Them"
      combined.push({
        atMs: entry.atMs,
        line: `[${formatOffset(entry.atMs - this.startedAtMs)}] ${who}: ${entry.text}`
      })
    }
    for (const channel of ["me", "them"] as const) {
      for (const partial of this.partials[channel].values()) {
        const text = partial.text.trim()
        if (text === "") continue
        if (channel === "me" && isEchoOfThem(text, partial.atMs, this.themEntries)) continue
        const who = channel === "me" ? "Me" : "Them"
        combined.push({
          atMs: partial.atMs,
          line: `[${formatOffset(partial.atMs - this.startedAtMs)}] ${who}: ${text}`
        })
      }
    }
    for (const win of this.windows) {
      if (win.seq <= this.cursorWindowSeq) continue
      if (win.seq > latestWindowSeq) latestWindowSeq = win.seq
      combined.push({
        atMs: win.atMs,
        line: `[${formatOffset(win.atMs - this.startedAtMs)} Window: ${win.label}]`
      })
    }

    combined.sort((a, b) => a.atMs - b.atMs)
    const joined = combined.map((item) => item.line).join("\n")
    const text = joined.length <= maxChars ? joined : joined.slice(joined.length - maxChars)
    return { text, entrySeq: latestEntrySeq, windowSeq: latestWindowSeq }
  }

  advanceCursor(entrySeq: number, windowSeq: number): void {
    if (entrySeq > this.cursorEntrySeq) this.cursorEntrySeq = entrySeq
    if (windowSeq > this.cursorWindowSeq) this.cursorWindowSeq = windowSeq
  }

  snapshotLines(limit = 40): readonly AsideTranscriptLine[] {
    const rows: AsideTranscriptLine[] = []
    const start = Math.max(0, this.entries.length - limit)
    for (let i = start; i < this.entries.length; i++) {
      const entry = this.entries[i]
      if (entry === undefined) continue
      rows.push({
        seq: entry.seq,
        at_ms: entry.atMs,
        channel: entry.channel,
        text: entry.text,
        partial: false
      })
    }
    let partialSeq = this.nextEntrySeq + 1
    for (const channel of ["me", "them"] as const) {
      for (const partial of this.partials[channel].values()) {
        const text = partial.text.trim()
        if (text === "") continue
        if (channel === "me" && isEchoOfThem(text, partial.atMs, this.themEntries)) continue
        rows.push({
          seq: partialSeq,
          at_ms: partial.atMs,
          channel,
          text,
          partial: true
        })
        partialSeq += 1
      }
    }
    rows.sort((a, b) => a.at_ms - b.at_ms || a.seq - b.seq)
    return rows.length <= limit ? rows : rows.slice(rows.length - limit)
  }

  render(options: { readonly maxChars?: number } = {}): string {
    const maxChars = options.maxChars ?? 24_000
    const combined: Array<{ readonly atMs: number; readonly line: string }> = []

    for (const entry of this.entries) {
      const who = entry.channel === "me" ? "Me" : "Them"
      combined.push({
        atMs: entry.atMs,
        line: `[${formatOffset(entry.atMs - this.startedAtMs)}] ${who}: ${entry.text}`
      })
    }
    for (const channel of ["me", "them"] as const) {
      for (const partial of this.partials[channel].values()) {
        const text = partial.text.trim()
        if (text === "") continue
        if (channel === "me" && isEchoOfThem(text, partial.atMs, this.themEntries)) continue
        const who = channel === "me" ? "Me" : "Them"
        combined.push({
          atMs: partial.atMs,
          line: `[${formatOffset(partial.atMs - this.startedAtMs)}] ${who}: ${text}`
        })
      }
    }
    for (const win of this.windows) {
      combined.push({
        atMs: win.atMs,
        line: `[${formatOffset(win.atMs - this.startedAtMs)} Window: ${win.label}]`
      })
    }

    combined.sort((a, b) => a.atMs - b.atMs)
    const lines = combined.map((item) => item.line)
    const joined = lines.join("\n")
    if (joined.length <= maxChars) return joined
    return joined.slice(joined.length - maxChars)
  }
}
