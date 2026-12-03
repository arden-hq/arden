import { describe, expect, test } from "bun:test"
import { buildStaticHtmlSnapshot, STATIC_SNAPSHOT_CSP } from "../src/features/chat/lib/staticSnapshot"

describe("buildStaticHtmlSnapshot", () => {
  test("strips scripts, event handlers, and dangerous URLs while enforcing strict CSP", () => {
    const raw = [
      "<!doctype html><html><head><title>Report</title>",
      '<meta http-equiv="Content-Security-Policy" content="default-src *">',
      "<style>body { color: #111; }</style>",
      "</head><body>",
      '<script>alert("xss")</script>',
      '<div onclick="evil()" onmouseover=\'bad()\' data-safe="ok">Hello</div>',
      '<a href="javascript:alert(1)">Bad link</a>',
      '<img src="vbscript:msgbox(1)" onerror="hack()">',
      '<iframe src="https://evil.example"></iframe>',
      "</body></html>"
    ].join("")

    const snapshot = buildStaticHtmlSnapshot(raw)

    expect(snapshot).toContain(STATIC_SNAPSHOT_CSP)
    expect(snapshot).not.toContain("default-src *")
    expect(snapshot).not.toContain("<script")
    expect(snapshot).not.toContain("alert(")
    expect(snapshot).not.toContain("onclick=")
    expect(snapshot).not.toContain("onmouseover=")
    expect(snapshot).not.toContain("onerror=")
    expect(snapshot).not.toContain("javascript:")
    expect(snapshot).not.toContain("vbscript:")
    expect(snapshot).not.toContain("<iframe")
    expect(snapshot).toContain('data-safe="ok"')
    expect(snapshot).toContain("<style>body { color: #111; }</style>")
  })

  test("wraps HTML fragments in a complete document with strict CSP", () => {
    const snapshot = buildStaticHtmlSnapshot("<main><h1>Chart</h1></main>")
    expect(snapshot).toContain("<!doctype html>")
    expect(snapshot).toContain(STATIC_SNAPSHOT_CSP)
    expect(snapshot).toContain("<main><h1>Chart</h1></main>")
  })
})
