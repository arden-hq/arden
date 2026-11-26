const OAUTH_CLIENT_FIELDS = Object.freeze(["clientId", "clientSecret"]);
const CLIENT_IMPORT_STATUS = Object.freeze({
  cancelled: "cancelled",
  configured: "configured",
  failed: "failed"
});
const CLIENT_IMPORT_FAILURE = Object.freeze({ invalidFile: "invalid_file", storage: "storage" });

module.exports = { CLIENT_IMPORT_FAILURE, CLIENT_IMPORT_STATUS, OAUTH_CLIENT_FIELDS };
