#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
mise install java@temurin-21 node@22
JAVA_HOME="$(mise where java@temurin-21)"
export JAVA_HOME
export ANDROID_HOME="${ANDROID_HOME:-$HOME/opt/android-sdk}"

tools_dir="$ANDROID_HOME/cmdline-tools"
sdkmanager="$tools_dir/latest/bin/sdkmanager"
if [[ ! -x "$sdkmanager" ]]; then
  mkdir -p "$tools_dir"
  scratch="$(mktemp -d "$tools_dir/.install.XXXXXX")"
  trap 'rm -rf -- "$scratch"' EXIT
  curl -fsSL --retry 3 -o "$scratch/tools.zip" \
    https://dl.google.com/android/repository/commandlinetools-linux-14742923_latest.zip
  # This is the checksum published in Google's SDK repository index for this archive.
  printf '%s  %s\n' 48833c34b761c10cb20bcd16582129395d121b27 "$scratch/tools.zip" | sha1sum --check
  unzip -q "$scratch/tools.zip" -d "$scratch"
  mv -T "$scratch/cmdline-tools" "$tools_dir/latest"
fi

# sdkmanager closes the pipe when it finishes; ignore the resulting SIGPIPE from yes.
(set +o pipefail; yes | "$sdkmanager" --sdk_root="$ANDROID_HOME" --licenses)
"$sdkmanager" --sdk_root="$ANDROID_HOME" "platform-tools" "platforms;android-36" "build-tools;36.0.0"
