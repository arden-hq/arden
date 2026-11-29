export type ArdenPlace =
  | { readonly kind: "session_ref"; readonly ref: string }
  | { readonly kind: "space"; readonly id: string }
  | { readonly kind: "task"; readonly id: string }

export interface PhoneHome {
  readonly kind: "session" | "space"
  readonly id: string
}

export interface PhonePlaces {
  readonly sessionIds: ReadonlyMap<string, string>
  readonly taskPlaces: ReadonlyMap<string, PhoneHome>
  readonly spacePlaces: ReadonlyMap<string, PhoneHome>
}

export interface LinkKeys {
  readonly refs: Set<string>
  readonly taskIds: Set<string>
  readonly spaceKeys: Set<string>
}

export function ardenPlace(href: string): ArdenPlace | undefined {
  const match = /^arden:(session|space|task|work)\/([^/?#]+)(\/[^?#]+)?/.exec(href)
  if (match === null) return undefined
  const [, kind, raw, tail] = match
  if (tail !== undefined && (kind === "task" || kind === "work")) return undefined
  let id: string
  try {
    id = decodeURIComponent(raw ?? "")
  } catch {
    return undefined
  }
  if (id === "") return undefined
  if (kind === "session") return { kind: "session_ref", ref: id }
  if (kind === "space") return { kind: "space", id }
  return { kind: "task", id }
}

export function placeHome(place: ArdenPlace, resolved: PhonePlaces): PhoneHome | undefined {
  if (place.kind === "space") return resolved.spacePlaces.get(place.id)
  if (place.kind === "task") return resolved.taskPlaces.get(place.id)
  const id = resolved.sessionIds.get(place.ref)
  return id === undefined ? undefined : { kind: "session", id }
}

export const newLinkKeys = (): LinkKeys => ({
  refs: new Set(),
  taskIds: new Set(),
  spaceKeys: new Set()
})

export function addLinkKeys(keys: LinkKeys, href: string | null | undefined): void {
  const place = href === null || href === undefined ? undefined : ardenPlace(href)
  if (place?.kind === "session_ref") keys.refs.add(place.ref)
  if (place?.kind === "task") keys.taskIds.add(place.id)
  if (place?.kind === "space") keys.spaceKeys.add(place.id)
}
