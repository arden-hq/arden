import { pageCommands } from "./drive-page-commands.mjs"
import { spawn } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { parseJson } from "./json-edge.mjs"
import { locateWithin, root, fail, sleep, readJson, writeJson, isAlive, isOurDrivenApp, appFile, pickApp, session, mainPage, connect, evaluate, locate, mouse, pressKey, waitFor, touchFile, isTouchHolder, stopTouchHolder, TOUCH_MEDIA, needDevRenderer, launchApp, waitForNewApp, PAGE_OPEN, waitForOpened, withPage, setActivePid, setWantedPid, outDir, shotName } from "./drive-session.mjs"

import { driveCursorFiles, driveCursorReadyFile } from "../apps/desktop/electron/drive-cursor-capture.cjs"

const PREFS_KEY = "arden.desktop.prefs"
const WAIT_GONE_WORD = "gone"

async function captureLiveCursor(drive, route, tabRef, name) {
  const directory = path.join(path.dirname(drive.dataDir), "electron")
  const ready = driveCursorReadyFile(directory)
  for (let elapsed = 0; !existsSync(ready) && elapsed < 15_000; elapsed += 100) await sleep(100)
  if (!existsSync(ready)) throw new Error("The native cursor view did not initialize for the visible browser pane")

  const files = driveCursorFiles(directory, tabRef)
  const endpoint = new URL(route, drive.modelOrigin)
  endpoint.searchParams.set("tab", tabRef)
  writeFileSync(files.request, "", { flag: "wx" })
  try {
    let released = false
    for (let elapsed = 0; elapsed < 15_000; elapsed += 100) {
      const response = await fetch(endpoint, { method: "POST" })
      if (response.ok) {
        released = true
        break
      }
      if (response.status !== 404) throw new Error("The seeded cursor action could not start")
      await sleep(100)
    }
    if (!released) throw new Error("The seeded cursor action did not reach the hover step")
    for (let elapsed = 0; elapsed < 15_000; elapsed += 100) {
      if (existsSync(files.image)) {
        mkdirSync(outDir, { recursive: true })
        const destination = path.join(outDir, `${shotName(name, "cursor")}.png`)
        copyFileSync(files.image, destination)
        console.log(destination)
        return
      }
      if (existsSync(files.error)) throw new Error(readFileSync(files.error, "utf8"))
      await sleep(100)
    }
    throw new Error("The browser action did not produce a native cursor capture")
  } finally {
    rmSync(files.request, { force: true })
    rmSync(files.image, { force: true })
    rmSync(files.error, { force: true })
  }
}

export const appCommands = {
  status: async () => {
    const drive = pickApp()
    if (drive === undefined) return console.log("not running")
    const page = await mainPage(drive)
    console.log(`running pid ${drive.pid} port ${drive.port} mode ${drive.mode} renderer ${drive.renderer} page ${page.url}\ncwd ${drive.cwd}\ndata ${drive.dataDir}`)
  },
  stop: async () => {
    const drive = pickApp()
    if (drive === undefined) return console.log("not running")
    if (!isOurDrivenApp(drive.pid)) {
      rmSync(appFile(drive.pid), { force: true })
      return console.log(`cleared a stale entry: pid ${drive.pid} is not this folder's driven app`)
    }
    stopTouchHolder(drive.pid)
    process.kill(drive.pid, "SIGTERM")
    for (let waited = 0; isAlive(drive.pid) && waited < 45_000; waited += 250) await sleep(250)
    if (isAlive(drive.pid)) fail(`pid ${drive.pid} still running after 45s`)
    rmSync(appFile(drive.pid), { force: true })
    console.log(`stopped pid ${drive.pid}`)
  },
  setup: withPage(async (cdp, _args, drive) => {
    if (drive.mode !== "test") fail("setup only runs on a throwaway profile: start the app with just app test --drive")
    await waitFor(cdp, () => (document.body?.innerText ?? "").trim().length > 0, undefined, "the page to show text", 120_000)
    const stored = await evaluate(cdp, (key) => localStorage.getItem(key), PREFS_KEY)
    const prefs = { ...(stored === null ? {} : parseJson(stored)), onboarding: "done" }
    await evaluate(cdp, (key, value) => localStorage.setItem(key, value), PREFS_KEY, JSON.stringify(prefs))
    await cdp.send("Page.reload")
    await sleep(500)
    await waitFor(cdp, () => document.querySelector("[data-space-key]") !== null, undefined, "the app after setup", 60_000)
    console.log("ready: past the welcome screens, no sign-in")
  }),
  feedback: withPage(async (cdp, _args, drive) => {
    if (drive.mode !== "test") fail("feedback clears the unsent feedback draft, so it needs a throwaway profile: just app test --drive")
    if (await evaluate(cdp, () => document.querySelector(".feedback-panel") !== null)) fail("feedback is already open: close it first")
    await evaluate(cdp, () => localStorage.removeItem("arden.feedback.draft.v3"))
    await evaluate(cdp, () => window.dispatchEvent(new Event("arden:feedback")))
    await waitFor(cdp, () => { const image = document.querySelector(".feedback-frame img"); return image !== null && image.complete && image.getBoundingClientRect().width > 0 }, undefined, "the feedback canvas over a capture", 30_000)
    await waitFor(cdp, () => document.querySelector(".feedback-frame[data-placing]") !== null, undefined, "the canvas to accept marks", 30_000)
    const frame = await evaluate(cdp, () => { const box = document.querySelector(".feedback-frame img").getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height } })
    const at = (fx, fy) => ({ x: Math.round(frame.x + frame.width * fx), y: Math.round(frame.y + frame.height * fy) })
    const drag = async (from, to) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...from })
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...from, button: "left", clickCount: 1 })
      for (const step of [0.3, 0.6, 1]) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(from.x + (to.x - from.x) * step), y: Math.round(from.y + (to.y - from.y) * step), button: "left", buttons: 1 })
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...to, button: "left", clickCount: 1 })
      await sleep(300)
    }
    await drag(at(0.2, 0.25), at(0.45, 0.5))
    await waitFor(cdp, () => document.activeElement instanceof HTMLTextAreaElement && document.activeElement.closest(".feedback-note") !== null, undefined, "the first note focused", 10_000)
    await cdp.send("Input.insertText", { text: "The card spacing looks off" })
    await sleep(300)
    await drag(at(0.6, 0.6), at(0.6, 0.6))
    await waitFor(cdp, () => document.querySelectorAll(".feedback-mark").length === 2 && document.activeElement instanceof HTMLTextAreaElement, undefined, "two feedback marks", 10_000)
    await cdp.send("Input.insertText", { text: "Wrong colour here" })
    await sleep(300)
    await mouse(cdp, at(0.325, 0.375), 1)
    await waitFor(cdp, () => document.querySelectorAll(".feedback-mark-grip").length === 4, undefined, "the area mark selected with its handles", 10_000)
    console.log("feedback: canvas open over a capture, 2 marks (area selected with handles, and a point)")
  }),
  live: withPage(async (cdp, [scene, name], drive) => {
    if (drive.mode !== "test" || !drive.args?.includes("--seed")) fail("live needs a seeded throwaway app: just app test --seed --drive")
    needDevRenderer(drive, "live")
    const { CURSOR_PANE_READY_PATH, CURSOR_SCENE, SCENES, SCENE_MODEL, TERMINAL_SCENE } = await import(path.join(root, "apps/desktop/scripts/seed/scenes.mjs"))
    if (SCENES[scene] === undefined) fail(`Usage: just drive live ${Object.keys(SCENES).join("|")}`)
    const captureCursor = scene === CURSOR_SCENE
    if (captureCursor && (!drive.args.includes("--show") || !(await evaluate(cdp, () => window.ardenDesktop.window.isPresented()))))
      fail("Use a visible test app for the native cursor: just app test --seed --drive --show")
    const opened = await evaluate(
      cdp,
      async (message, spaceName, model, pinned) => {
        const load = (specifier) => import(specifier)
        const sessions = await load("/api/sessions.ts")
        const { provisionSession } = await load("/actions/sessions.ts")
        const chat = await load("/api/chat.ts")
        const navigation = await load("/actions/navigation.ts")
        const list = await sessions.listSpacesApi()
        const space = list.find((item) => item.name === spaceName)
        if (space === undefined) return { error: `no Space named ${spaceName}` }
        const conversation = await provisionSession(space.space_id)
        await sessions.setSessionModelApi(conversation.session_id, { kind: pinned, model_id: model })
        await chat.sendChatMessageApi({ sessionId: conversation.session_id, clientId: crypto.randomUUID(), message, approvalMode: "allow" })
        await navigation.navigateToSession(conversation.session_id)
        return { sessionId: conversation.session_id }
      },
      SCENES[scene].message,
      SCENES[scene].space,
      SCENE_MODEL,
      "pinned"
    )
    if (opened.error !== undefined) fail(opened.error)
    const { sessionId } = opened
    if (scene === "mail") {
      await waitFor(
        cdp,
        () => document.querySelector("[data-mail-draft] textarea")?.value.includes("Hi Mira"),
        undefined,
        "an editable email draft",
        30_000
      )
      console.log("Editable draft opened in the test chat")
      return
    }
    if (scene === TERMINAL_SCENE) {
      await waitFor(
        cdp,
        async ({ id, running }) => {
          const load = (specifier) => import(specifier)
          const terminals = await load("/api/terminals.ts")
          return (await terminals.listSessionTerminalsApi(id)).some((terminal) => terminal.state === running)
        },
        { id: sessionId, running: "running" },
        "a running terminal",
        60_000
      )
      const drawerOpen = () => evaluate(cdp, () => document.querySelector(".chat-terminal-dock:not([hidden])") !== null)
      if (!(await drawerOpen())) await pressKey(cdp, "cmd+`")
      await waitFor(cdp, () => document.querySelector(".chat-terminal-dock:not([hidden])") !== null, undefined, "the terminal drawer", 10_000)
      const tab = await locateWithin(cdp, { name: "sleep" }, "the sleep terminal tab", 15_000)
      await mouse(cdp, tab, 1)
      await waitFor(
        cdp,
        (label) => [...document.querySelectorAll(".chat-terminal-dock button")].some((button) => button.innerText.trim() === label && button.getBoundingClientRect().width > 0),
        "Stop",
        "the terminal Stop button",
        15_000
      )
      return console.log("terminal: running, drawer open, Stop visible")
    }
    const host = new URL(drive.modelOrigin).host
    const paneShowsScene = async ({ host, sessionId }) => {
      const pane = document.querySelector(".browser-pane")
      if (pane === null || !pane.checkVisibility({ visibilityProperty: true }) || pane.getBoundingClientRect().width === 0) return false
      const state = await window.ardenDesktop.browser.state()
      const tab = state.tabs.find((item) => item.session_ref === sessionId && URL.canParse(item.url) && new URL(item.url).host === host)
      if (tab !== undefined && !tab.selected) await window.ardenDesktop.browser.select(tab.tab_ref)
      return state.visible && tab?.selected ? tab.tab_ref : false
    }
    let ready = false
    for (let waited = 0; waited < 90_000 && !ready; waited += 500) {
      ready = await evaluate(cdp, paneShowsScene, { host, sessionId })
      if (ready) break
      const open = await evaluate(cdp, (label) => {
        const button = [...document.querySelectorAll("button")].find(
          (item) =>
            (item.innerText.trim() === label || item.getAttribute("aria-label") === "Open browser") &&
            item.getBoundingClientRect().width > 0
        )
        if (button === undefined) return undefined
        const rect = button.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }, "Open")
      if (open !== undefined) await mouse(cdp, open, 1)
      await sleep(500)
    }
    if (!ready) fail(`Timed out waiting for the browser pane to show the scene's tab (${host})`)
    if (captureCursor) return captureLiveCursor(drive, CURSOR_PANE_READY_PATH, ready, name)
    console.log(`browser: the scene's tab ${host} is open in the pane`)
  }),
  open: withPage(async (cdp, [kind, ...rest], drive) => {
    const title = rest.join(" ")
    if (!["chat", "task", "automation"].includes(kind) || title === "") fail('Usage: just drive open chat|task|automation "<title>"')
    needDevRenderer(drive, "open")
    const opened = await PAGE_OPEN(cdp, kind, title)
    await waitForOpened(cdp, opened)
    console.log(`opened ${kind} "${opened.name}"`)
  }),
  wait: withPage(async (cdp, [first, ...rest]) => {
    const gone = first === WAIT_GONE_WORD
    const selector = (gone ? rest : [first, ...rest]).join(" ")
    if (selector === "") fail('Usage: just drive wait [gone] "<css selector>"')
    await waitFor(
      cdp,
      ({ selector, gone }) => {
        const visible = [...document.querySelectorAll(selector)].some((element) => {
          const rect = element.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 && element.checkVisibility({ visibilityProperty: true }) && element.closest('[aria-hidden="true"], [inert]') === null
        })
        return visible !== gone
      },
      { selector, gone },
      gone ? `${selector} to disappear` : `a visible match for ${selector}`,
      gone ? 60_000 : 30_000
    )
    console.log(`${gone ? "gone" : "found"} ${selector}`)
  }),
  touch: async ([state]) => {
    if (state !== "on" && state !== "off") fail("Usage: just drive touch on|off")
    const drive = session()
    const held = readJson(touchFile(drive.pid), undefined)
    const holding = held !== undefined && isTouchHolder(held.holder, drive.pid)
    if (state === "on" && !holding) {
      rmSync(touchFile(drive.pid), { force: true })
      spawn(
        process.execPath,
        [path.join(path.dirname(import.meta.filename), "drive.mjs"), "--app", String(drive.pid), "hold-touch"],
        { detached: true, stdio: "ignore" }
      ).unref()
      for (let waited = 0; readJson(touchFile(drive.pid), undefined)?.ready !== true; waited += 100) {
        if (waited > 20_000) fail("touch emulation did not start in 20s")
        await sleep(100)
      }
    }
    if (state === "off") {
      stopTouchHolder(drive.pid)
      for (let waited = 0; held !== undefined && isTouchHolder(held.holder, drive.pid) && waited < 10_000; waited += 100) await sleep(100)
    }
    const cdp = await connect(drive)
    try {
      await waitFor(cdp, async (on) => {
        const touch = matchMedia("(hover: none)").matches && matchMedia("(pointer: coarse)").matches
        return touch === on
      }, state === "on", `touch mode ${state}`, 10_000)
    } finally {
      cdp.close()
    }
    console.log(`touch ${state}`)
  },
  "hold-touch": async () => {
    const drive = session()
    const cdp = await connect(drive)
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
    await cdp.send("Emulation.setEmulatedMedia", { features: TOUCH_MEDIA })
    writeJson(touchFile(drive.pid), { holder: process.pid, ready: true })
    const release = async () => {
      try {
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false })
        await cdp.send("Emulation.setEmulatedMedia", { features: [] })
      } catch {}
      process.exit(0)
    }
    process.on("SIGTERM", release)
    process.on("SIGINT", release)
    for (;;) {
      if (!isAlive(drive.pid)) process.exit(0)
      await sleep(1000)
    }
  },
  reseed: async () => {
    const drive = session()
    if (drive.mode !== "test" || !drive.args?.includes("--seed")) fail("reseed needs a seeded throwaway app: just app test --seed --drive")
    needDevRenderer(drive, "reseed")
    const flags = drive.args.filter((arg) => arg !== "--ephemeral" && !arg.startsWith("--remote-debugging-port="))
    const launchId = `${Date.now()}-${process.pid}`
    await appCommands.stop([])
    launchApp(flags, launchId)
    const fresh = await waitForNewApp(launchId)
    setWantedPid(fresh.pid)
    setActivePid(fresh.pid)
    await appCommands.setup([])
    await appCommands.open(["chat", "Tidy the receipts folder"])
    const cdp = await connect(fresh)
    try {
      await waitFor(cdp, () => document.body.innerText.includes("Allow") && document.body.innerText.includes("also list the three biggest receipts"), undefined, "the seeded approval and queued message", 30_000)
    } finally {
      cdp.close()
    }
    await appCommands.open(["chat", "Pick a release date"])
    const asked = await connect(fresh)
    try {
      await waitFor(asked, () => document.body.innerText.includes("Which day should we ship Launch 2.0?"), undefined, "the seeded release question", 30_000)
    } finally {
      asked.close()
    }
    await pageCommands.go(["main"])
    console.log(`reseeded: new app pid ${fresh.pid}, touch mode off`)
  },
}
