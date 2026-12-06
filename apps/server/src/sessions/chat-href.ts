const CHAT_LINK = "arden:session/"

const decodePart = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export const chatHref = (chat: { readonly publicRef: string; readonly turnId?: string }): string =>
  `${CHAT_LINK}${encodeURIComponent(chat.publicRef)}${chat.turnId === undefined ? "" : `/${encodeURIComponent(chat.turnId)}`}`

export const parseChatRef = (value: string): { readonly ref: string; readonly turnId?: string } => {
  const trimmed = value.trim()
  const rest = trimmed.startsWith(CHAT_LINK) ? trimmed.slice(CHAT_LINK.length) : trimmed
  const slash = rest.indexOf("/")
  if (slash < 0) return { ref: decodePart(rest) }
  const ref = decodePart(rest.slice(0, slash))
  const tail = rest.slice(slash + 1)
  const secondSlash = tail.indexOf("/")
  const rawTurn = secondSlash < 0 ? tail : tail.slice(0, secondSlash)
  const turnId = decodePart(rawTurn).trim()
  return turnId.length > 0 ? { ref, turnId } : { ref }
}

export const chatRefOf = (value: string): string => parseChatRef(value).ref
