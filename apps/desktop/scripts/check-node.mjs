#!/usr/bin/env node

const [major = 0, minor = 0, patch = 0] = process.versions.node
  .split(".")
  .map((part) => Number.parseInt(part, 10));

const supportedNode = major >= 26;

if (!supportedNode) {
  console.error(`Arden desktop requires Node >=26.0.0. Current: ${major}.${minor}.${patch}`);
  console.error(
    "Use a Node version manager to install Node 26 or newer, or run with `npx -y node@26 ...`."
  );
  process.exit(1);
}
