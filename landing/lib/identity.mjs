import { createHash, createPublicKey, verify } from "node:crypto"


const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")
export const LABELS = { feedback: "arden-feedback-v1\n", agent: "arden-agent-v1\n" }
export const publicKeyPattern = /^[A-Za-z0-9_-]{43}$/

export function signerOf({ key, signature, body, purpose }) {
  if (typeof key !== "string" || !publicKeyPattern.test(key)) return null
  if (typeof signature !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(signature) || typeof body !== "string") return null
  try {
    const publicKey = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(key, "base64url")]), format: "der", type: "spki" })
    const digest = createHash("sha256").update(body).digest("hex")
    return verify(null, Buffer.from(LABELS[purpose] + digest), publicKey, Buffer.from(signature, "base64url")) ? key : null
  } catch {
    return null
  }
}

export async function trustedKeys(call) {
  const result = await call("/rest/v1/identity_keys?select=public_key,name,runs_agent")
  if (!result.ok) throw Error("identity_keys")
  const rows = await result.json()
  return new Map(Array.isArray(rows) ? rows.map((row) => [row.public_key, { name: row.name, runsAgent: row.runs_agent === true }]) : [])
}
