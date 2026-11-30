#!/usr/bin/env bash
# Builds Arden for the simulator, installs it on SIM (or the booted device)
# and launches it with the given arguments, e.g. `./run-sim.sh -demo -demo-spaces`.
set -euo pipefail
cd "$(dirname "$0")"
SIM="${SIM:-booted}"
xcodebuild -project Arden.xcodeproj -target Arden -sdk iphonesimulator -configuration Debug \
  CONFIGURATION_BUILD_DIR="$PWD/build/sim" CODE_SIGN_IDENTITY="-" CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= build 2>&1 \
  | grep -E "error:|BUILD (SUCCEEDED|FAILED)"
xcrun simctl install "$SIM" build/sim/Arden.app
xcrun simctl terminate "$SIM" com.arden.ios 2>/dev/null || true
xcrun simctl launch "$SIM" com.arden.ios "$@"
