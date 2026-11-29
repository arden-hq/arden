#!/bin/sh
# Sends one real APNs sandbox push to the Arden app on a simulator, using the
# token the debug build stores. Dev box only: the key never leaves its file.
#   SIM=<udid> apps/ios/send-sim-push.sh   (ARDEN_ENGINE: engine checkout, default ../engine)
set -e
cd "$(dirname "$0")/../.."
ENGINE="${ARDEN_ENGINE:-../engine}"
SIM="${SIM:-booted}"
DATA=$(xcrun simctl get_app_container "$SIM" com.arden.ios data)
TOKEN=$(plutil -extract debugApnsToken raw "$DATA/Library/Preferences/com.arden.ios.plist")
ARDEN_APNS_KEY_PATH="${ARDEN_APNS_KEY_PATH:-$HOME/.arden/apns/AuthKey_W9ZS69LT3M.p8}" \
ARDEN_APNS_KEY_ID="${ARDEN_APNS_KEY_ID:-W9ZS69LT3M}" \
ARDEN_APNS_TEAM_ID="${ARDEN_APNS_TEAM_ID:-95656N7448}" \
  bun --conditions=arden-source "$ENGINE/apps/relay/scripts/send-test-push.ts" --token "$TOKEN" --env sandbox --topic com.arden.ios
