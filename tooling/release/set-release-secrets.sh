#!/usr/bin/env bash
# Sets the seven GitHub Actions secrets the release workflow needs
# (.github/workflows/release.yml, docs/releasing.md). Run it yourself; it
# prompts for what only you have and never prints a secret.
set -euo pipefail

REPO="${REPO:-esceptico/arden-app}"
KEY_DIR="$HOME/.appstoreconnect/private_keys"

command -v gh >/dev/null || { echo "Install the GitHub CLI (gh) first."; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run: gh auth login"; exit 1; }

echo "Setting release secrets on $REPO"
echo

# 1. Developer ID certificate (.p12) + its password
echo "1/4  Export your certificate first: Keychain Access → My Certificates →"
echo "     right-click \"Developer ID Application: Timur Ganiev\" → Export → .p12"
read -r -p "     Path to the .p12 [~/Downloads/arden-devid.p12]: " P12
P12="${P12:-$HOME/Downloads/arden-devid.p12}"
P12="${P12/#\~/$HOME}"
[ -f "$P12" ] || { echo "     Not found: $P12"; exit 1; }
base64 -i "$P12" | gh secret set CSC_LINK -R "$REPO"
read -r -s -p "     The password you set when exporting it: " P12_PASSWORD; echo
printf '%s' "$P12_PASSWORD" | gh secret set CSC_KEY_PASSWORD -R "$REPO"
unset P12_PASSWORD

# 2. App Store Connect API key (.p8) + its ID
KEY_FILE="$(ls "$KEY_DIR"/AuthKey_*.p8 2>/dev/null | head -1 || true)"
[ -n "$KEY_FILE" ] || { echo "2/4  No AuthKey_*.p8 in $KEY_DIR"; exit 1; }
KEY_ID="$(basename "$KEY_FILE" .p8)"; KEY_ID="${KEY_ID#AuthKey_}"
echo "2/4  Using API key $KEY_ID"
gh secret set APPLE_API_KEY -R "$REPO" < "$KEY_FILE"
printf '%s' "$KEY_ID" | gh secret set APPLE_API_KEY_ID -R "$REPO"

# 3. Issuer ID
echo "3/4  Issuer ID: App Store Connect → Users and Access → Integrations (above the key list)"
read -r -p "     Issuer ID: " ISSUER
printf '%s' "$ISSUER" | gh secret set APPLE_API_ISSUER -R "$REPO"

# 4. Cloudflare R2 upload key (bucket arden-releases, served at downloads.fromarden.com)
echo "4/4  Cloudflare → R2 → Manage API tokens → the \"arden-releases CI upload\" token."
echo "     Cloudflare shows its two keys once, right after you create it."
read -r -p "     Access Key ID: " R2_ID
printf '%s' "$R2_ID" | gh secret set R2_ACCESS_KEY_ID -R "$REPO"
read -r -s -p "     Secret Access Key: " R2_SECRET; echo
printf '%s' "$R2_SECRET" | gh secret set R2_SECRET_ACCESS_KEY -R "$REPO"
unset R2_SECRET

echo
echo "Done. Secrets on $REPO:"
gh secret list -R "$REPO"
echo
echo "You can now delete $P12."
