export const PLATFORM = Object.freeze({ darwin: "darwin" })
export const ARCH = Object.freeze({ arm64: "arm64", x64: "x64", universal: "universal" })
import errno from "../apps/desktop/electron/errno-values.cjs"
import http from "../apps/desktop/electron/http-values.cjs"
import releaseChannel from "../apps/desktop/electron/release-channel-values.cjs"

export const { ERRNO } = errno
export const { HTTP_METHOD } = http
export const HTTP_STATUS = Object.freeze({ notFound: 404 })
export const { RELEASE_CHANNEL } = releaseChannel
export const NETWORK_FAMILY = Object.freeze({ ipv4: "IPv4" })
export const CLI_FLAG = Object.freeze({ app: "--app", ephemeral: "--ephemeral", publish: "--publish", show: "--show" })
export const URL_PATH = Object.freeze({ root: "/", indexHtml: "/index.html", seen: "/seen", thanks: "/thanks" })
export const CONTENT_ENCODING = Object.freeze({ identity: "identity" })
export const ENV_FLAG = Object.freeze({ on: "1" })
export const PUNCTUATION = Object.freeze({
  openBrace: "{",
  closeBrace: "}",
  openParen: "(",
  closeParen: ")",
  openBracket: "[",
  closeBracket: "]",
  semicolon: ";",
  comma: ",",
  question: "?",
  colon: ":",
  slash: "/",
  star: "*",
  backslash: "\\",
  doubleQuote: '"',
  singleQuote: "'",
  newline: "\n"
})
