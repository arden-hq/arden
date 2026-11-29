import { pageControls } from "./drive-page.mjs"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { outDir, refsFile, consoleFile, fail, sleep, readJson, writeJson, session, evaluate, target, find, locate, mouse, pressKey, waitFor, shotName, diagnostics, withPage } from "./drive-session.mjs"


export const pageCommands = {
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
    const entries = await evaluate(cdp, pageControls)
    writeJson(refsFile(), entries)
    console.log(entries.map(({ ref, role, name }) => `${ref} ${role} ${JSON.stringify(name)}`).join("\n"))
  }),
  text: withPage(async (cdp) => {
    console.log(await evaluate(cdp, () => document.body.innerText))
  }),
  shot: withPage(async (cdp, [name]) => {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" })
    const safeName = shotName(name, "shot")
    const root = path.resolve(outDir)
    const file = path.resolve(root, `${safeName}.png`)
    if (!file.startsWith(`${root}${path.sep}`)) fail(`Invalid capture name: ${name}`)
    mkdirSync(root, { recursive: true })
    writeFileSync(file, Buffer.from(data, "base64"))
    console.log(file)
  }),
  film: withPage(async (cdp, [seconds, name]) => {
    const duration = Number(seconds)
    if (!(duration > 0)) fail("Usage: just drive film <seconds> [name]")
    const safeName = shotName(name, "film")
    const root = path.resolve(outDir)
    const folder = path.resolve(root, safeName)
    if (!folder.startsWith(`${root}${path.sep}`)) fail(`Invalid film name: ${name}`)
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
    const since = readJson(consoleFile(), { last: 0 }).last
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
    writeJson(consoleFile(), { last: Math.max(since, ...entries.map(({ timestamp }) => timestamp)) })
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
