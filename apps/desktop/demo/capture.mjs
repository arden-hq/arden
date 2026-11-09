import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const here = new URL(".", import.meta.url).pathname;
const names = [...readFileSync(`${here}scenes/index.ts`, "utf8").matchAll(/name: "([a-z-]+)"/g)].map((match) => match[1]);
const wanted = process.argv.slice(2).length > 0 ? process.argv.slice(2) : names;
for (const name of wanted) {
  if (!names.includes(name)) throw new Error(`no scene ${name}; scenes: ${names.join(", ")}`);
  const run = spawnSync("bun", ["test", "--preload", "./demo/setup/preload.ts", "./demo/capture.tsx", "-t", `^${name}$`], { cwd: `${here}..`, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  const text = `${run.stdout}${run.stderr}`;
  process.stdout.write(text.split("\n").filter((line) => line.startsWith("[demo]") || line.startsWith("(fail)") || /error|Error|UNROUTED|INVALID/.test(line)).join("\n") + "\n");
  if (run.status !== 0) {
    console.error(text.split("\n").filter((line) => /^(error|UNROUTED|INVALID|\s+at )|nothing matches/.test(line)).slice(0, 30).join("\n"));
    process.exit(run.status ?? 1);
  }
}
