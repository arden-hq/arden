import { ToolExecutionError } from "@arden-hq/loop"
import { countOf, formatBytes } from "@arden-hq/std/count"
import { retryableStatus } from "@arden-hq/std/retry"
import { clipLine } from "@arden-hq/std/text"
import { abortAfter } from "@arden-hq/std/timer"
import { PUBLIC_WEB_URL, publicWebUrl, WEB_PROTOCOL, type WebUrlIssue } from "@arden-hq/std/url"
import { Effect, Schema } from "effect"
import { lookup as dnsLookup } from "node:dns/promises"
import { request as httpRequest, type IncomingHttpHeaders } from "node:http"
import { request as httpsRequest } from "node:https"
import { BlockList, isIP, type LookupFunction } from "node:net"

import { textBefore } from "../lib/text.js"
import { bodyFields } from "./code-mode-result.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { readHtml, WEB_FORMAT } from "../content/content.js"
import { passage } from "./source-passage.js"
import { selectText, selectionData, selectionFields, textSelectFields } from "./text-select.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import { defaultInt, EMPTY_PARAMS, params, readToolMeta } from "./tool-kit.js"

const DEFAULT_TIMEOUT_SECONDS = 20
const MAX_TIMEOUT_SECONDS = 60
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_REDIRECTS = 5

const FormatSchema = Schema.Literals(Object.values(WEB_FORMAT)).pipe(
  Schema.withDecodingDefault(Effect.succeed(WEB_FORMAT.markdown))
)
type WebFormat = typeof FormatSchema.Type

export interface WebFetchAddress {
  readonly address: string
  readonly family: 4 | 6
}

interface WebFetchResponse {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly body: AsyncIterable<Uint8Array>
  readonly cancel: () => void
}

interface WebFetchRequest {
  readonly url: URL
  readonly address: WebFetchAddress
  readonly headers: Readonly<Record<string, string>>
  readonly signal: AbortSignal
  readonly method?: "GET" | "POST"
  readonly body?: string
}

export interface FetchedPage {
  readonly url: URL
  readonly status: number
  readonly contentType: string
  readonly bytes: number
  readonly content: string
}

const blockedIpv4 = new BlockList()
for (const entry of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4"
]) {
  const [net, prefix] = entry.split("/")
  blockedIpv4.addSubnet(net ?? "", Number(prefix), "ipv4")
}

const publicIpv6 = new BlockList()
publicIpv6.addSubnet("2000::", 3, "ipv6")
const blockedIpv6 = new BlockList()
for (const [net, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20]
] as const)
  blockedIpv6.addSubnet(net, prefix, "ipv6")

const raceAbort = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const settle = (effect: () => void): void => {
      signal.removeEventListener("abort", onAbort)
      effect()
    }
    const onAbort = (): void => settle(() => reject(signal.reason))
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      (value) => settle(() => resolve(value)),
      (cause) => settle(() => reject(cause))
    )
  })

export const sendRequest = ({
  url,
  address,
  headers,
  signal,
  method = "GET",
  body
}: WebFetchRequest): Promise<WebFetchResponse> =>
  new Promise((resolve, reject) => {
    const lookup: LookupFunction = (_hostname, options, callback): void => {
      if (options.all === true) {
        callback(null, [address])
        return
      }
      callback(null, address.address, address.family)
    }
    const request = (url.protocol === WEB_PROTOCOL.https ? httpsRequest : httpRequest)(
      url,
      { method, headers, lookup, agent: false, maxHeaderSize: 32 * 1024, signal },
      (response) =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: response,
          cancel: () => response.destroy()
        })
    )
    request.once("error", reject)
    request.end(body)
  })

const URL_REFUSAL: Record<WebUrlIssue, readonly [message: string, preview: string]> = {
  invalid: ["web_fetch requires a complete, valid HTTP(S) URL.", "Invalid URL"],
  scheme: ["web_fetch accepts only HTTP(S) URLs.", "Unsupported URL"],
  credentials: ["web_fetch does not accept URLs containing credentials.", "Credential URL blocked"],
  too_long: ["web_fetch URLs cannot exceed 4096 characters.", "URL too long"]
}

const canonicalUrl = (raw: string, base?: URL): URL => {
  if (raw !== raw.trim() || /[\u0000-\u001f\u007f]/u.test(raw)) {
    throw toolRefusal(
      "web_fetch requires a URL without whitespace padding or control characters.",
      "Invalid URL"
    )
  }
  const page = publicWebUrl(raw, base)
  if (page.kind === PUBLIC_WEB_URL.ok) return page.url
  const [message, preview] = URL_REFUSAL[page.issue]
  throw toolRefusal(message, preview)
}

const isLocalHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase().replace(/\.$/u, "")
  return (
    normalized === "localhost" ||
    [".localhost", ".local", ".internal", ".home.arpa"].some((suffix) =>
      normalized.endsWith(suffix)
    )
  )
}

const isPublicAddress = (address: WebFetchAddress): boolean =>
  address.family === 4
    ? !blockedIpv4.check(address.address, "ipv4")
    : publicIpv6.check(address.address, "ipv6") && !blockedIpv6.check(address.address, "ipv6")

export const publicAddress = async (url: URL, signal: AbortSignal): Promise<WebFetchAddress> => {
  const hostname =
    url.hostname.startsWith("[") && url.hostname.endsWith("]")
      ? url.hostname.slice(1, -1)
      : url.hostname
  if (isLocalHostname(hostname)) {
    throw toolRefusal(
      "web_fetch cannot access local or private network hosts.",
      "Private host blocked"
    )
  }
  const family = isIP(hostname)
  const addresses: ReadonlyArray<WebFetchAddress> =
    family === 4 || family === 6
      ? [{ address: hostname, family }]
      : await raceAbort(
          dnsLookup(hostname, { all: true, verbatim: true }).then((found) =>
            found.flatMap((entry): ReadonlyArray<WebFetchAddress> =>
              entry.family === 4 || entry.family === 6
                ? [{ address: entry.address, family: entry.family }]
                : []
            )
          ),
          signal
        )
  const [first] = addresses
  if (first === undefined) throw toolFault(`Could not resolve ${hostname}.`, "Host not found")
  if (addresses.some((address) => !isPublicAddress(address))) {
    throw toolRefusal(
      "web_fetch cannot access local, private, reserved, or mixed public/private hosts.",
      "Private address blocked"
    )
  }
  return first
}

const header = (headers: IncomingHttpHeaders, name: string): string | undefined => {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

const ACCEPT_BY_FORMAT: Record<WebFormat, string> = {
  markdown: "text/markdown, text/plain;q=0.9, text/html;q=0.8, application/json;q=0.7",
  text: "text/plain, text/markdown;q=0.9, text/html;q=0.8, application/json;q=0.7",
  html: "text/html, application/xhtml+xml;q=0.9, text/plain;q=0.8"
}
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const READABLE_MIMES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/xhtml+xml"
])
const HTML_MIMES = new Set(["text/html", "application/xhtml+xml"])

const isReadableContentType = (mime: string): boolean =>
  (mime.startsWith("text/") && mime !== "text/event-stream") ||
  READABLE_MIMES.has(mime) ||
  mime.endsWith("+json") ||
  mime.endsWith("+xml")

const readBody = async (response: WebFetchResponse): Promise<Buffer> => {
  const length = Number(header(response.headers, "content-length"))
  const tooLarge = () =>
    toolRefusal(
      `Web response exceeds the ${formatBytes(MAX_RESPONSE_BYTES)} limit.`,
      "Response too large"
    )
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
    response.cancel()
    throw tooLarge()
  }
  const chunks: Array<Buffer> = []
  let bytes = 0
  try {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > MAX_RESPONSE_BYTES) throw tooLarge()
      chunks.push(Buffer.from(chunk))
    }
  } catch (cause) {
    response.cancel()
    throw cause
  }
  return Buffer.concat(chunks, bytes)
}

const decodeBody = (body: Buffer, contentType: string): string => {
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/iu.exec(contentType)?.[1] ?? "utf-8"
  try {
    return new TextDecoder(charset).decode(body)
  } catch {
    throw toolRefusal(`Unsupported response charset: ${charset}.`, "Unsupported charset")
  }
}

export const fetchPage = async (
  requested: URL,
  format: WebFormat,
  signal: AbortSignal
): Promise<FetchedPage> => {
  let current = requested
  const headers = {
    "user-agent": "Arden web_fetch",
    accept: ACCEPT_BY_FORMAT[format],
    "accept-language": "en-US,en;q=0.8",
    "accept-encoding": "identity"
  }
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const address = await publicAddress(current, signal)
    const response = await sendRequest({ url: current, address, headers, signal })
    if (REDIRECT_STATUSES.has(response.status)) {
      response.cancel()
      const location = header(response.headers, "location")
      if (location === undefined || location.length === 0) {
        throw toolRefusal(
          `HTTP ${response.status} did not include a redirect URL.`,
          "Invalid redirect"
        )
      }
      if (redirects === MAX_REDIRECTS) {
        throw toolRefusal(`Web page exceeded ${MAX_REDIRECTS} redirects.`, "Too many redirects")
      }
      current = canonicalUrl(location, current)
      continue
    }
    if (response.status < 200 || response.status >= 300) {
      response.cancel()
      const failure = retryableStatus(response.status) ? toolFault : toolRefusal
      throw failure(`Web server returned HTTP ${response.status}.`, `HTTP ${response.status}`)
    }
    const contentEncoding = header(response.headers, "content-encoding")?.trim().toLowerCase()
    if (contentEncoding !== undefined && contentEncoding !== "identity") {
      response.cancel()
      throw toolRefusal(
        `Web server ignored the identity encoding request (${contentEncoding}).`,
        "Unsupported encoding"
      )
    }
    const contentType = header(response.headers, "content-type") ?? ""
    const mime = textBefore(contentType, ";").trim().toLowerCase()
    if (!isReadableContentType(mime)) {
      response.cancel()
      throw toolRefusal(
        `web_fetch reads text pages; received ${mime || "no content type"}.`,
        "Unsupported content type"
      )
    }
    const body = await readBody(response)
    return {
      url: current,
      status: response.status,
      contentType,
      bytes: body.byteLength,
      content: decodeBody(body, contentType)
    }
  }
  throw toolRefusal(`Web page exceeded ${MAX_REDIRECTS} redirects.`, "Too many redirects")
}

export const webFetchTools = Effect.sync((): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "web_fetch",
    summary: "Reads a web page.",
    discovery: { group: "web" },
    description: [
      "Fetch one public HTTP(S) page as readable markdown, text, or HTML.",
      "Redirects are followed only after validating every destination.",
      "In markdown, the page's images come back as ![alt](url) lines with absolute addresses, its lead image first.",
      "For a large page or feed, set grep (a regular expression) to get only the matching lines with grep_context lines around them.",
      `It reads only text, HTML, JSON and XML responses up to ${formatBytes(MAX_RESPONSE_BYTES)}, and refuses local and private network hosts.`
    ].join(" "),
    parameters: params({
      url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)).annotate({
        description: "Complete public HTTP(S) URL to fetch."
      }),
      format: FormatSchema.pipe(
        Schema.annotateEncoded({
          description:
            "Output format for HTML pages: markdown (readable, the default), text, or the html itself. Other text responses come back as they are."
        })
      ),
      timeout_seconds: defaultInt(
        `Whole-request timeout in seconds, from 1 to ${MAX_TIMEOUT_SECONDS}. Defaults to ${DEFAULT_TIMEOUT_SECONDS}.`,
        DEFAULT_TIMEOUT_SECONDS,
        { min: 1, max: MAX_TIMEOUT_SECONDS }
      ),
      ...textSelectFields
    }),
    metadata: readToolMeta({
      display_name: "Web fetch",
      background: true,
      kind: "web",
      approval_preview: "Fetch a public web page.",
      source: "_web",
      concurrency_group: "web",
      policy_scope: "external",
      permissions: ["web"],
      open_world: true,
      idempotent: true
    }),
    execute: async (input, ctx) => {
      const requested = canonicalUrl(input.url)
      const timeout = abortAfter(
        input.timeout_seconds * 1_000,
        () => new Error("web_fetch timeout")
      )
      const signal = AbortSignal.any([ctx.signal, timeout.signal])
      try {
        const page = await fetchPage(requested, input.format, signal)
        const mime = textBefore(page.contentType, ";").trim().toLowerCase()
        const rendered = HTML_MIMES.has(mime)
          ? await readHtml(
              { html: page.content, base: page.url.href, format: input.format },
              signal
            )
          : { content: page.content.trim(), title: undefined }
        const content = rendered.content || "(page contained no readable text)"
        const json = mime === "application/json" || mime.endsWith("+json")
        const selected = await selectText(content, input, signal)
        ctx.run.offerSource?.(
          ctx.toolCallId,
          rendered.content.length === 0 ? [] : selected.passages
        )
        const filtered = input.grep === undefined ? undefined : selectionFields(selected)
        ctx.run.codeMode.scriptFields(
          ctx.toolCallId,
          () => filtered ?? bodyFields(rendered.content, { declaredJson: json })
        )
        const title = clipLine(rendered.title ?? page.url.toString(), 256)
        const excerpt = passage(filtered?.text ?? rendered.content)
        const source_refs = [
          {
            provider: "web",
            kind: "page",
            ref: page.url.toString(),
            title,
            url: page.url.toString(),
            mime_type: page.contentType,
            use: "read" as const,
            href: page.url.toString(),
            ...(excerpt === undefined ? {} : { excerpt })
          }
        ]
        return {
          result: selected.text,
          preview:
            input.grep === undefined
              ? `Fetched ${title}`
              : `Fetched ${title}: ${countOf(selected.matches, "matching line")}`,
          data: {
            requested_url: requested.toString(),
            final_url: page.url.toString(),
            status: page.status,
            content_type: page.contentType,
            bytes: page.bytes,
            truncated: selected.truncated,
            ...(input.grep === undefined ? {} : selectionData(selected)),
            source_refs
          },
          host: { source_refs }
        }
      } catch (cause) {
        if (cause instanceof ToolExecutionError) throw cause
        if (timeout.signal.aborted && !ctx.signal.aborted) {
          throw toolFault(
            `web_fetch timed out after ${input.timeout_seconds} seconds. Retry or use a faster source.`,
            "Fetch timed out"
          )
        }
        if (ctx.signal.aborted) throw toolFault("web_fetch was cancelled.", "Fetch cancelled")
        throw toolFault(
          `Could not fetch ${requested.hostname}. Check the URL or retry.`,
          "Fetch failed"
        )
      } finally {
        timeout.cancel()
      }
    }
  }),
  defineServerTool({
    name: "web_search",
    summary: "Searches the web.",
    description:
      "Search the live public web and return cited sources. The model provider runs the search itself, so this tool is offered only with providers that support it.",
    parameters: EMPTY_PARAMS,
    parameterJsonSchema: { type: "object", properties: {}, additionalProperties: false },
    metadata: readToolMeta({
      display: [{ fact: "row", value: "web_sites" }],
      hosted: true,
      display_name: "Web search",
      kind: "web",
      approval_preview: "Search the public web.",
      source: "_web",
      concurrency_group: "web",
      policy_scope: "external",
      permissions: ["web"],
      open_world: true,
      idempotent: true
    }),
    execute: async () => {
      throw toolFault(
        "web_search requires an OpenAI Responses provider with hosted web search support.",
        "Hosted web search unavailable"
      )
    }
  })
])
