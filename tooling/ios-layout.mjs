import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { PUNCTUATION } from "./node-values.mjs"

const MOTION_SWIFT_PATH = "Design/Motion.swift"

const root = resolve(import.meta.dirname, "..")
const base = join(root, "apps/ios/Arden")
const SPACING = "Design/Spacing.swift"
const SCROLL_FADE_EXEMPT = new Set(["Home/AskCard.swift"])
const roots = [
  { dir: "apps/ios/Arden", homes: new Set(["Design/Theme.swift", SPACING, "Design/Motion.swift"]), app: true },
  { dir: "apps/ios/ArdenWidgets", homes: new Set(["WidgetMetrics.swift"]), app: false },
  { dir: "apps/ios/ArdenNotifications", homes: new Set(), app: false },
]

const swiftFiles = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return swiftFiles(path)
    return path.endsWith(".swift") ? [path] : []
  })

const blank = (source) => {
  let out = ""
  let i = 0
  while (i < source.length) {
    const c = source[i]
    if (c === PUNCTUATION.slash && source[i + 1] === PUNCTUATION.slash) {
      while (i < source.length && source[i] !== PUNCTUATION.newline) { out += " "; i += 1 }
    } else if (c === PUNCTUATION.slash && source[i + 1] === PUNCTUATION.star) {
      while (i < source.length && !(source[i] === PUNCTUATION.star && source[i + 1] === PUNCTUATION.slash)) { out += source[i] === PUNCTUATION.newline ? "\n" : " "; i += 1 }
      out += "  "; i += 2
    } else if (c === PUNCTUATION.doubleQuote) {
      out += '"'; i += 1
      let depth = 0
      while (i < source.length && !(source[i] === PUNCTUATION.doubleQuote && depth === 0)) {
        if (source[i] === PUNCTUATION.backslash && source[i + 1] === PUNCTUATION.openParen) { depth += 1; out += "  "; i += 2; continue }
        if (depth > 0 && source[i] === PUNCTUATION.openParen) depth += 1
        if (depth > 0 && source[i] === PUNCTUATION.closeParen) depth -= 1
        out += source[i] === PUNCTUATION.newline ? "\n" : " "; i += 1
      }
      out += '"'; i += 1
    } else { out += c; i += 1 }
  }
  return out
}

const NUMBER = /(?<![\w.])(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?|\.\d[\d_]*)(?![\w])/g
const value = (token) => Number(token.replaceAll("_", "").replace(/^0[oO]/, "0o"))
const nonZero = (text) => [...text.matchAll(NUMBER)].some((m) => value(m[0]) !== 0)

const CALLS = /\.(?:frame|padding|offset|position|scaleEffect|shadow|blur|rotationEffect|listRowInsets|listRowSpacing|safeAreaPadding|contentMargins|lineSpacing|minimumScaleFactor|system)\(|\bEdgeInsets\(|\bSpacer\(|\b(?:spacing|cornerRadius|lineWidth):\s*/g
const layoutCalls = (text) => {
  const found = []
  for (let m = CALLS.exec(text); m !== null; m = CALLS.exec(text)) {
    const start = m.index + m[0].length
    let args
    if (/:\s*$/.test(m[0])) args = /^[^,)\n]*/.exec(text.slice(start))[0]
    else {
      let depth = 1
      let end = start
      while (end < text.length && depth > 0) {
        if (text[end] === PUNCTUATION.openParen) depth += 1
        if (text[end] === PUNCTUATION.closeParen) depth -= 1
        end += 1
      }
      args = text.slice(start, end - 1)
    }
    found.push({ name: m[0].replace(/[(:\s]+$/, ""), args, at: m.index })
  }
  return found
}

const lineOf = (text, at) => text.slice(0, at).split("\n").length
const sizeWords = /(?:[Ww]idth|[Hh]eight|inset|travel|\bsize\b|[Ss]ize\.|knob|geometry|spacing|offset)/
const arithmetic = /[*/+-]\s*(?:[3-9]\d*(?:\.\d+)?|1\d+(?:\.\d+)?|0\.\d*[1-9]\d*|1\.\d*[1-9]\d*)(?![\w.])|(?<![\w.])(?:[3-9]\d*(?:\.\d+)?|1\d+(?:\.\d+)?|0\.\d*[1-9]\d*|1\.\d*[1-9]\d*)\s*[*/]/
const cgFloatLiteral = /:\s*CGFloat\s*=\s*-?(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)\b/
const localNumber = /\b(?:let|var)\s+([A-Za-z_]\w*)\s*(?::\s*\w+)?\s*=\s*-?(0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?|\.\d[\d_]*)\s*(?:$|;|\n)/gm

const problems = []
for (const { dir, homes, app } of roots) {
  const rootDir = join(root, dir)
  for (const file of swiftFiles(rootDir)) {
    const path = relative(rootDir, file)
    const label = `${dir}/${path}`
    const source = readFileSync(file, "utf8")
    const text = blank(source)
    const lines = source.split("\n")
    const report = (line, message) => problems.push(`${label}:${line}: ${message}`)
    if (!homes.has(path)) {
      const withoutGap = text.replace(/TurnRole\.gap\([^)]*\)/g, "")
      const calls = layoutCalls(withoutGap)
      for (const call of calls)
        if (nonZero(call.args))
          report(lineOf(withoutGap, call.at), `a number in ${call.name}( ${call.args.trim().replace(/\s+/g, " ")} ); use a Metrics or Space token`)
      const routed = [...withoutGap.matchAll(localNumber)].filter((m) => value(m[2]) !== 0).map((m) => m[1])
      for (const call of calls)
        for (const name of routed)
          if (new RegExp(`(?<![\\w.])${name}(?!\\w)`).test(call.args))
            report(lineOf(withoutGap, call.at), `${name} is a number routed into ${call.name}(; make it a Metrics or Space token`)
      text.split("\n").forEach((line, index) => {
        if (cgFloatLiteral.test(line)) report(index + 1, "a CGFloat declared with a number; the value is a Metrics or Space token")
        if (!path.startsWith("Core/") && sizeWords.test(line) && arithmetic.test(line))
          report(index + 1, "a number in size arithmetic; the factor is a Metrics or Space token")
      })
    }
    const curve = /(?<![\w)\]])\.(?:spring|interpolatingSpring|timingCurve|easeIn|easeOut|easeInOut|linear|bouncy|smooth|snappy|interactiveSpring)\b(?!\s*:)|\b(?:withAnimation|\.animation)\(\s*\.default\b|\bwithAnimation\s*\{|\bAnimation\.(?:spring|interpolatingSpring|timingCurve|easeIn|easeOut|easeInOut|linear|bouncy|smooth|snappy|default)\b/
    if (path !== MOTION_SWIFT_PATH)
      text.split("\n").forEach((line, index) => {
        if (curve.test(line)) report(index + 1, "an animation curve outside Design/Motion.swift; name a Motion token")
      })
    if (!app) continue
    let scrollers = 0
    let fades = 0
    text.split("\n").forEach((line, index) => {
      if (/\bDivider\(/.test(line) || /\bRowDivider\b/.test(line))
        report(index + 1, "a separator line between rows; group breaks are air")
      if (line.includes(".minimumScaleFactor("))
        report(index + 1, "text never shrinks to fit: siblings must keep one text size; wrap or truncate")
      if (path !== SPACING && line.includes("listRowSeparator"))
        report(index + 1, "use hidesRowSeparators() from Design/Spacing.swift")
      const code = line.trim() !== ""
      if (code && /\bScrollView\b/.test(line) && !/\.horizontal/.test(line)) scrollers += 1
      if (code && /\bList(\(|\s*\{)/.test(line)) scrollers += 1
      if (path !== SPACING && line.includes(".scrollFade()")) fades += 1
      if (path.startsWith("Conversation/")) {
        const gap = /VStack\([^)]*spacing: (\d+)/.exec(line)
        const tokensOnly = path.endsWith("MarkdownText.swift")
        if (gap !== null && (Number(gap[1]) >= 12 || (tokensOnly && Number(gap[1]) > 0)))
          report(index + 1, "a block or row gap is a Space token (Design/Spacing.swift), not a number")
      }
    })
    if (path !== SPACING && !SCROLL_FADE_EXEMPT.has(path) && scrollers > fades)
      problems.push(`${label}: ${scrollers} vertical scroller(s), ${fades} .scrollFade()`)
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"))
  console.error(`\nios-layout: ${problems.length} problem(s)`)
  process.exit(1)
}
console.log("ios-layout: ok")
