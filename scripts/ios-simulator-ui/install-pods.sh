#!/usr/bin/env bash
# Preserve the locked React Native build variants and its upstream SHA checks.
set -euo pipefail
dir=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$dir/../.." && pwd)
mobile="$repo/frontend/drone/mobile"
cd "$mobile"
ONESA_REACT_NATIVE_VERSION=$(node -e '
const lock=require("./package-lock.json").packages["node_modules/react-native"].version;
const installed=require("./node_modules/react-native/package.json").version;
if (!/^\d+\.\d+\.\d+$/.test(lock) || lock!==installed) process.exit(1);
process.stdout.write(lock);
')
ONESA_REAL_CURL=$(command -v curl)
[[ "$ONESA_REAL_CURL" = /* && -x "$ONESA_REAL_CURL" ]] || exit 2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ln -s "$dir/react-native-curl.sh" "$work/curl"
export ONESA_REACT_NATIVE_VERSION ONESA_REAL_CURL
PATH="$work:$PATH" pod install --project-directory=ios
