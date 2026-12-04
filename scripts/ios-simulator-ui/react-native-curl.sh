#!/usr/bin/env bash
# Apply bounded transport recovery only to locked, official React Native archives.
set -euo pipefail
real=${ONESA_REAL_CURL:?real curl is required}
version=${ONESA_REACT_NATIVE_VERSION:?locked React Native version is required}
[[ "$real" = /* && -x "$real" && "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
for argument in "$@"; do
  for host in repo.reactnative.dev repo1.maven.org repo.maven.apache.org; do
    for component in core dependencies; do
      for configuration in debug release; do
        url="https://$host/maven2/com/facebook/react/react-native-artifacts/$version/react-native-artifacts-$version-reactnative-$component-$configuration.tar.gz"
        if [[ "$argument" == "$url" ]]; then
          # RN's Ruby downloader writes a temporary file and validates checksums
          # before publishing the shared cache. Preserve both behaviours.
          exec "$real" --fail --proto '=https' --proto-redir '=https' \
            --connect-timeout 20 --max-time 150 --speed-limit 1024 --speed-time 45 \
            --retry 2 --retry-all-errors --retry-max-time 240 "$@"
        fi
      done
    done
  done
done
# Do not alter unrelated CocoaPods traffic or RN's checksum probing.
exec "$real" "$@"
