const DAEMON_MESSAGE_TYPE = Object.freeze({
  ready: "ready",
  error: "error",
  operationalEvent: "operational_event",
  credentialRequest: "credential_request",
  keepAwake: "keep_awake",
  loginPath: "login_path",
  startupPhase: "startup_phase",
  providerChanged: "provider_changed",
  providerChangeFailed: "provider_change_failed",
  credentialVaultRequest: "credential_vault_request"
});

module.exports = { DAEMON_MESSAGE_TYPE };
