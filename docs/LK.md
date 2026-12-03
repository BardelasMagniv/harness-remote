# Build LK Chats

LK Chats installs alongside Harness Remote rather than replacing it. It has its own saved
connections and preferences; pair LK Chats with your bridge separately. See the
[four-tab quick start](LK_CHATS_GUIDE.md).

## Android on ax42

One-time setup, as `kfir` (no `sudo`):

```sh
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
cd <LK-source-worktree>
heavy bash scripts/lk/setup-android.sh
```

Setup installs Node 22 and Temurin 21 with mise, accepts the Android SDK licenses, and installs
the command-line tools, platform-tools, platform 36 and build-tools 36.0.0 under `~/opt/android-sdk`.

Build from a clean, dedicated worktree at the release commit:

```sh
heavy bash scripts/lk/build-apk.sh <LK-source-worktree>
```

The script prints the signed APK path:
`~/ux/apk/lk-chats-<gitsha>.apk`. To check it, run:

```sh
~/opt/android-sdk/build-tools/36.0.0/aapt2 dump badging <apk>
```

Look for package `ai.harness.remote.lk`, label `LK Chats`, and release version `3.12.6`.
This release adds the [CTO notification switch](LK_CHATS_GUIDE.md#notifications-on-this-device),
[elevation cards](LK_CHATS_GUIDE.md#elevated-permissions), and the
[Timed OMP destination](LK_CHATS_GUIDE.md#start-a-timed-server-session).
The first successful build creates
`~/.config/lk-chats/lk-chats.jks` and the mode-600 password file
`~/.config/lk-chats/keystore.env`. Keep a secure backup of **both** files outside Git. Android only
accepts an update signed by the original key.

For the owner’s ADB configuration build, run `LK_WEBVIEW_DEBUG=1 heavy bash scripts/lk/build-apk.sh <LK-source-worktree>`.
That enables Chrome WebView inspection only for LK Chats. Use only on a trusted device with
authorized ADB access: an attached debugger can inspect app data and control the WebView.
Leave the flag unset on builds not intended for debugging.

The Server Main bridge supplies Grok and Cursor limits through its existing `/v1/usage` route and
OMP's read-only usage command. Configure `LK_GROK_USAGE_CREDENTIAL_ID` and
`LK_CURSOR_USAGE_CREDENTIAL_ID` on that bridge if OMP has more than one account for either provider.
Use the matching local IDs shown by `omp usage accounts`; if the configured account is missing,
its limits are **Unavailable**, not taken from a different account. Credentials and Collab links
stay on the machine. Use LK Chats 3.12.4 or later on any founder device that opens enrolled chats,
and 3.12.5 or later to receive Owner alerts.

The Android build copies the native notification sources from `web/native-android` using
`web/scripts/sync-native-live-events.mjs`; add new native notification sources to that list.

To install or update LK Chats, run this from the machine already connected to your phone over ADB:

```sh
adb -s 100.99.16.47:5555 install -r <apk>
```

Open **LK Chats** from the launcher. If an external QR scanner offers both apps for a pairing
link, choose **LK Chats**. You can also scan from within the app when pairing.

## Windows

Push the `lk-chats-release-*` release branch to the fork. In [GitHub Actions][actions], open
**Build LK Chats for Windows**, select the successful run for that branch, and download its
`lk-chats-windows-<full-gitsha>` artifact. Extract the ZIP and open
`LK-Chats-<version>-win-x64-unsigned.exe`. If Windows shows SmartScreen, confirm this is the
installer you just downloaded before choosing **More info → Run anyway**. Launch **LK Chats**
from the Start menu.

For the owner’s PC, run `powershell -File scripts/lk/pc-install-when-idle.ps1 -Installer <downloaded-exe>`.
It waits for ten minutes without input, then runs `pc-install.ps1`. Run the latter directly
only if the PC's sessions are idle. The helper upgrades silently, preserves the PC daemon's
`pc` name, launches with loopback-only browser debugging, and verifies the authenticated
machine endpoint on port 4097. LK Chats does not check for upstream Harness Remote updates.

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

For terminal-owned OMP chats, use a bridge with the writer guard and OMP 19.3.0 or later. The
guard checks OMP's local write lease and live Collab hosts without opening the session in ACP.
The LK desktop uses the paired PC connection and OMP's default encrypted Collab relay when a
terminal shares control. The app can then send a prompt, stop a turn, and answer the fields
and choices Collab shares, without acquiring the terminal's lease. With no control share or
unverified ownership, the session stays view only. Model, mode and slash commands stay in the
terminal. OMP 19.4 can take the write lease when LK Chats opens an available chat; the bridge's
own lease does not make its chat view only.

The renderer reads pending questions and permissions from the attached bridge on open and when
the app returns to the foreground. Update both the app and OMP bridge for rich `ask` forms,
preselected values, and partial answers. Older bridges show plain question cards if they
support `ask` at all. See the
[phone steps](LK_CHATS_GUIDE.md#needs-you) for answering.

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

The Dashboard shows PC and Server once each, even when Server has multiple paired daemons.
Machine statistics and subscription limits require a daemon with telemetry support. It caches
measurements for ten seconds and returns aggregate Claude and Codex pool availability and
the configured Grok and Cursor subscription percentages, never credentials. Grok's source is
xAI's authenticated `/v1/billing` response; Cursor's source is the authenticated Cursor plan
dashboard. Neither meter tracks the separate Cursor Cloud Agents service. Free disk means the PC user's Windows volume or the Linux
root filesystem. The native Needs you and Zoom panels do not need a separate service. Zoom
uses the same paired daemon session, attention and message routes as the rest of LK Chats.
The illustrated rooms and Two-ink print come from Agent Standup's built-in cast
([MIT license notice](../web/src/lk/standup-art.ts)); its Cats pack is CC0. No Agent Standup
server, translation provider or transcription request is involved in Zoom. Device speech uses
Electron Web Speech on Windows and Android's native offline text-to-speech engine on phones.
Optional Kokoro and Supertonic English audio comes from the owner-only tailnet Zoom endpoint
on port `8452`, which accepts only the app's generic status captions. Neither model supports
Hebrew, so Zoom falls back to the device. Cartoon babble is synthesized on-device. Radio
uses Radio France streams only when selected. Zoom never speaks identifiers, titles, commands,
or paths. Local video export excludes raw shared tool output, session names, custom pictures, and radio.
On Windows, daemon requests go through Electron's main process; the renderer's Network tab
does not show those requests.

To check Zoom startup, playback and the desktop and phone layouts on ax42, run this from `web/`:

```sh
PUPPETEER_CORE="$HOME/.local/lib/lkrec/node/node_modules/puppeteer-core" \
  heavy node tests/standup-startup.test.mjs
```

Set `ZOOM_PROOF_DIR` to an existing directory to save the redacted 390, 1264 and 1440 pixel
captures. The browser test instruments Web Speech and the Android bridge; it is not a check of audible sound on
Windows or Android. For playback logic alone, run `heavy node --test src/lk/zoom-playback.test.mjs`.
For export proof, the same browser test saves a synthetic `zoom-proof.mp4` or `.webm` to the proof directory; inspect its video and audio tracks with `ffprobe` on ax42.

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
