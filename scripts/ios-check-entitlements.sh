#!/usr/bin/env bash
# Fails unless the archived app, its Share Extension AND its calendar widget carry the shared
# keychain group in their code signature. Export (App Store signing) copies
# entitlements from the archived signature, so if they're missing here the
# TestFlight build ships without them and the Share Extension can't read the
# receipt share token. Used by ios-compile.yml and ios-testflight.yml.
set -euo pipefail
APP="${1:?usage: ios-check-entitlements.sh path/to/App.app}"
GROUP="6RTNUZR7K5.com.mrlukedevans.live.shared"
EXT="$APP/PlugIns/ShareExtension.appex"
WIDGET="$APP/PlugIns/LivWidget.appex" # the calendar widget reads its snapshots from the same group

[ -d "$EXT" ] || { echo "::error::ShareExtension.appex is not embedded in $APP"; exit 1; }
[ -d "$WIDGET" ] || { echo "::error::LivWidget.appex is not embedded in $APP"; exit 1; }
for bundle in "$APP" "$EXT" "$WIDGET"; do
  ents=$(codesign -d --entitlements :- "$bundle" 2>/dev/null || true)
  if ! printf '%s' "$ents" | grep -q "$GROUP"; then
    echo "::error::$(basename "$bundle") is missing keychain group $GROUP"
    printf '%s\n' "$ents"
    exit 1
  fi
  echo "ok: $(basename "$bundle") has $GROUP"
done

# Push (IOS_NOTIFICATIONS_DESIGN.md §6, CALLS_DESIGN.md §2): the app must carry
# aps-environment, or iOS gives it no push token and calls can't ring.
app_ents=$(codesign -d --entitlements :- "$APP" 2>/dev/null || true)
if ! printf '%s' "$app_ents" | grep -q "aps-environment"; then
  echo "::error::App is missing the aps-environment (push) entitlement"
  exit 1
fi
echo "ok: App has aps-environment"

# Sign in with Apple (apple-signin.js): without it the Apple sheet fails at once.
if ! printf '%s' "$app_ents" | grep -q "com.apple.developer.applesignin"; then
  echo "::error::App is missing the Sign in with Apple entitlement"
  exit 1
fi
echo "ok: App has Sign in with Apple"
