import owner from "../apps/desktop/electron/cdp-values.cjs"

export const { CDP_METHOD, CDP_MOUSE_EVENT } = owner
export const CDP_TARGET_TYPE = Object.freeze({ page: "page", iframe: "iframe" })
