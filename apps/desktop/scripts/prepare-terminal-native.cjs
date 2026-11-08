const fs = require("node:fs");
const path = require("node:path");

// Bun can extract node-pty's macOS prebuild without its executable bit, and
// then every terminal silently falls back to a pipe. Set it for the desktop
// copy; the root postinstall runs this after every install,
// and dev launch and electron-builder run it again before they copy and sign.
for (const workspace of ["apps/desktop"]) {
  for (const arch of ["arm64", "x64"]) {
    const helper = path.join(
      __dirname,
      "../../..",
      workspace,
      "node_modules/node-pty/prebuilds",
      `darwin-${arch}`,
      "spawn-helper"
    );
    if (!fs.existsSync(helper)) continue;
    fs.chmodSync(helper, fs.statSync(helper).mode | 0o111);
  }
}
