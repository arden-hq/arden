export const TOOL_NAME = Object.freeze({
  loadTools: "load_tools",
  noop: "noop",
  vaultPay: "vault_pay",
  vaultAllowPaymentFrame: "vault_allow_payment_frame",
  vaultUseKey: "vault_use_key"
})
export const INPUT_TYPE = Object.freeze({ password: "password", text: "text" })
export { CHAT_ROLE } from "../../tooling/engine-values.mjs"
export const SAVE_RESULT = Object.freeze({ saved: "saved", exists: "exists" })
export const SERVICE_STATUS = Object.freeze({ ready: "ready" })
export const DECISION_ANSWER = Object.freeze({ approved: "approved", allowed: "allowed" })
export const EVALUATE_RESULT = Object.freeze({ done: "done", function: "function" })
