const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

for (const base of ["", "apps/server-ts", "apps/desktop"]) {
  for (const arch of ["arm64", "x64"]) {
    const helper = path.join(
      root,
      base,
      "node_modules/node-pty/prebuilds",
      `darwin-${arch}`,
      "spawn-helper"
    );
    if (!fs.existsSync(helper)) continue;
    fs.chmodSync(helper, fs.statSync(helper).mode | 0o111);
  }
}
