import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"

export interface LoopbackReply {
  readonly status: number
  readonly type: "html" | "text"
  readonly body: string
}

export const LOOPBACK_PORT = { ephemeral: "ephemeral" } as const

export const LOOPBACK_HOST = {
  ipv4: "127.0.0.1",
  localhost: "localhost"
} as const

export type LoopbackHost = (typeof LOOPBACK_HOST)[keyof typeof LOOPBACK_HOST]

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(Object.values(LOOPBACK_HOST))
const IPV6_UNAVAILABLE_ERROR_CODES = new Set(["EAFNOSUPPORT", "EADDRNOTAVAIL", "EPROTONOSUPPORT"])
const OPTIONAL_IPV6_ERROR_CODES = new Set([...IPV6_UNAVAILABLE_ERROR_CODES, "EADDRINUSE"])
const MAX_EPHEMERAL_IPV6_RETRIES = 3

export const isLoopbackMethod = (method: string | undefined): method is "GET" => method === "GET"

export interface LoopbackRequest {
  readonly method: string | undefined
  readonly host: LoopbackHost
  readonly params: URLSearchParams
}

export interface LoopbackListener {
  readonly port: number
  readonly redirectUri: string
  readonly ipv6Bound: boolean
  readonly ensureIpv6: () => Promise<void>
  readonly close: () => Promise<void>
}

const CONTENT_TYPES: Record<LoopbackReply["type"], string> = {
  html: "text/html; charset=utf-8",
  text: "text/plain; charset=utf-8"
}

const write = (response: ServerResponse, reply: LoopbackReply): void => {
  response.writeHead(reply.status, { "content-type": CONTENT_TYPES[reply.type] }).end(reply.body)
}

const isLoopbackHost = (value: string): value is LoopbackHost => LOOPBACK_HOSTS.has(value)

const requireLoopbackHost = (host: LoopbackHost): LoopbackHost => {
  if (!isLoopbackHost(host)) throw new Error(`Unsupported loopback host: ${String(host)}`)
  return host
}

const errorCode = (cause: unknown): string | undefined =>
  cause !== null && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
    ? cause.code
    : undefined

const parseRequestHost = (
  hostHeader: string | undefined,
  expectedPort: number
): LoopbackHost | undefined => {
  if (hostHeader === undefined) return undefined
  const lower = hostHeader.toLowerCase()
  for (const candidate of Object.values(LOOPBACK_HOST)) {
    if (lower === `${candidate}:${expectedPort}` || (expectedPort === 80 && lower === candidate))
      return candidate
  }
  return undefined
}

const bindServer = (
  server: Server,
  options: { readonly port: number; readonly host: string; readonly ipv6Only?: boolean }
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(options, () => {
      server.off("error", reject)
      resolve()
    })
  })

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()))

export const loopbackRedirectUri = (
  port: number,
  path: string,
  host: LoopbackHost = LOOPBACK_HOST.ipv4
): string => `http://${requireLoopbackHost(host)}:${port}${path}`

const bindIpv4AndOptionalIpv6 = async ({
  numericPort,
  requireIpv6,
  tryIpv6,
  handleRequest
}: {
  readonly numericPort: number
  readonly requireIpv6: boolean
  readonly tryIpv6: boolean
  readonly handleRequest: (request: IncomingMessage, response: ServerResponse) => void
}): Promise<{
  readonly boundPort: number
  readonly ipv4Server: Server
  readonly ipv6Server: Server | undefined
}> => {
  const maxAttempts = numericPort === 0 && requireIpv6 ? MAX_EPHEMERAL_IPV6_RETRIES : 1
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const ipv4Server = createServer(handleRequest)
    await bindServer(ipv4Server, { port: numericPort, host: "127.0.0.1" })
    const address = ipv4Server.address()
    if (address === null || typeof address === "string") {
      await closeServer(ipv4Server)
      throw new Error("Loopback callback could not start")
    }
    const boundPort = address.port
    if (!tryIpv6) return { boundPort, ipv4Server, ipv6Server: undefined }

    const ipv6Server = createServer(handleRequest)
    try {
      await bindServer(ipv6Server, { port: boundPort, host: "::1", ipv6Only: true })
      return { boundPort, ipv4Server, ipv6Server }
    } catch (cause) {
      const code = errorCode(cause)
      if (code !== undefined && IPV6_UNAVAILABLE_ERROR_CODES.has(code)) {
        return { boundPort, ipv4Server, ipv6Server: undefined }
      }
      if (!requireIpv6 && code !== undefined && OPTIONAL_IPV6_ERROR_CODES.has(code)) {
        return { boundPort, ipv4Server, ipv6Server: undefined }
      }
      await closeServer(ipv4Server)
      if (attempt + 1 >= maxAttempts || code !== "EADDRINUSE") throw cause
    }
  }
  throw new Error("Loopback callback could not start")
}

export const listenLoopback = async ({
  port,
  path,
  host = LOOPBACK_HOST.ipv4,
  allowedHosts,
  respond,
  onError
}: {
  readonly port: number | typeof LOOPBACK_PORT.ephemeral
  readonly path: string
  readonly host?: LoopbackHost
  readonly allowedHosts?: ReadonlyArray<LoopbackHost>
  readonly respond: (request: LoopbackRequest) => LoopbackReply | Promise<LoopbackReply>
  readonly onError?: (cause: Error) => void
}): Promise<LoopbackListener> => {
  const resolvedHost = requireLoopbackHost(host)
  const acceptedHosts = new Set<LoopbackHost>(
    allowedHosts === undefined
      ? [resolvedHost]
      : allowedHosts.map((candidate) => requireLoopbackHost(candidate))
  )
  if (acceptedHosts.size === 0) throw new Error("At least one loopback host must be allowed")

  const numericPort = port === LOOPBACK_PORT.ephemeral ? 0 : port
  let boundPort = numericPort

  const handleRequest = (request: IncomingMessage, response: ServerResponse): void => {
    const requestHost = parseRequestHost(request.headers.host, boundPort)
    if (requestHost === undefined || !acceptedHosts.has(requestHost)) {
      write(response, { status: 400, type: "text", body: "Invalid loopback host" })
      return
    }
    const url = new URL(request.url ?? "/", loopbackRedirectUri(boundPort, path, requestHost))
    if (url.pathname !== path) {
      write(response, { status: 404, type: "text", body: "Not found" })
      return
    }
    void (async () => {
      write(
        response,
        await respond({ method: request.method, host: requestHost, params: url.searchParams })
      )
    })()
  }

  const bound = await bindIpv4AndOptionalIpv6({
    numericPort,
    requireIpv6: resolvedHost === LOOPBACK_HOST.localhost,
    tryIpv6: acceptedHosts.has(LOOPBACK_HOST.localhost),
    handleRequest
  })
  boundPort = bound.boundPort

  const servers: Array<Server> = [bound.ipv4Server]
  let ipv6Bound = false
  if (bound.ipv6Server !== undefined) {
    servers.push(bound.ipv6Server)
    ipv6Bound = true
  }

  if (onError !== undefined) {
    for (const server of servers) server.on("error", onError)
  }

  const ensureIpv6 = async (): Promise<void> => {
    if (ipv6Bound || !acceptedHosts.has(LOOPBACK_HOST.localhost)) return
    const ipv6Server = createServer(handleRequest)
    try {
      await bindServer(ipv6Server, { port: boundPort, host: "::1", ipv6Only: true })
      if (onError !== undefined) ipv6Server.on("error", onError)
      servers.push(ipv6Server)
      ipv6Bound = true
    } catch (cause) {
      const code = errorCode(cause)
      if (code !== undefined && IPV6_UNAVAILABLE_ERROR_CODES.has(code)) return
      throw cause
    }
  }

  const close = async (): Promise<void> => {
    await Promise.all(servers.map(closeServer))
  }

  return {
    port: boundPort,
    redirectUri: loopbackRedirectUri(boundPort, path, resolvedHost),
    get ipv6Bound() {
      return ipv6Bound
    },
    ensureIpv6,
    close
  }
}
