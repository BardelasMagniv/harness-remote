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

The Android build copies the native notification sources from `web/native-android` using
`web/scripts/sync-native-live-events.mjs`; add new native notification sources to that list.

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

## Chat and bridge compatibility

Company history and alerts use the private Paperclip gate over Tailscale. The gate needs to serve
`GET /lk/runs` (opaque `before` cursor and `historyLimited` flag), `GET /lk/runs/<uuid>/transcript` (chronological text), and
`GET /lk/live` with task goal numbers, the current CEO session ID and alerts. These reads use
the same app origins as `/lk/live` and require no new app secret. The CEO chat itself requires
the separately paired ax42 OMP bridge on port 4900. See the [Company walkthrough](LK_CHATS_GUIDE.md#follow-company-work).

For terminal-owned OMP chats, use a bridge with the writer guard and OMP 19.3.0 or later. The
guard checks OMP's local write lease and live Collab hosts without opening the session in ACP.
Terminal-owned chats stay readable, but LK Chats cannot send, stop, or change their model or
mode until the terminal releases them. If the bridge cannot determine ownership, it keeps the
session view only. OMP 19.4 can take the write lease as soon as LK Chats opens an available
chat. A lease held by the bridge's own open session doesn't make the chat view only.

The renderer reads pending questions and permissions from the attached bridge on open and when
the app returns to the foreground. Update both the app and OMP bridge for rich `ask` forms,
preselected values, and partial answers. Older bridges show plain question cards if they
support `ask` at all. See the
[phone steps](LK_CHATS_GUIDE.md#find-a-chat-or-reply) for answering.

OMP 19.3.0 and 19.4.0 send the original form in the `ask` tool call. The separate ACP
elicitation request supplies plain-text context and the answer schema. LK uses the original
layout for display and the schema for replies; if the original is unavailable, LK shows the
message and schema instead. LK omits empty answers even when the schema marks them required.

ACP bridges can put `turnCompletion: { stopReason?, errorMessage? }` on `session.updated`.
LK uses that detail for **Stopped** notices. Normal `end_turn` with no text shows **Finished
without a message**, without a **Continue** button. For older bridges or a missed event, LK
uses the turn status and transcript to show the reason it can establish.

Update both LK Chats and its machine daemon for reasoning levels on models outside the daemon's
first catalog pass. LK Chats asks the daemon for the selected model's levels; it only offers
levels advertised by the harness and applies the selected level with the next message. The
daemon must be restarted after its code is updated. Wait for live turns and questions to settle
first: restarting the daemon interrupts them. Existing saved chats are not migrated.

Home machine health and subscription limits require an updated daemon on each machine. The
daemon caches readings for ten seconds and returns only aggregate Claude and Codex quotas; no
account names or credentials are returned. Free disk is measured on the Windows user volume or
the Linux root filesystem. Company actions require the separate Company gate; on older gates
the app opens the Company page instead.

## Voice service

The LK builds allow microphone access only for their main app page. On Android and Windows,
draft dictation sends the recorded phrase as WebM/Opus to the private ax42 transcription
service over Tailscale (`https://ax42.tail833b45.ts.net:8447/v1/stt`). Windows Live uses the same
service. Android Live first tries on-device recognition, then uses private Whisper for the rest
of the call if the Android recognizer or language pack is unavailable. Whisper Live detects
pauses and automatically recognizes Hebrew or English. It does not use Google's network
recognizer. Both platforms use a device voice for read-aloud. Live sends recognized text through
the open OMP chat’s existing bridge. It does not use a separate agent or require a Codex sign-in.
Leaving the chat or backgrounding the app ends the Live call and releases its microphone.
Android reuses one recognizer across completed utterances and closes it on activity pause or
stop. The native plug-in also releases the recognizer if the Live screen stops checking in
for six seconds.

[actions]: https://github.com/BardelasMagniv/harness-remote/actions
