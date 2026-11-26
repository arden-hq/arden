import { execFileSync, spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pageControls, parseKey } from "./drive-page.mjs"
import { parseJson, readJsonFileSync, responseJson } from "./json-edge.mjs"
import { CDP_TARGET_TYPE } from "./cdp-values.mjs"
import { ERRNO, URL_PATH } from "./node-values.mjs"
import { DESTINATION_KIND, DRIVE_RENDERER, SESSION_NAME } from "./drive-values.mjs"

export const root = path.resolve(import.meta.dirname, "..")
export const appsDir = path.join(root, ".local/drive-apps")
export const touchDir = path.join(root, ".local/drive-touch")
export const outDir = path.join(root, ".local/drive")
let activePid
export const setActivePid = (pid) => {
  activePid = pid
}
export const refsFile = () => path.join(outDir, String(activePid), "refs.json")
export const consoleFile = () => path.join(outDir, String(activePid), "console.json")

export const fail = (message) => {
  console.error(message)
  process.exit(1)
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const readJson = (file, fallback) => {
  try {
    return readJsonFileSync(file)
  } catch {
    return fallback
  }
}

export const writeJson = (file, value) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2))
}

export const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === ERRNO.eperm
  }
}

export const quietOutput = (command, ...args) => {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return ""
  }
}

export const isOurDrivenApp = (pid) => {
  if (!isAlive(pid)) return false
  const command = quietOutput("ps", "-o", "command=", "-p", String(pid))
  const cwd = quietOutput("lsof", "-a", "-p", String(pid), "-d", "cwd", "-Fn")
    .split("\n")
    .find((line) => line.startsWith("n"))
    ?.slice(1)
  return command.includes("scripts/dev.mjs") && command.includes("--drive") && cwd === path.join(root, "apps/desktop")
}

let wantedPid
export const setWantedPid = (pid) => {
  wantedPid = pid
}

export const appFile = (pid) => path.join(appsDir, `${pid}.json`)

export const portBelongs = (drive) => {
  const listeners = quietOutput("lsof", "-nP", `-iTCP:${drive.port}`, "-sTCP:LISTEN", "-t")
    .split("\n")
    .filter((line) => line !== "")
  return listeners.some((listener) => {
    let pid = Number(listener)
    for (let hops = 0; hops < 12 && pid > 1; hops += 1) {
      if (pid === drive.pid) return true
      pid = Number(quietOutput("ps", "-o", "ppid=", "-p", String(pid)).trim())
    }
    return false
  })
}

export const liveApps = () => {
  let names = []
  try {
    names = readdirSync(appsDir)
  } catch {}
  const apps = []
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    const file = path.join(appsDir, name)
    const drive = readJson(file, undefined)
    if (drive === undefined || !isAlive(drive.pid)) rmSync(file, { force: true })
    else if (isOurDrivenApp(drive.pid) && portBelongs(drive)) apps.push(drive)
  }
  return apps
}

export const pickApp = () => {
  const apps = liveApps()
  let chosen
  if (wantedPid !== undefined) chosen = apps.find((drive) => drive.pid === wantedPid)
  else if (apps.length > 1) fail(`Several driven apps run (pids ${apps.map((drive) => drive.pid).join(", ")}). Pass --app <pid>.`)
  else chosen = apps[0]
  if (chosen !== undefined) activePid = chosen.pid
  return chosen
}

export const session = () => {
  const drive = pickApp()
  if (drive === undefined) fail("No driven app. Start one: just app test --drive")
  return drive
}

export const isMainPage = (target, drive) => {
  if (target.type !== CDP_TARGET_TYPE.page) return false
  const { origin, pathname } = new URL(target.url)
  if (drive.rendererUrl && origin !== new URL(drive.rendererUrl).origin) return false
  return pathname === URL_PATH.root || pathname === URL_PATH.indexHtml
}

export const mainPage = async (drive) => {
  for (let tries = 0; tries < 100; tries += 1) {
    const targets = await fetch(`http://127.0.0.1:${drive.port}/json/list`)
      .then((response) => responseJson(response))
      .catch(() => [])
    const page = targets.find((target) => isMainPage(target, drive))
    if (page !== undefined) return page
    await sleep(200)
  }
  fail(`No main page on debug port ${drive.port}`)
}

export const connect = async (drive) => {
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
    const message = parseJson(String(event.data))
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

export const evaluate = async (cdp, fn, ...args) => {
  const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", {
    expression: `(${fn})(...${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true
  })
  if (exceptionDetails !== undefined) fail(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

export const target = (text) => {
  if (/^e\d+$/.test(text)) {
    const saved = readJson(refsFile(), []).find((entry) => entry.ref === text)
    if (saved === undefined) fail(`No ref ${text}: run just drive tree`)
    return { ref: text, name: saved.name }
  }
  return { name: text }
}

export const find = async (cdp, query, waitMs = 3000) => {
  for (let waited = 0; waited <= waitMs; waited += 100) {
    const center = await evaluate(cdp, pageControls, query)
    if (center !== undefined) return center
    await sleep(100)
  }
  return undefined
}

export const locate = async (cdp, query) => (await find(cdp, query)) ?? fail(`Nothing matches ${JSON.stringify(query)}`)

export const locateWithin = async (cdp, query, what, waitMs = 3000) => {
  return (await find(cdp, query, waitMs)) ?? fail(`Timed out after ${waitMs / 1000}s waiting for ${what}`)
}

export const mouse = async (cdp, { x, y }, clicks) => {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  if (clicks === 0) return
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
}

export const pressKey = async (cdp, combo) => {
  const { key, code, keyCode, text, modifiers } = parseKey(combo)
  const typed = text !== undefined && (modifiers & ~8) === 0 ? text : undefined
  const base = { key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
  await cdp.send("Input.dispatchKeyEvent", { ...base, type: typed === undefined ? "rawKeyDown" : "keyDown", text: typed })
  await cdp.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" })
}

export const waitFor = async (cdp, fn, arg, what, waitMs = 3000) => {
  for (let waited = 0; waited <= waitMs; waited += 100) {
    const value = await evaluate(cdp, fn, arg)
    if (value) return value
    await sleep(100)
  }
  fail(`Timed out waiting for ${what}`)
}

export const shotName = (name, fallback) => (name ?? `${fallback}-${new Date().toISOString().replace(/[:.]/g, "-")}`).replace(/[^\w.-]/g, "_")

export const diagnostics = (drive) => {
  const access = readJson(path.join(drive.dataDir, "desktop-diagnostics.json"), undefined)
  if (access === undefined) fail(`No desktop-diagnostics.json in ${drive.dataDir}`)
  return (method, route) =>
    fetch(`http://127.0.0.1:${access.port}${route}`, {
      method,
      headers: { authorization: `Bearer ${access.capability}` }
    }).then((response) => responseJson(response))
}

export const touchFile = (pid) => path.join(touchDir, `${pid}.json`)

export const isTouchHolder = (holder, appPid) =>
  isAlive(holder) && quietOutput("ps", "-o", "command=", "-p", String(holder)).includes(`--app ${appPid} hold-touch`)

export const stopTouchHolder = (pid) => {
  const held = readJson(touchFile(pid), undefined)
  if (held !== undefined && isTouchHolder(held.holder, pid)) process.kill(held.holder, "SIGTERM")
  rmSync(touchFile(pid), { force: true })
}

export const TOUCH_MEDIA = [
  { name: "hover", value: "none" },
  { name: "any-hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-pointer", value: "coarse" }
]

export const isTouchMode = (cdp) =>
  evaluate(cdp, () => matchMedia("(hover: none)").matches && matchMedia("(pointer: coarse)").matches)

export const needDevRenderer = (drive, command) => {
  if (drive.renderer !== DRIVE_RENDERER.dev) fail(`${command} needs the dev renderer (it imports app modules from the Vite server); this app runs the ${drive.renderer} renderer`)
}

export const sessionLog = path.join(outDir, "app.log")

export const launchApp = (flags, launchId) => {
  mkdirSync(outDir, { recursive: true })
  const log = openSync(sessionLog, "w")
  const child = spawn(process.execPath, [path.join(root, "tooling/app.mjs"), "test", ...flags], {
    cwd: root,
    env: { ...process.env, ARDEN_DRIVE_LAUNCH: launchId },
    detached: true,
    stdio: ["ignore", log, log]
  })
  child.unref()
  closeSync(log)
}

export const waitForNewApp = async (launchId) => {
  for (let waited = 0; waited < 240_000; waited += 500) {
    const fresh = liveApps().find((drive) => drive.launchId === launchId)
    if (fresh !== undefined) return fresh
    await sleep(500)
  }
  fail(`The new app did not start in 240s. See ${sessionLog}`)
}

export const PAGE_OPEN = async (cdp, kind, title) => {
  const target = await evaluate(
    cdp,
    async (kind, title, kinds, names) => {
      const load = (specifier) => import(specifier)
      const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()
      const pick = (matches, label, names) => {
        if (matches.length === 0) return { error: `No ${label} titled "${title}": ${names.slice(0, 40).join(", ")}` }
        if (matches.length > 1) return { error: `${matches.length} ${label}s are titled "${title}"; rename one` }
        return { found: matches[0] }
      }
      const navigation = await load("/actions/navigation.ts")
      if (kind === kinds.chat) {
        const sessions = await load("/api/sessions.ts")
        const rows = []
        let cursor = null
        for (let pages = 0; pages < 200; pages += 1) {
          const page = await sessions.listSessionsPageApi({ limit: 100, scope: "primary", ...(cursor === null ? {} : { cursor }) })
          rows.push(...page.sessions)
          cursor = sessions.nextCursorOf(page.next)
          if (cursor === null) break
        }
        const nameOf = (item) => (item.name.kind === names.named ? item.name.name : "")
        const chosen = pick(rows.filter((item) => same(nameOf(item), title)), "chat", rows.map(nameOf))
        if (chosen.error !== undefined) return chosen
        const { found } = chosen
        await navigation.navigateToSession(found.session_id)
        const { fetchQueuedMessages } = await load("/actions/queue.ts")
        await fetchQueuedMessages(found.session_id)
        return { kind, id: found.session_id, name: nameOf(found), messages: found.message_count }
      }
      if (kind === kinds.task) {
        const spaces = await load("/api/spaces.ts")
        const rows = []
        let cursor
        for (let pages = 0; pages < 200; pages += 1) {
          const part = await spaces.fetchWorkPage({ limit: 100 }, cursor)
          rows.push(...part.page.items)
          cursor = part.nextCursor
          if (cursor === undefined) break
        }
        const chosen = pick(rows.filter((item) => same(item.text, title)), "task", rows.map((item) => item.text))
        if (chosen.error !== undefined) return chosen
        const result = await navigation.navigateToDestination({ kind: "task", item_id: chosen.found.item_id })
        if (!result.ok) return { error: result.error }
        return { kind, id: chosen.found.item_id, name: chosen.found.text }
      }
      const automations = await load("/api/automations.ts")
      const list = await automations.listAutomationsApi()
      const chosen = pick(list.filter((item) => same(item.name, title)), "automation", list.map((item) => item.name))
      if (chosen.error !== undefined) return chosen
      await navigation.navigateToAutomationTarget(chosen.found.task_id)
      return { kind, id: chosen.found.task_id, name: chosen.found.name }
    },
    kind,
    title,
    DESTINATION_KIND,
    SESSION_NAME
  )
  if (target.error !== undefined) fail(target.error)
  return target
}

export const waitForOpened = async (cdp, opened) => {
  await waitFor(
    cdp,
    async ({ kind, id, name, messages, kinds }) => {
      const load = (specifier) => import(specifier)
      const { currentDestination } = await load("/actions/navigation.ts")
      if (kind === kinds.task) {
        const { useTaskStore } = await load("/stores/tasks.ts")
        if (useTaskStore.getState().peekId !== id) return false
        return [...document.querySelectorAll('[role="dialog"]')].some((dialog) =>
          dialog.getAttribute("aria-label") === `Task: ${name}` &&
          dialog.querySelector('[aria-label="Close task panel"]') !== null &&
          dialog.checkVisibility()
        )
      }
      const destination = currentDestination()
      if (kind === kinds.automation) {
        const { AUTOMATION_DESTINATION } = await load("/lib/protocolValues/misc.ts")
        const title = document.getElementById("automation-detail-title")
        return destination.kind === kinds.automation &&
          destination.target.kind === AUTOMATION_DESTINATION.automation &&
          destination.target.task_id === id &&
          title instanceof HTMLInputElement && title.value === name && title.checkVisibility()
      }
      if (destination.kind !== kinds.session || destination.session_id !== id) return false
      const { getState } = await load("/stores/index.ts")
      const state = getState()
      if (state.currentSessionId !== id) return false
      if (messages > 0 && document.querySelector("[data-chat-role]") === null) return false
      if (messages === 0 && document.querySelector("textarea, [contenteditable]") === null) return false
      return state.queuedMessages.length === 0 || document.querySelector(".board-queue-stack") !== null
    },
    { ...opened, kinds: DESTINATION_KIND },
    `the ${opened.kind} "${opened.name}" to be open and rendered`,
    30_000
  )
}

export const withPage = (action) => async (args) => {
  const drive = session()
  const cdp = await connect(drive)
  try {
    await action(cdp, args, drive)
  } finally {
    cdp.close()
  }
}
