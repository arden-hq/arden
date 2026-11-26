import { fail, setWantedPid } from "./drive-session.mjs"
import { appCommands } from "./drive-app-commands.mjs"
import { pageCommands } from "./drive-page-commands.mjs"
import { CLI_FLAG } from "./node-values.mjs"

const COMMANDS = {
  help: async () => console.log(`just drive ${Object.keys(COMMANDS).join(" | ")}`),
  ...appCommands,
  ...pageCommands
}

const argv = process.argv.slice(2)
if (argv[0] === CLI_FLAG.app) {
  const wanted = Number(argv[1])
  if (!Number.isInteger(wanted)) fail("--app needs a pid")
  setWantedPid(wanted)
  argv.splice(0, 2)
}
const [command = "help", ...args] = argv
const handler = COMMANDS[command]
if (handler === undefined) fail(`Unknown command ${command}. ${Object.keys(COMMANDS).join(", ")}`)
await handler(args)
