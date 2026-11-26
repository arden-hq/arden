import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"

import { DECLARATION } from "./css-token-values.mjs"

export const checkLateRules = ({ src, css, text, lineOf }) => {
const REVEAL_EXEMPT = [
  ["features/chat/components/inline-figures.css", "a chart's value labels belong to its marks"],
  ["features/chat/lib/visualization.css", "a chart's value labels belong to its marks"],
  [".arden-resize-handle", "an edge line drawn by a pseudo-element, which cannot carry an attribute"],
  [".computer-replay__strip", "the current frame goes from 40% to full: emphasis, not a reveal"]
]
for (const path of css) {
  const name = relative(src, path)
  const body = text(path)
  for (const match of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim()
    if (!/opacity:\s*1\b/.test(match[2])) continue
    if (!/:hover|:focus-within|:focus-visible/.test(selector)) continue
    if (REVEAL_EXEMPT.some(([where]) => name === where || selector.includes(where))) continue
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  a hover reveal is written by hand: mark the control data-reveal inside a data-reveal-scope (design/foundation.css).`
    )
    process.exitCode = 1
  }
}

for (const path of css) {
  const name = relative(src, path)
  const body = text(path)
  for (const match of body.matchAll(
    /calc\(var\(--(?:chat|report)-(?:turn|block|group|row)-gap\)\s*-\s*var\(--space-2\)\)/g
  )) {
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  a row is padded by a gap minus the 8px seam: give the row a gapBefore in the virtualizer instead.`
    )
    process.exitCode = 1
  }
}

for (const name of ["features/chat/chat.css", "components/ui/ask.css", "components/layout/transcript.css", "components/layout/message-content.css"]) {
  const body = text(join(src, name))
  for (const match of body.matchAll(/([^{}]+)\{/g)) {
    const selector = match[1]
    if (
      !selector.includes("[data-chat-role") ||
      !/(?:\+|:has\()/.test(selector) ||
      selector.includes(".chat-row")
    ) continue
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  role-only chat adjacency: use the shared boundary projection.`
    )
    process.exitCode = 1
  }
}

const SCRIM_ALLOWED = ["design/app.css", "features/onboarding/onboarding.css"]
for (const path of css) {
  const name = relative(src, path)
  if (SCRIM_ALLOWED.includes(name)) continue
  const body = text(path)
  for (const match of body.matchAll(/\.[\w-]*(?:scrim|backdrop)[\w-]*/g)) {
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  ${match[0]}: a second backdrop. Open a Dialog (components/ui/Dialog.tsx); the shared ModalScrim is the window's one dim.`
    )
    process.exitCode = 1
  }
}

const PLACEHOLDER_OWN = [
  [".inline-edit", "the in-place edit reads as the text it replaces"],
  ["[data-proposed]", "a proposed title is a draft, not an empty field"],
  ["visualization.css", "model-authored visualization HTML, not app fields"]
]
for (const path of css) {
  const name = relative(src, path)
  const body = text(path)
  for (const match of body.matchAll(/([^{}]*(?:::placeholder|\[data-placeholder\])[^{}]*)\{([^{}]*)\}/g)) {
    if (PLACEHOLDER_OWN.some(([part]) => name.endsWith(part) || match[1].includes(part))) continue
    const color = /(?:^|[;\s])color:\s*([^;]+)/.exec(match[2])
    if (color === null || color[1].trim() === DECLARATION.varPlaceholder) continue
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  ${match[1].trim().slice(0, 60)}: a placeholder colour of its own. Use var(--placeholder) (design/base.css).`
    )
    process.exitCode = 1
  }
}

}
