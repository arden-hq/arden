#!/usr/bin/env bash
# Sets the nine GitHub Actions secrets the release workflow needs
# (.github/workflows/release-desktop.yml, docs/releasing.md). Run it yourself: it reads
# what is on this Mac, opens the two web pages it needs, asks only for what they
# show, and never prints a secret.
set -euo pipefail

REPO="${REPO:-arden-hq/arden}"
ENV_NAME="${ENV_NAME:-release}"
# The App Store Connect API key used for notarization (W9ZS69LT3M is the APNs key).
API_KEY_ID="${API_KEY_ID:-A78752J4QB}"
API_KEY_FILE="$HOME/.appstoreconnect/private_keys/AuthKey_${API_KEY_ID}.p8"
CERT_NAME="Developer ID Application: Timur Ganiev (95656N7448)"

command -v gh >/dev/null || { echo "Install the GitHub CLI (gh) first."; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run: gh auth login"; exit 1; }
set_file() { gh secret set "$1" -R "$REPO" --env "$ENV_NAME" < "$2"; }
set_value() { printf '%s' "$2" | gh secret set "$1" -R "$REPO" --env "$ENV_NAME"; }

echo "Setting release secrets on $REPO"
echo

# 1. Developer ID certificate: exported from the login keychain into a temporary .p12.
echo "1/5  Developer ID certificate. macOS asks for your login password to export it."
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
P12_PASSWORD="$(openssl rand -hex 24)"
if ! security export -k login.keychain-db -t identities -f pkcs12 -P "$P12_PASSWORD" -o "$WORK/all.p12" >/dev/null; then
  echo "     The keychain refused. Export it by hand instead: Keychain Access → My Certificates →"
  echo "     right-click \"$CERT_NAME\" → Export → .p12, with any password."
  open -a "Keychain Access"
  read -r -p "     Path to the .p12 [~/Downloads/Certificates.p12]: " P12
  P12="${P12:-$HOME/Downloads/Certificates.p12}"
  P12="${P12/#\~/$HOME}"
  [ -f "$P12" ] || { echo "     Not found: $P12"; exit 1; }
  read -r -s -p "     The password you set when exporting it: " P12_PASSWORD; echo
  base64 -i "$P12" | gh secret set CSC_LINK -R "$REPO" --env "$ENV_NAME"
  set_value CSC_KEY_PASSWORD "$P12_PASSWORD"
  unset P12_PASSWORD
  rm -f "$P12"
  SKIP_CERT=1
fi
if [ -z "${SKIP_CERT:-}" ]; then
# Keep only the Developer ID identity (the keychain may hold other identities).
openssl pkcs12 -in "$WORK/all.p12" -passin "pass:$P12_PASSWORD" -nodes -legacy 2>/dev/null >"$WORK/all.pem" \
  || openssl pkcs12 -in "$WORK/all.p12" -passin "pass:$P12_PASSWORD" -nodes >"$WORK/all.pem"
security find-certificate -c "$CERT_NAME" -p login.keychain-db >"$WORK/cert.pem"
CERT_HASH="$(openssl x509 -in "$WORK/cert.pem" -noout -pubkey | openssl sha256)"
awk -v dir="$WORK" '/BEGIN PRIVATE KEY/ { n++; on = 1 } on { print > (dir "/key-" n) } /END PRIVATE KEY/ { on = 0 }' "$WORK/all.pem"
KEY=""
for candidate in "$WORK"/key-*; do
  if [ "$(openssl pkey -in "$candidate" -pubout 2>/dev/null | openssl sha256)" = "$CERT_HASH" ]; then KEY="$candidate"; fi
done
[ -n "$KEY" ] || { echo "     No private key for \"$CERT_NAME\" in the login keychain."; exit 1; }
openssl pkcs12 -export -legacy -inkey "$KEY" -in "$WORK/cert.pem" -passout "pass:$P12_PASSWORD" -out "$WORK/devid.p12" 2>/dev/null \
  || openssl pkcs12 -export -inkey "$KEY" -in "$WORK/cert.pem" -passout "pass:$P12_PASSWORD" -out "$WORK/devid.p12"
base64 -i "$WORK/devid.p12" | gh secret set CSC_LINK -R "$REPO" --env "$ENV_NAME"
set_value CSC_KEY_PASSWORD "$P12_PASSWORD"
unset P12_PASSWORD
fi

# 2. App Store Connect API key.
[ -f "$API_KEY_FILE" ] || { echo "2/5  Missing $API_KEY_FILE"; exit 1; }
echo "2/5  App Store Connect API key $API_KEY_ID"
set_file APPLE_API_KEY "$API_KEY_FILE"
set_value APPLE_API_KEY_ID "$API_KEY_ID"

# 3. Connection apps (GitHub and Slack sign-in), the files the local build uses.
echo "3/5  GitHub and Slack connection apps"
set_file ARDEN_GITHUB_OAUTH_CLIENT_JSON "$HOME/.arden/github-oauth-client.json"
set_file ARDEN_SLACK_OAUTH_CLIENT_JSON "$HOME/.arden/slack-oauth-client.json"

# 4. Issuer ID.
echo "4/5  Opening App Store Connect. Copy the Issuer ID shown above the key list."
open "https://appstoreconnect.apple.com/access/integrations/api"
read -r -p "     Issuer ID: " ISSUER
set_value APPLE_API_ISSUER "$ISSUER"

# 5. Cloudflare R2 upload key (bucket arden-releases, served at downloads.fromarden.com).
echo "5/5  Opening Cloudflare R2 API tokens. Create an Object Read & Write token"
echo "     for the bucket arden-releases. Cloudflare shows its two keys once."
open "https://dash.cloudflare.com/?to=/:account/r2/api-tokens"
read -r -p "     Access Key ID: " R2_ID
set_value R2_ACCESS_KEY_ID "$R2_ID"
read -r -s -p "     Secret Access Key: " R2_SECRET; echo
set_value R2_SECRET_ACCESS_KEY "$R2_SECRET"
unset R2_SECRET

echo
echo "Done. Secrets on $REPO ($ENV_NAME):"
gh secret list -R "$REPO" --env "$ENV_NAME"
