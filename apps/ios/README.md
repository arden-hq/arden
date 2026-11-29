# Arden for iPhone

The iPhone app for Arden. It pairs with the Arden desktop app on a Mac. It then shows Home and Spaces and lets you read and answer chats, send messages and capture photos. The Mac does the agent work. The phone only talks to the Mac.

The phone and the Mac talk through the relay (`apps/relay` in the engine repository). Messages are encrypted from end to end. The relay sees only sealed frames. The wire format is in `libs/relay-protocol` in the engine repository. `ArdenKit` holds the Swift version of it.

## Targets

| Path | What it is |
| --- | --- |
| `Arden/` | The app, in SwiftUI: `App`, `Home`, `Spaces`, `Conversation`, `Pairing`, `Settings`, `Design`, `Core` |
| `Arden/Core/` | `AppModel`, the `Backend` interface, `RelayBackend` (the real one) and `DemoBackend` (fake data) |
| `ArdenKit/` | Swift package with no UI: relay client, frames, end-to-end crypto, pairing and keychain, Live Activity types |
| `ArdenNotifications/` | Notification service extension |
| `ArdenWidgets/` | Widgets and Live Activities |
| `Arden.xcodeproj` | The project. Deployment target is iOS 27 |

## Run in the simulator

```sh
apps/ios/run-sim.sh                 # build, install and launch on the booted simulator
apps/ios/run-sim.sh -demo           # launch with fake data, no Mac needed
```

Launch arguments: `-demo`, `-demo-spaces` (open on Spaces), `-demo-asleep` (the Mac is asleep) and `-demo-empty` (no data). Set `SIM` to choose a simulator.

`send-sim-push.sh` sends one real APNs sandbox push to the simulator. It runs `send-test-push.ts` from the engine's relay app, and it needs the APNs key (`ARDEN_APNS_KEY_PATH`, `ARDEN_APNS_KEY_ID`, `ARDEN_APNS_TEAM_ID`). The script still looks for `apps/relay` in this repository, so it does not work until its path points into the engine checkout. It is for a development machine only. The key never leaves its file.

## Rules

- A change to the wire format starts in the engine's `relay-protocol`. Change `ArdenKit` in the same step.
- Demo data must match the real shapes in `MobileWire.swift`.
- `bun run check:ios` holds the layout rules (tokens for every gap and size, one scroll fade, no row separators, animation curves only in `Motion.swift`). `ALIGNMENT.md` and `tooling/ios-align-check.py` cover the pixel check on simulator screenshots.
