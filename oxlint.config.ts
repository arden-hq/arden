import desktopConfig from "./tooling/config/oxlint.desktop.ts"
import engineConfig from "./tooling/config/oxlint.engine.ts"

export default process.env.ARDEN_LINT_SCOPE === "desktop" ? desktopConfig : engineConfig
