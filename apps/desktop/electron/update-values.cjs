const UPDATE_STATE_KIND = Object.freeze({
  idle: "idle",
  checking: "checking",
  available: "available",
  downloading: "downloading",
  ready: "ready",
  restarting: "restarting",
  current: "current",
  error: "error"
});

const UPDATE_ANNOUNCEMENT_KIND = Object.freeze({
  current: "current",
  ready: "ready",
  failed: "failed"
});

const UPDATE_ACTION = Object.freeze({ check: "check", follow: "follow", install: "install" });
const UPDATE_ASKED_FROM = Object.freeze({ row: "row", notice: "notice" });

module.exports = { UPDATE_ACTION, UPDATE_ANNOUNCEMENT_KIND, UPDATE_ASKED_FROM, UPDATE_STATE_KIND };
