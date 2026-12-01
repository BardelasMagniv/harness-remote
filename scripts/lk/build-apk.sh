#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
JAVA_HOME="$(mise where java@temurin-21)"
node_home="$(mise where node@22)"
export JAVA_HOME
export PATH="$node_home/bin:$JAVA_HOME/bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/opt/android-sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export VITE_LK_SHELL=1 LK_APP_ID=ai.harness.remote.lk LK_APP_NAME="LK Chats"

root="$(cd "${1:-$HOME/code/wt/hr-chat-shell}" && pwd)"
sha="$(git -C "$root" rev-parse --short=12 HEAD)"
build_tools="$ANDROID_HOME/build-tools/36.0.0"
out_dir="$HOME/ux/apk"
apk="$out_dir/lk-chats-$sha.apk"

(
  cd "$root/web"
  npm ci --no-audit --no-fund
  npm run build
  if [[ ! -d android ]]; then
    # cap add derives both namespace and Java source paths from appId. Keep those upstream.
    LK_APP_ID=ai.harness.remote LK_APP_NAME="Harness Remote" npx --no-install cap add android
  fi
  npx --yes @capacitor/assets@3.0.5 generate --android --assetPath public \
    --iconBackgroundColor '#FFFFFF' --iconBackgroundColorDark '#FFFFFF'
  npm run cap:sync:android
  node scripts/set-lk-android-identity.mjs
)

cd "$root"
read -r version version_code < <(node -e '
  const {version} = require("./web/package.json");
  const [major, minor, patch] = version.split(".").map(Number);
  console.log(version, major * 10000 + minor * 100 + patch);
')
node web/scripts/sync-android-version.mjs "$version" "$version_code"
(cd web/android && bash ./gradlew assembleRelease --stacktrace --no-daemon --max-workers=2)

# The single keypair is shared by builds from every LK worktree. Never regenerate it if a
# credential is missing: a new key would prevent installing updates over existing LK installs.
(
  umask 077
  config_dir="$HOME/.config/lk-chats"
  mkdir -p "$config_dir"
  exec 9>"$config_dir/.signing.lock"
  flock 9
  keystore="$config_dir/lk-chats.jks"
  key_env="$config_dir/keystore.env"
  if [[ ! -e "$keystore" && ! -e "$key_env" ]]; then
    key_tmp="$(mktemp -d "$config_dir/.key.XXXXXX")"
    trap 'rm -rf -- "$key_tmp"' EXIT
    LK_KEYSTORE_PASSWORD="$(openssl rand -hex 32)"
    export LK_KEYSTORE_PASSWORD
    keytool -genkeypair -storetype JKS -keystore "$key_tmp/lk-chats.jks" \
      -storepass:env LK_KEYSTORE_PASSWORD -keypass:env LK_KEYSTORE_PASSWORD \
      -alias lk-chats -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=LK Chats"
    printf 'LK_KEYSTORE_PASSWORD=%s\n' "$LK_KEYSTORE_PASSWORD" > "$key_tmp/keystore.env"
    mv "$key_tmp/keystore.env" "$key_env"
    mv "$key_tmp/lk-chats.jks" "$keystore"
    rmdir "$key_tmp"
    trap - EXIT
  fi
  if [[ ! -f "$keystore" || ! -f "$key_env" || "$(stat -c %a "$key_env")" != 600 ]]; then
    printf '%s\n' "Restore the LK signing keystore and its mode-600 password file in $config_dir." >&2
    exit 1
  fi
  IFS= read -r credential < "$key_env"
  [[ "$credential" == LK_KEYSTORE_PASSWORD=?* ]]
  export LK_KEYSTORE_PASSWORD="${credential#*=}"

  mkdir -p "$out_dir"
  apk_tmp="$(mktemp -d "$out_dir/.sign.XXXXXX")"
  trap 'rm -rf -- "$apk_tmp"' EXIT
  "$build_tools/apksigner" sign --ks "$keystore" --ks-key-alias lk-chats \
    --ks-pass env:LK_KEYSTORE_PASSWORD --key-pass env:LK_KEYSTORE_PASSWORD \
    --out "$apk_tmp/lk-chats.apk" web/android/app/build/outputs/apk/release/app-release-unsigned.apk
  "$build_tools/apksigner" verify "$apk_tmp/lk-chats.apk"
  mv -f -- "$apk_tmp/lk-chats.apk" "$apk"
)
printf '%s\n' "$apk"
