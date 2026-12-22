#!/usr/bin/env bash
# Fails unless the built app's App Intents metadata — what Siri actually reads —
# holds every Siri action and the search behind "play …" (SIRI_DESIGN.md).
# Used by ios-compile.yml.
set -euo pipefail
APP="${1:?usage: ios-check-siri.sh path/to/App.app}"
META="$APP/Metadata.appintents/extract.actionsdata"
[ -f "$META" ] || { echo "::error::No App Intents metadata in $APP"; find "$APP" -maxdepth 2 -name '*.appintents'; exit 1; }
for name in LivPlayAudioIntent LivAudioQuery LivCreateEventIntent LivCreateTaskIntent LivResumeIntent LivAddGroceriesIntent LivWriteEmailIntent TalkToLivIntent; do
  if grep -q "$name" "$META"; then echo "ok: $name"; else echo "::error::Siri metadata is missing $name"; exit 1; fi
done
