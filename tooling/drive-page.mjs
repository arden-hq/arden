export const pageControls = (query) => {
  const interactive =
    'button, a[href], input, textarea, select, summary, [contenteditable="true"], [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="link"], [role="checkbox"], [role="switch"], [role="radio"], [tabindex]:not([tabindex="-1"])'
  const visible = (element) => {
    const rect = element.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return false
    if (element.closest('[aria-hidden="true"], [inert]') !== null) return false
    const style = getComputedStyle(element)
    const hiddenValue = "hidden"
    const noneValue = "none"
    return style.visibility !== hiddenValue && style.display !== noneValue
  }
  const normalize = (text) => text.replace(/\s+/g, " ").trim()
  const nameOf = (element) => {
    const labelledBy = element.getAttribute("aria-labelledby")
    const references = labelledBy === null ? [] : normalize(labelledBy).split(" ")
    const referencedName = normalize(references.map((id) => document.getElementById(id)?.textContent ?? "").join(" "))
    if (referencedName) return referencedName
    const nativeName = normalize(Array.from(element.labels ?? [], (label) => label.textContent).join(" "))
    return normalize(
      element.getAttribute("aria-label") ??
      element.getAttribute("data-tour-name") ??
      (nativeName || element.innerText || element.getAttribute("placeholder") || element.getAttribute("title") || element.value || "")
    )
  }
  const roleOf = (element) => element.getAttribute("role") ?? element.tagName.toLowerCase()
  if (query === undefined) {
    const elements = [...document.querySelectorAll(interactive)].filter(visible)
    for (const element of document.querySelectorAll("[data-drive-ref]")) element.removeAttribute("data-drive-ref")
    return elements.map((element, index) => {
      const ref = `e${index + 1}`
      element.setAttribute("data-drive-ref", ref)
      return { ref, role: roleOf(element), name: nameOf(element).slice(0, 80) }
    })
  }
  const pick = () => {
    const byRef = query.ref === undefined ? null : document.querySelector(`[data-drive-ref="${query.ref}"]`)
    if (byRef !== null && visible(byRef)) return byRef
    const candidates = [...document.querySelectorAll(query.selector ?? interactive)].filter(visible)
    if (query.name === undefined) return candidates[0]
    const wanted = query.name.toLowerCase()
    const named = candidates.map((element) => ({ element, name: (nameOf(element) || element.tagName).toLowerCase() }))
    return (
      named.find(({ name }) => name === wanted) ??
      named.find(({ name }) => name.startsWith(wanted)) ??
      named.find(({ name }) => name.includes(wanted))
    )?.element
  }
  const element = pick()
  if (element === undefined) return undefined
  element.scrollIntoView({ block: "nearest", inline: "nearest" })
  const rect = element.getBoundingClientRect()
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, label: (nameOf(element) || element.tagName).slice(0, 60) }
}


const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const MODIFIERS = { alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, meta: 4, shift: 8 }
const NAMED_KEYS = {
  enter: ["Enter", "Enter", 13, "\r"],
  return: ["Enter", "Enter", 13, "\r"],
  escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27],
  tab: ["Tab", "Tab", 9],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  space: [" ", "Space", 32, " "],
  up: ["ArrowUp", "ArrowUp", 38],
  down: ["ArrowDown", "ArrowDown", 40],
  left: ["ArrowLeft", "ArrowLeft", 37],
  right: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  ",": [",", "Comma", 188, ","],
  ".": [".", "Period", 190, "."],
  "/": ["/", "Slash", 191, "/"],
  "`": ["`", "Backquote", 192, "`"],
  "[": ["[", "BracketLeft", 219, "["],
  "]": ["]", "BracketRight", 221, "]"]
}

export const parseKey = (combo) => {
  const parts = combo.split("+")
  const last = parts.pop() ?? ""
  const modifiers = parts.reduce((sum, part) => {
    const bit = MODIFIERS[part.toLowerCase()]
    if (bit === undefined) fail(`Unknown modifier ${part}`)
    return sum | bit
  }, 0)
  const named = NAMED_KEYS[last.toLowerCase()]
  if (named !== undefined) {
    const [key, code, keyCode, text] = named
    return { key, code, keyCode, text, modifiers }
  }
  if (last.length !== 1) fail(`Unknown key ${last}`)
  const upper = last.toUpperCase()
  const code = /\d/.test(last) ? `Digit${last}` : `Key${upper}`
  return { key: modifiers & 8 ? upper : last.toLowerCase(), code, keyCode: upper.charCodeAt(0), text: last, modifiers }
}
