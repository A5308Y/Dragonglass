#!/bin/bash
# Builds "Oura Screen Export.app": a one-line AppleScript app that runs
# screen-export/export.rb with the system Ruby. macOS grants Full Disk Access
# to apps, not scripts, so this app is what you allow in System Settings ›
# Privacy & Security › Full Disk Access. Rebuilding may make macOS ask again.
set -euo pipefail
cd "$(dirname "$0")/.."

app="${1:-$HOME/Applications/Oura Screen Export.app}"
# The previous build is deleted below, so refuse anything that isn't this app.
[[ "$app" == *"/Oura Screen Export.app" ]] || { echo "Expected a path ending in 'Oura Screen Export.app'" >&2; exit 1; }
mkdir -p "$(dirname "$app")"
rm -rf "$app"

osacompile -o "$app" -e \
  'do shell script "/usr/bin/ruby " & quoted form of POSIX path of (path to resource "export.rb")'
cp screen-export/export.rb "$app/Contents/Resources/export.rb"
plist="$app/Contents/Info.plist"
# No Dock icon while it runs.
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$plist"
# osacompile sets no bundle identifier; without one macOS can't match the Full
# Disk Access grant to the running app and denies access.
/usr/libexec/PlistBuddy -c "Delete :CFBundleIdentifier" "$plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string local.obsidian-oura.screen-export" "$plist"
# Adding files broke osacompile's signature; sign again (ad hoc, local only).
codesign --force --sign - "$app"

echo "Built $app"
