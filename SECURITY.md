# Security

Arden runs on your computer and can read files, run commands and access connected accounts. We take security reports seriously.

## Report a problem

Do not open a public issue. Report it privately on GitHub: open the **Security** tab of `arden-hq/arden` and choose **Report a vulnerability**.

Please include:

- what an attacker can do, and what they need first (for example a web page the agent opens, a file it reads, or access to the relay);
- reproduction steps or a minimal script;
- the app version or commit.

We reply within 7 days and notify you when a fix ships.

## In scope

- The macOS desktop app (`apps/desktop`) and iPhone app (`apps/ios`): IPC bridge, credential vault, browser isolation, updater.
- The agent server (`apps/server`): permission rules, approvals, local HTTP API, storage.
- Prompt injection that bypasses a permission rule or approval gate.
- The relay and its end-to-end encryption (`apps/relay`, `libs/relay-protocol`).
- The CLI and shared libraries (`apps/cli`, `libs/`).

## Out of scope

- Actions the agent takes after you approved them, or that your own permission rules allow.
- Attacks that require existing control of your OS user account.
- Vulnerabilities in third-party model providers.
