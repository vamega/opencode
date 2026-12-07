#!/usr/bin/env bash
# Package the native host CLI for machines without a development environment.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
: "${OUTPUT_DIR:?set OUTPUT_DIR to an absolute output directory}"
: "${LIBTAILSCALE_INCLUDE_DIR:?set LIBTAILSCALE_INCLUDE_DIR to the native headers directory}"
: "${LIBTAILSCALE_SO_PATH:=${LIBTAILSCALE_PATH:?supply the native libtailscale shared library}}"
export LIBTAILSCALE_SO_PATH
license=${LIBTAILSCALE_LICENSE:-"$LIBTAILSCALE_INCLUDE_DIR/LICENSE"}
case "$OUTPUT_DIR" in /*) ;; *) echo 'OUTPUT_DIR must be absolute' >&2; exit 1 ;; esac
cd "$root"
platform=$(node -p 'process.platform')
arch=$(node -p 'process.arch')
case "$platform-$arch" in darwin-arm64|linux-x64|linux-arm64) ;; *) echo "Unsupported target: $platform-$arch" >&2; exit 1 ;; esac
test -r "$license" && test -r "$LIBTAILSCALE_SO_PATH" && test -r "$LIBTAILSCALE_INCLUDE_DIR/tailscale.h" || { echo 'Missing native build input' >&2; exit 1; }
test "bun@$(bun --version)" = "$(node -p 'require("./package.json").packageManager')" || { echo 'Install the Bun version pinned in package.json' >&2; exit 1; }
mkdir -p "$OUTPUT_DIR"
stage=$(mktemp -d "$OUTPUT_DIR/.opencode-release.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
HUSKY=0 bun install --frozen-lockfile --filter opencode --filter @opencode/cli --filter @opencode/app
cd packages/cli
binding=$(node -p 'require("node:path").dirname(require.resolve("tailscale-js"))')
node "$binding/scripts/build.mjs"
export TAILSCALE_JS_ADDON_PATH="$binding/build/tailscale.node"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"
export OPENCODE_CHANNEL=tailscale
bun run script/build.ts --single --skip-install --embed-tailscale --outdir="$stage/build"
mv "$stage/build/cli-$platform-$arch/bin/opencode" "$stage/opencode"
cp "$root/LICENSE" "$stage/LICENSE"
cp "$license" "$stage/LICENSE.libtailscale"
archive="opencode-tailscale-$platform-$arch.tar.gz"
cd "$stage"
# COPYFILE_DISABLE avoids AppleDouble sidecars when this runs on Darwin.
COPYFILE_DISABLE=1 tar -czf "$archive" opencode LICENSE LICENSE.libtailscale
if [[ "$platform" == darwin ]]; then
  shasum -a 256 "$archive" > "$archive.sha256"
else
  sha256sum "$archive" > "$archive.sha256"
fi
mv "$archive" "$archive.sha256" "$OUTPUT_DIR/"
printf 'Built %s/%s\n' "$OUTPUT_DIR" "$archive"
