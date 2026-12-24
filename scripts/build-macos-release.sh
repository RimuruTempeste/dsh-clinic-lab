#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

build_root="$repo_root/build/macos-release"
runtime_root="$build_root/runtimes"
stage_root="$build_root/stage"
package_root="$stage_root/ClinicLab"
output_root="$repo_root/dist"
zip_path="$output_root/ClinicLab-macOS.zip"

rm -rf "$build_root"
mkdir -p "$package_root" "$runtime_root" "$output_root"

while IFS= read -r -d '' relative; do
  source="$repo_root/$relative"
  [[ -f "$source" ]] || continue
  destination="$package_root/$relative"
  mkdir -p "$(dirname "$destination")"
  cp -p "$source" "$destination"
done < <(git -C "$repo_root" -c core.quotepath=false ls-files -z --cached --others --exclude-standard)

cp "$repo_root/先读我-macOS.txt" "$package_root/先读我.txt"

runtime_dir="$runtime_root/shared"
mkdir -p "$runtime_dir"
cp "$repo_root/runtime/package.json" "$repo_root/runtime/package-lock.json" "$runtime_dir/"
(
  cd "$runtime_dir"
  npm ci --no-audit --no-fund --ignore-scripts
)

mac_runtime="$package_root/mac-runtime"
mkdir -p "$mac_runtime"
cp "$repo_root/runtime/package.json" "$repo_root/runtime/package-lock.json" "$mac_runtime/"
for arch in arm64 x64; do
  rm -rf "$runtime_dir/node_modules/electron/dist" "$runtime_dir/node_modules/electron/path.txt"
  npm_config_arch="$arch" node "$runtime_dir/node_modules/electron/install.js"
  cp -R "$runtime_dir/node_modules/electron/dist" "$mac_runtime/electron-$arch"
done

cp -R "$runtime_dir/node_modules" "$mac_runtime/node_modules"

# Electron executables live in their architecture directories; the shared tree only
# needs the JavaScript modules and both sherpa-onnx native packages.
rm -rf "$mac_runtime/node_modules/electron"

sherpa_version="$(
  node -p "require('$repo_root/runtime/package-lock.json').packages['node_modules/sherpa-onnx-node'].optionalDependencies['sherpa-onnx-darwin-arm64']"
)"
pack_root="$build_root/npm-packages"
mkdir -p "$pack_root"
for arch in arm64 x64; do
  package_name="sherpa-onnx-darwin-$arch"
  package_file="$(
    cd "$runtime_dir"
    npm pack "$package_name@$sherpa_version" --pack-destination "$pack_root" --silent
  )"
  target="$mac_runtime/node_modules/$package_name"
  rm -rf "$target"
  mkdir -p "$target"
  tar -xzf "$pack_root/$package_file" --strip-components=1 -C "$target"
done

for arch in arm64 x64; do
  app="$mac_runtime/electron-$arch/Electron.app/Contents/MacOS/Electron"
  [[ -x "$app" ]] || { echo "Missing Electron executable: $app" >&2; exit 1; }
  if [[ "$arch" == "x64" ]]; then
    macho_arch="x86_64"
  else
    macho_arch="$arch"
  fi
  lipo "$app" -verify_arch "$macho_arch"
done

for required in \
  "mac-runtime/node_modules/sherpa-onnx-node/package.json" \
  "mac-runtime/node_modules/sherpa-onnx-darwin-arm64/package.json" \
  "mac-runtime/node_modules/sherpa-onnx-darwin-x64/package.json"; do
  [[ -f "$package_root/$required" ]] || {
    echo "Missing required runtime file: $required" >&2
    exit 1
  }
done

find "$package_root" \
  \( -name "secrets.json" -o -name "settings.json" -o -name ".env" -o -name ".env.*" \
     -o -name "recordings" -o -name "books" -o -name ".venv" \) \
  -not -path "*/mac-runtime/node_modules/*" -print

rm -f "$zip_path"
ditto -c -k --sequesterRsrc --keepParent "$package_root" "$zip_path"

size="$(stat -f%z "$zip_path")"
if (( size < 100000000 )); then
  echo "Release ZIP is unexpectedly small: $size bytes" >&2
  exit 1
fi

hash="$(shasum -a 256 "$zip_path" | awk '{print $1}')"
printf '%s  ClinicLab-macOS.zip\n' "$hash" > "$output_root/SHA256SUMS-macOS.txt"
echo "Created $zip_path ($size bytes)"
echo "SHA256 $hash"
