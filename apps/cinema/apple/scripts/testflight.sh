#!/usr/bin/env bash
# Archives the iOS Cinema app and uploads it to App Store Connect for TestFlight.
# Needs Xcode signed in to the team's Apple account and an App Store Connect app record for
# com.lumavault.cinema. Each upload gets a timestamp build number, since TestFlight refuses repeats.
set -euo pipefail

cd "$(dirname "$0")/.."
build_dir="$(mktemp -d)"
trap 'rm -rf "$build_dir"' EXIT
archive="$build_dir/LumaVaultCinema.xcarchive"
build_number="$(date -u +%Y%m%d%H%M)"

xcodebuild archive \
  -project LumaVaultCinema.xcodeproj \
  -scheme LumaVaultCinema \
  -destination "generic/platform=iOS" \
  -archivePath "$archive" \
  -allowProvisioningUpdates \
  CURRENT_PROJECT_VERSION="$build_number"

xcodebuild -exportArchive \
  -archivePath "$archive" \
  -exportOptionsPlist scripts/ExportOptions.plist \
  -exportPath "$build_dir/export" \
  -allowProvisioningUpdates

echo "Uploaded build $build_number. It shows in TestFlight once App Store Connect finishes processing."
