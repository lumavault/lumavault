#!/usr/bin/env bash
# Archives the iOS Cinema app and uploads it to App Store Connect for TestFlight.
# Needs Signing.local.xcconfig with the team ID, Xcode signed in to that team's Apple account,
# and an App Store Connect app record for xyz.lumavault.cinema. Each upload gets a timestamp build number, since TestFlight refuses repeats.
# Steps for the whole flow are in docs/TESTFLIGHT.md.
set -euo pipefail

cd "$(dirname "$0")/.."
if [[ ! -f Signing.local.xcconfig ]]; then
  echo "Missing Signing.local.xcconfig. Create it with: DEVELOPMENT_TEAM = <your Apple team ID>" >&2
  exit 1
fi
# The app compiles against generated API code, which is not in git.
make -C ../../.. core/gen/.proto-stamp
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
