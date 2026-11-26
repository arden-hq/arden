import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "..")
const driveFile = path.join(root, ".local/drive.json")
const outDir = path.join(root, ".local/drive")
const refsFile = path.join(outDir, "refs.json")
const consoleFile = path.join(outDir, "console.json")

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

const writeJson = (file, value) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2))
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

const quietOutput = (command, ...args) => {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return ""
  }
}

const isOurDrivenApp = (pid) => {
  if (!isAlive(pid)) return false
  const command = quietOutput("ps", "-o", "command=", "-p", String(pid))
  const cwd = quietOutput("lsof", "-a", "-p", String(pid), "-d", "cwd", "-Fn")
    .split("\n")
    .find((line) => line.startsWith("n"))
    ?.slice(1)
  return command.includes("scripts/dev.mjs") && command.includes("--drive") && cwd === path.join(root, "apps/desktop")
}

const session = () => {
  const drive = readJson(driveFile, undefined)
  if (drive === undefined || !isAlive(drive.pid)) fail("No driven app. Start one: just app test --drive")
  return drive
}

const isMainPage = (target) => {
  if (target.type !== "page") return false
  const { pathname } = new URL(target.url)
  return pathname === "/" || pathname === "/index.html"
}

const mainPage = async (drive) => {
  for (let tries = 0; tries < 100; tries += 1) {
    const targets = await fetch(`http://127.0.0.1:${drive.port}/json/list`)
      .then((response) => response.json())
      .catch(() => [])
    const page = targets.find(isMainPage)
    if (page !== undefined) return page
    await sleep(200)
  }
  fail(`No main page on debug port ${drive.port}`)
}

const connect = async (drive) => {
  const page = await mainPage(drive)
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", reject, { once: true })
  })
  const pending = new Map()
  const listeners = new Map()
  let nextId = 0
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id !== undefined) {
      const waiter = pending.get(message.id)
      pending.delete(message.id)
      if (message.error !== undefined) waiter?.reject(new Error(`${message.error.message} ${message.error.data ?? ""}`))
      else waiter?.resolve(message.result)
      return
    }
    for (const listener of listeners.get(message.method) ?? []) listener(message.params)
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      nextId += 1
      pending.set(nextId, { resolve, reject })
      socket.send(JSON.stringify({ id: nextId, method, params }))
    })
  const on = (method, listener) => listeners.set(method, [...(listeners.get(method) ?? []), listener])
  await send("Emulation.setFocusEmulationEnabled", { enabled: true })
  return { send, on, page, close: () => socket.close() }
}

const evaluate = async (cdp, fn, ...args) => {
  const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", {
    expression: `(${fn})(...${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true
  })
  if (exceptionDetails !== undefined) fail(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

const pageInteractive = () => {
  const SELECTOR =
    'button, a[href], input, textarea, select, summary, [contenteditable="true"], [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="link"], [role="checkbox"], [role="switch"], [role="radio"], [tabindex]:not([tabindex="-1"])'
  const visible = (element) => {
    const rect = element.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return false
    if (element.closest('[aria-hidden="true"], [inert]') !== null) return false
    const style = getComputedStyle(element)
    return style.visibility !== "hidden" && style.display !== "none"
  }
  const nameOf = (element) =>
    (
      element.getAttribute("aria-label") ??
      element.getAttribute("data-tour-name") ??
      (element.innerText || element.getAttribute("placeholder") || element.getAttribute("title") || element.value || "")
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
  const roleOf = (element) => element.getAttribute("role") ?? element.tagName.toLowerCase()
  const elements = [...document.querySelectorAll(SELECTOR)].filter(visible)
  for (const element of document.querySelectorAll("[data-drive-ref]")) element.removeAttribute("data-drive-ref")
  return elements.map((element, index) => {
    const ref = `e${index + 1}`
    element.setAttribute("data-drive-ref", ref)
    return { ref, role: roleOf(element), name: nameOf(element) }
  })
}

const pageCenter = (query) => {
  const INTERACTIVE =
    'button, a[href], input, textarea, select, summary, [contenteditable="true"], [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="link"], [role="checkbox"], [role="switch"], [role="radio"], [tabindex]:not([tabindex="-1"])'
  const visible = (element) => {
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && element.closest('[aria-hidden="true"], [inert]') === null
  }
  const label = (element) =>
    (element.getAttribute("aria-label") ?? element.getAttribute("data-tour-name") ?? (element.innerText || element.getAttribute("placeholder") || element.tagName))
      .replace(/\s+/g, " ")
      .trim()
  const pick = () => {
    const byRef = query.ref === undefined ? null : document.querySelector(`[data-drive-ref="${query.ref}"]`)
    if (byRef !== null && visible(byRef)) return byRef
    const candidates = [...document.querySelectorAll(query.selector ?? INTERACTIVE)].filter(visible)
    if (query.name === undefined) return candidates[0]
    const wanted = query.name.toLowerCase()
    return (
      candidates.find((element) => label(element).toLowerCase() === wanted) ??
      candidates.find((element) => label(element).toLowerCase().startsWith(wanted)) ??
      candidates.find((element) => label(element).toLowerCase().includes(wanted))
    )
  }
  const element = pick()
  if (element === undefined) return undefined
  element.scrollIntoView({ block: "nearest", inline: "nearest" })
  const rect = element.getBoundingClientRect()
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, label: label(element).slice(0, 60) }
}

const target = (text) => {
  if (/^e\d+$/.test(text)) {
    const saved = readJson(refsFile, []).find((entry) => entry.ref === text)
    if (saved === undefined) fail(`No ref ${text}: run just drive tree`)
    return { ref: text, name: saved.name }
  }
  return { name: text }
}

const find = async (cdp, query, waitMs = 3000) => {
  for (let waited = 0; waited <= waitMs; waited += 100) {
    const center = await evaluate(cdp, pageCenter, query)
    if (center !== undefined) return center
    await sleep(100)
  }
  return undefined
}

const locate = async (cdp, query) => (await find(cdp, query)) ?? fail(`Nothing matches ${JSON.stringify(query)}`)

const mouse = async (cdp, { x, y }, clicks) => {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  if (clicks === 0) return
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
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
  "[": ["[", "BracketLeft", 219, "["],
  "]": ["]", "BracketRight", 221, "]"]
}

const parseKey = (combo) => {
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

const pressKey = async (cdp, combo) => {
  const { key, code, keyCode, text, modifiers } = parseKey(combo)
  const typed = text !== undefined && (modifiers & ~8) === 0 ? text : undefined
  const base = { key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
  await cdp.send("Input.dispatchKeyEvent", { ...base, type: typed === undefined ? "rawKeyDown" : "keyDown", text: typed })
  await cdp.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" })
}

const waitFor = async (cdp, fn, arg, what, waitMs = 3000) => {
  for (let waited = 0; waited <= waitMs; waited += 100) {
    const value = await evaluate(cdp, fn, arg)
    if (value) return value
    await sleep(100)
  }
  fail(`Timed out waiting for ${what}`)
}

const shotName = (name, fallback) => (name ?? `${fallback}-${new Date().toISOString().replace(/[:.]/g, "-")}`).replace(/[^\w.-]/g, "_")

const diagnostics = (drive) => {
  const access = readJson(path.join(drive.dataDir, "desktop-diagnostics.json"), undefined)
  if (access === undefined) fail(`No desktop-diagnostics.json in ${drive.dataDir}`)
  return (method, route) =>
    fetch(`http://127.0.0.1:${access.port}${route}`, {
      method,
      headers: { authorization: `Bearer ${access.capability}` }
    }).then((response) => response.json())
}

const withPage = (action) => async (args) => {
  const drive = session()
  const cdp = await connect(drive)
  try {
    await action(cdp, args, drive)
  } finally {
    cdp.close()
  }
}

const COMMANDS = {
  help: async () => console.log(`just drive ${Object.keys(COMMANDS).join(" | ")}`),
  status: async () => {
    const drive = readJson(driveFile, undefined)
    if (drive === undefined || !isAlive(drive.pid)) return console.log("not running")
    const page = await mainPage(drive)
    console.log(`running pid ${drive.pid} port ${drive.port} mode ${drive.mode} renderer ${drive.renderer} page ${page.url}\ncwd ${drive.cwd}\ndata ${drive.dataDir}`)
  },
  stop: async () => {
    const drive = readJson(driveFile, undefined)
    if (drive === undefined) return console.log("not running")
    if (!isOurDrivenApp(drive.pid)) {
      rmSync(driveFile, { force: true })
      return console.log(`cleared a stale .local/drive.json: pid ${drive.pid} is not this folder's driven app`)
    }
    process.kill(drive.pid, "SIGTERM")
    for (let waited = 0; isAlive(drive.pid) && waited < 45_000; waited += 250) await sleep(250)
    if (isAlive(drive.pid)) fail(`pid ${drive.pid} still running after 45s`)
    rmSync(driveFile, { force: true })
    console.log(`stopped pid ${drive.pid}`)
  },
  setup: withPage(async (cdp, _args, drive) => {
    if (drive.mode !== "test") fail("setup only runs on a throwaway profile: start the app with just app test --drive")
    await waitFor(cdp, () => (document.body?.innerText ?? "").trim().length > 0, undefined, "the page to show text", 120_000)
    await evaluate(
      cdp,
      (key) => localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), onboarding: "done" })),
      "arden.desktop.prefs"
    )
    await cdp.send("Page.reload")
    await sleep(500)
    await waitFor(cdp, () => document.querySelector("[data-space-key]") !== null, undefined, "the app after setup", 60_000)
    console.log("ready: past the welcome screens, no sign-in")
  }),
  go: withPage(async (cdp, [where, ...rest]) => {
    const name = rest.join(" ")
    switch (where) {
      case "main":
        await pressKey(cdp, "cmd+shift+h")
        return console.log("main")
      case "space": {
        const clicked = await locate(cdp, { selector: `button[data-space-key][data-tour-name="${name.replace(/"/g, '\\"')}" i]` })
        await mouse(cdp, clicked, 1)
        return console.log(`space ${clicked.label}`)
      }
      case "settings": {
        await pressKey(cdp, "cmd+,")
        if (name === "") return console.log("settings")
        const tab = await locate(cdp, { name, selector: '[role="tab"]' })
        await mouse(cdp, tab, 1)
        return console.log(`settings ${tab.label}`)
      }
      default:
        fail("Usage: just drive go main | space <name> | settings [page]")
    }
  }),
  run: withPage(async (cdp, words) => {
    const label = words.join(" ")
    const PALETTE = '[data-palette-kind="command"]'
    await pressKey(cdp, "cmd+k")
    await waitFor(cdp, (selector) => document.querySelector(`${selector} input`) !== null, PALETTE, "the ⌘K palette")
    await cdp.send("Input.insertText", { text: label })
    const option = await find(cdp, { selector: `${PALETTE} [role="option"]`, name: label })
    if (option === undefined) {
      await pressKey(cdp, "escape")
      fail(`No palette command "${label}"`)
    }
    await mouse(cdp, option, 1)
    console.log(`ran ${option.label}`)
  }),
  click: withPage(async (cdp, words) => {
    const found = await locate(cdp, target(words.join(" ")))
    await mouse(cdp, found, 1)
    console.log(`clicked ${found.label}`)
  }),
  hover: withPage(async (cdp, words) => {
    const found = await locate(cdp, target(words.join(" ")))
    await mouse(cdp, found, 0)
    console.log(`hovering ${found.label}`)
  }),
  type: withPage(async (cdp, words) => {
    await cdp.send("Input.insertText", { text: words.join(" ") })
    console.log(`typed ${words.join(" ").length} characters`)
  }),
  key: withPage(async (cdp, [combo]) => {
    if (combo === undefined) fail("Usage: just drive key cmd+k")
    await pressKey(cdp, combo)
    console.log(`pressed ${combo}`)
  }),
  tree: withPage(async (cdp) => {
    const entries = await evaluate(cdp, pageInteractive)
    writeJson(refsFile, entries)
    console.log(entries.map(({ ref, role, name }) => `${ref} ${role} ${JSON.stringify(name)}`).join("\n"))
  }),
  text: withPage(async (cdp) => {
    console.log(await evaluate(cdp, () => document.body.innerText))
  }),
  shot: withPage(async (cdp, [name]) => {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" })
    const file = path.join(outDir, `${shotName(name, "shot")}.png`)
    mkdirSync(outDir, { recursive: true })
    writeFileSync(file, Buffer.from(data, "base64"))
    console.log(file)
  }),
  film: withPage(async (cdp, [seconds, name]) => {
    const duration = Number(seconds)
    if (!(duration > 0)) fail("Usage: just drive film <seconds> [name]")
    const folder = path.join(outDir, shotName(name, "film"))
    rmSync(folder, { recursive: true, force: true })
    mkdirSync(folder, { recursive: true })
    const frames = []
    cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId })
      frames.push({ data, timestamp: metadata.timestamp })
    })
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 })
    await sleep(duration * 1000)
    await cdp.send("Page.stopScreencast")
    const start = frames[0]?.timestamp ?? 0
    for (const { data, timestamp } of frames) {
      const offset = String(Math.round((timestamp - start) * 1000)).padStart(6, "0")
      writeFileSync(path.join(folder, `${offset}ms.jpg`), Buffer.from(data, "base64"))
    }
    console.log(`${frames.length} frames in ${folder}`)
  }),
  measure: withPage(async (cdp, words) => {
    const rows = await evaluate(
      cdp,
      (selector) =>
        [...document.querySelectorAll(selector)].map((element) => {
          const rect = element.getBoundingClientRect()
          return {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            w: Math.round(rect.width),
            h: Math.round(rect.height),
            overflowX: element.scrollWidth - element.clientWidth,
            overflowY: element.scrollHeight - element.clientHeight
          }
        }),
      words.join(" ")
    )
    if (rows.length === 0) fail(`No match for ${words.join(" ")}`)
    console.log(
      rows
        .map(({ x, y, w, h, overflowX, overflowY }, index) => `${index + 1}. ${x},${y} ${w}x${h} overflow x ${overflowX} y ${overflowY}`)
        .join("\n")
    )
  }),
  theme: withPage(async (cdp, [theme]) => {
    if (theme !== "light" && theme !== "dark") fail("Usage: just drive theme light|dark")
    await evaluate(cdp, (value) => (document.documentElement.dataset.theme = value), theme)
    console.log(`theme ${theme}`)
  }),
  size: withPage(async (cdp, [size]) => {
    const match = /^(\d+)x(\d+)$/.exec(size ?? "")
    if (match === null) fail("Usage: just drive size <w>x<h>")
    const [width, height] = [Number(match[1]), Number(match[2])]
    const inner = await evaluate(
      cdp,
      async (w, h) => {
        window.resizeTo(w, h)
        await new Promise((resolve) => setTimeout(resolve, 300))
        return `${outerWidth}x${outerHeight}, page ${innerWidth}x${innerHeight}`
      },
      width,
      height
    )
    console.log(`window ${inner}`)
  }),
  console: withPage(async (cdp) => {
    const since = readJson(consoleFile, { last: 0 }).last
    const entries = []
    cdp.on("Runtime.consoleAPICalled", ({ type, args, timestamp }) =>
      entries.push({ level: type, text: args.map((arg) => arg.value ?? arg.description ?? "").join(" "), timestamp })
    )
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails, timestamp }) =>
      entries.push({ level: "error", text: exceptionDetails.exception?.description ?? exceptionDetails.text, timestamp })
    )
    cdp.on("Log.entryAdded", ({ entry }) => entries.push({ level: entry.level, text: entry.text, timestamp: entry.timestamp }))
    await cdp.send("Runtime.enable")
    await cdp.send("Log.enable")
    await sleep(300)
    const fresh = entries.filter(({ level, timestamp }) => timestamp > since && (level === "error" || level === "warning" || level === "warn"))
    writeJson(consoleFile, { last: Math.max(since, ...entries.map(({ timestamp }) => timestamp)) })
    console.log(fresh.length === 0 ? "no new errors or warnings" : fresh.map(({ level, text }) => `${level}: ${text}`).join("\n"))
  }),
  trace: async ([action]) => {
    const call = diagnostics(session())
    switch (action) {
      case "start": {
        const state = await call("POST", "/start")
        if (state.error !== undefined) fail(state.error)
        return console.log("recording")
      }
      case "stop": {
        const stopped = await call("POST", "/stop")
        if (stopped.error !== undefined) fail(stopped.error)
        const saved = await call("POST", "/export")
        if (saved.error !== undefined) fail(saved.error)
        return console.log(saved.path ?? JSON.stringify(saved))
      }
      default:
        fail("Usage: just drive trace start|stop")
    }
  },
  eval: withPage(async (cdp, words) => {
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", {
      expression: words.join(" "),
      awaitPromise: true,
      returnByValue: true
    })
    if (exceptionDetails !== undefined) fail(exceptionDetails.exception?.description ?? exceptionDetails.text)
    console.log(JSON.stringify(result.value ?? result.description ?? null))
  })
}

const [command = "help", ...args] = process.argv.slice(2)
const handler = COMMANDS[command]
if (handler === undefined) fail(`Unknown command ${command}. ${Object.keys(COMMANDS).join(", ")}`)
await handler(args)
