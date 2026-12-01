# Build LK Chats

LK Chats installs alongside Harness Remote rather than replacing it. It has its own saved
machines and preferences; pair LK Chats with your bridge separately.

## Android on ax42

One-time setup, as `kfir` (no `sudo`):

```sh
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
cd ~/code/wt/hr-chat-shell
heavy bash scripts/lk/setup-android.sh
```

Setup installs Node 22 and Temurin 21 with mise, accepts the Android SDK licenses, and installs
the command-line tools, platform-tools, platform 36 and build-tools 36.0.0 under `~/opt/android-sdk`.

Build from the committed source you want to package:

```sh
heavy bash scripts/lk/build-apk.sh ~/code/wt/hr-chat-shell
```

Omit the argument to use `~/code/wt/hr-chat-shell`. The script prints the signed APK path:
`~/ux/apk/lk-chats-<gitsha>.apk`. To check it, run:

```sh
~/opt/android-sdk/build-tools/36.0.0/aapt2 dump badging <apk>
```

Look for package `ai.harness.remote.lk` and label `LK Chats`. The first successful build creates
`~/.config/lk-chats/lk-chats.jks` and the mode-600 password file
`~/.config/lk-chats/keystore.env`. Keep a secure backup of **both** files outside Git. Android only
accepts an update signed by the original key.

To install or update LK Chats, run this from the machine already connected to your phone over ADB:

```sh
adb -s 100.99.16.47:5555 install -r <apk>
```

Open **LK Chats** from the launcher. If an external QR scanner offers both apps for a pairing
link, choose **LK Chats**. You can also scan from within the app when pairing.

## Windows

Push the source branch `lk-chat-shell` to the fork. In [GitHub Actions][actions], open
**Build LK Chats for Windows**, select the successful run for that branch, and download its
`lk-chats-windows-<full-gitsha>` artifact. Extract the ZIP and open
`LK-Chats-<version>-win-x64-unsigned.exe`. If Windows shows SmartScreen, confirm this is the
installer you just downloaded before choosing **More info → Run anyway**. Launch **LK Chats**
from the Start menu.

To build on another Windows machine with Node 22, use PowerShell from the repository:

```powershell
cd web
npm ci
$env:VITE_LK_SHELL = '1'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
npm run package:win -- --config scripts/lk-desktop.cjs
```

The unsigned NSIS installer is in `web/release/`. It does not replace an existing Harness Remote
installation.

## Voice service

The LK builds allow microphone access only for their main app page. Android dictation and both
platforms’ read-aloud use on-device speech services. Windows dictation and Live signaling require
the ax42 voice broker over Tailscale at `https://ax42.tail833b45.ts.net:8447`. Live passes media
directly between the device and the provider; delegated work is written through the open OMP
chat’s existing bridge. The app never handles Codex credentials. On ax42, `/opt/lkvoice/live-contract.md`
documents the broker contract and the Live health check.

[actions]: https://github.com/BardelasMagniv/harness-remote/actions
