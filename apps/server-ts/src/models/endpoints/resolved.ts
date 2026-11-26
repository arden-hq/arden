import { MODEL_ENDPOINT_AUTH } from "@arden-hq/protocol/model-endpoints"

import type { StoredEndpoint } from "../../persistence/model-endpoints/store.js"

export interface ResolvedEndpoint extends Omit<StoredEndpoint, "dimensions" | "health"> {
  readonly secret: string
}

export const headersOf = (auth: StoredEndpoint["auth"], secret: string): Record<string, string> =>
  auth.kind === MODEL_ENDPOINT_AUTH.bearer
    ? { authorization: `Bearer ${secret}` }
    : { [auth.name]: secret }
