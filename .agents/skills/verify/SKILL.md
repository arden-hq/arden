---
name: verify
description: Check that a desktop app change works in the real app before you call it done.
---

# Verify

1. Start the app on an empty profile: `just app test --drive`.
2. Get past the welcome screens without signing in: `just drive setup`.
3. Use the changed feature the way a person would, with `just drive`: `go`, `run "<palette label>"`, `click`, `type`, `key`.
4. Save proof: `just drive shot <name>` for a screen, `just drive film <seconds> <name>` for motion.
5. Check `just drive console` shows no new errors.
6. Put the pictures in the PR.
7. Quit with `just drive stop`.

All commands: `apps/desktop/README.md`, "Driving the app".
