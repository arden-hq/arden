import { createServer, type ServerResponse } from "node:http"

export interface LoopbackReply {
  readonly status: number
  readonly type: "html" | "text"
  readonly body: string
}

export const LOOPBACK_PORT = { ephemeral: "ephemeral" } as const

export const isLoopbackMethod = (method: string | undefined): method is "GET" => method === "GET"

export interface LoopbackRequest {
  readonly method: string | undefined
  readonly params: URLSearchParams
}

export interface LoopbackListener {
  readonly redirectUri: string
  readonly close: () => Promise<void>
}

const CONTENT_TYPES: Record<LoopbackReply["type"], string> = {
  html: "text/html; charset=utf-8",
  text: "text/plain; charset=utf-8"
}

const write = (response: ServerResponse, reply: LoopbackReply): void => {
  response.writeHead(reply.status, { "content-type": CONTENT_TYPES[reply.type] }).end(reply.body)
}

export const loopbackRedirectUri = (port: number, path: string): string =>
  `http://127.0.0.1:${port}${path}`

export const listenLoopback = async ({
  port,
  path,
  respond,
  onError
}: {
  readonly port: number | typeof LOOPBACK_PORT.ephemeral
  readonly path: string
  readonly respond: (request: LoopbackRequest) => LoopbackReply | Promise<LoopbackReply>
  readonly onError?: (cause: Error) => void
}): Promise<LoopbackListener> => {
  const numericPort = port === LOOPBACK_PORT.ephemeral ? 0 : port
  const base = loopbackRedirectUri(numericPort, path)
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", base)
    if (url.pathname !== path) {
      write(response, { status: 404, type: "text", body: "Not found" })
      return
    }
    void (async () => {
      write(response, await respond({ method: request.method, params: url.searchParams }))
    })()
  })
  if (onError !== undefined) server.on("error", onError)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(numericPort, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const close = (): Promise<void> => new Promise((resolve) => server.close(() => resolve()))
  const address = server.address()
  if (address === null || typeof address === "string") {
    await close()
    throw new Error("Loopback callback could not start")
  }
  return { redirectUri: loopbackRedirectUri(address.port, path), close }
}
