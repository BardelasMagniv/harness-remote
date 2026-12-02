# LK Chats quick start

[Install LK Chats on Android or Windows](LK.md). Connect Tailscale to reach your company and the Team call.

![LK Chats tabs: Chats, Inbox, Tasks, Team, and Home](lk-screenshots/tabs.png)

## Find a chat or reply

Open **Chats** to see coding sessions and company agents together. Use the magnifier to search. Use **Needs you**, **Working**, **Company**, or a machine chip to narrow the list. On a wide screen, coding chats open beside the list.

- **Orange**: the agent needs you. These chats appear under **Needs you** even if they are not pinned. Open one to approve, deny, or answer above the reply box.
- **Spinner**: working. **Blue**: unread. **Hollow**: idle. **Red**: failed.
- The same OMP chat does not show twice just because both server accounts can open it. If different chats share a title, a short ID distinguishes them.
- Empty OMP startup chats are hidden when browsing. **Search** can still find one by title or session ID. Once the first prompt of an **Untitled chat** is loaded, its short title appears in the header and the list.

## Follow Company work

Open **Chats → Company** to see native OMP task chats. Tap **Paperclip runs** there or under **Team → Company** for read-only history. Runs are grouped by agent, newest first. Each title shows the LEA issue, task and goal when reported. Tap a run for its status, timestamps and messages, in order from oldest to newest. Transcripts show plain text only; you cannot reply or open links from them. LK Chats shows when a transcript is missing or truncated. Tap **Load older runs** to see more, or **Retry** if loading fails. If Paperclip reports that history is limited, some older runs may not be available.

Use **Home → Pinned → Chat with CEO** or **Chats → Company → Chat with CEO** to open the current native CEO chat. This requires Tailscale and the paired ax42 server on port 4900. If the current chat cannot be found, retry after the handoff; LK Chats does not open the retired Paperclip CEO instead.

## Continue a coding chat

Open a session from a paired computer in **Chats** to read its transcript. **Live in terminal — view only** means another OMP process still owns that chat. Reply or stop it in the terminal, or close the terminal session and wait for LK Chats to restore Send and model controls. A chat also stays view only when LK Chats cannot verify who owns it.

Tap **+ New chat** from Chats. Pick a project first, then choose an available **Machine** and **Assistant** and tap **Start chat**. Oh My Pi (OMP) is the default when available. Type your first message and tap **Send**. On Home, **Ask an agent…** lets you send the first message and open the new chat in one step. Use **+** inside the chat to attach an image when supported, or **Stop** to cancel a running turn.

To keep a chat handy, open **⋮ → Pin** in the chat or hold its row in **Chats** and tap **Pin**. Use **Unpin** the same way. Pins are saved on this device and appear on Home and in Chats, below **Needs you** and above **Recent**. A pinned chat that needs input appears only in **Needs you**, marked with a pin.

While an agent is working, **Queue** means the message waits for the current turn; **Steer** means the agent can receive it during that turn. LK uses the capability reported by the chat’s bridge. OMP offers **Queue**, not **Steer**. The **Queued** strip shows waiting messages.

On a machine with timed messages, enter your message and tap the chevron beside **Send**. Pick **Send in…** for an OMP chat or **Steer in…** for a steering-capable chat. Choose **5**, **10**, **15**, or **30 min**, or **Custom**. The server keeps the schedule even when the app closes. Tap the countdown row to **Edit schedule**, **Send now**, or **Cancel schedule**. If the agent has finished by the scheduled time, the message starts a normal turn.

Tool calls start folded into one line, even while running. Tap the line to see its input and output; large results offer **Show full output**. Thinking starts open, including in older chats. Tap its heading to fold or reopen it. Your choices stay in effect while the chat is open. Agent messages and final answers are always visible. If new content arrives while you’re scrolled up, tap **↓ New activity** just above the composer or question card to return to the bottom.

If a turn stops early, look for **Stopped** below its last activity. The notice shows the reason when the harness provides it. Tap **Continue** on the latest stopped turn to send `continue` without losing an unsent draft. A turn that ended normally without any text shows **Finished without a message**. When the agent needs you, its question or permission request takes the composer’s place, including when you reopen the chat. Choose an answer and tap **Send answer**, or choose **Allow once** or **Deny** for a permission request. Your draft returns when the request is resolved.

Tap the title to rename a coding chat. Tap the model name below the message line and choose a model. Anthropic appears first, then the OpenAI Codex subscription, then the OpenAI API and other providers. If the model offers reasoning levels, use the effort slider for your next message. A newly selected model may show **Loading reasoning levels…** briefly. If a long history stalls, tap **Retry**. Use **⋮** for **Model & mode**, **Continue on another machine**, **Handoff & lineage details**, **Outcome**, and **Open in Team** when available. **Open via other account** appears when a second account can open that chat. **Archive** and **Delete** ask for confirmation. Archiving may stop a running turn.

## Speak or listen in an OMP chat

- **Dictate a draft:** Connect Tailscale. Hold the microphone beside **Send** while speaking, then release. After **Transcribing…**, review or edit the draft and tap **Send**. Releasing the microphone does not send a chat message. If Android asks for microphone access, choose **While using the app**, then hold the button again. Choose **English** or **Hebrew** in **Home → App settings → Appearance → Dictation language**. Both Android and Windows send the recording to your private ax42 transcription service; draft dictation does not need an offline speech download.
- **Read a reply:** Tap the speaker below an agent’s reply. To hear new replies while that chat is open, turn on **⋮ → Auto-read replies**. It is off by default and saved per chat on this device. If the app reports a missing voice, install an offline English or Hebrew voice in your device’s text-to-speech settings.
- **Start Live:** Tap the phone icon in the chat header and speak when you see **Listening**. Pause after your sentence to send it to the open chat. Watch **Sending**, **Agent working**, and **Speaking** in the call screen. Live reads the reply aloud, then listens again. On Android, **Download offline speech** in Appearance prepares the selected language for on-device Live. Speak again to interrupt playback when your device supports echo cancellation, or tap **Interrupt**. Use **Mute** to disable the microphone or **Hang up** to return to the open chat. Android **Back** ends Live and returns straight to **Chats**. Leaving the chat or switching away from the app also ends Live; open it again to resume listening. Ending Live stops audio, not work already accepted by OMP.

## Inbox, Tasks, and Team

- **Inbox** shows coding chats under **Waiting for you**, then board approvals, decisions, and assigned tasks under **Company**, newest first. Tap a row to open it in the app. To approve or reject a request, open its approval row.
- **Tasks** opens your Paperclip issues. Tap **+ New task** to open the task form.
- **Team → Call** opens **Everyone**, with one character per server coding session or company agent. Tap a coding session to see its live stage. Choose **Tree** for its sub-agents, **Replay** for the timeline, **Recap** for episode details, or **Open chat** to reply. Tap **‹ Everyone** to go back. Tap a company agent in Everyone to open its chat. The room and call start silent.
- **Team → Standup**: tap **Start standup**. Below the button you’ll see **Last 24 hours** or, after you finish a standup on this device, **Since last standup** (up to 7 days). Tap **Change period**, then pick another period if needed; there’s no confirmation step. Read the first available **Blocked**, **Done**, and **Doing** captions while Server, PC and Company are checked. New updates can join without moving the one you’re reading. Participants with blockers go first among updates you haven’t opened. Tap **Listen** if your device has a local voice, **Next participant** to move on, or **Open chat / Open task** to check a source. After each source has responded or been marked unavailable, **Finish standup → Copy recap** gives you the recap and draft follow-ups. It does not wake agents, send messages, or post decisions.
- Standup labels missing or slow sources. The PC must be paired and reachable in LK Chats. The Company view includes current runs and pending board items, not historical completed runs. If the standup screen or all evidence fails to load, check Tailscale and choose **Retry**.
- **Team → Org** opens the Paperclip org view. **Team → Company** opens Paperclip runs, Overview, Goals, Projects, Routines, Approvals, Costs & budgets, Activity, Skills, Apps and Company settings.

## Home and app settings

In **Home → Ask an agent…**, tap the project and machine chip to choose **Project**, **Machine** and **Assistant**. Type a message and tap **Send**. The app remembers your route on this device; it won’t send to a different machine if that route is unavailable.

- **Needs you** is hidden when nothing is pending. Tap **Answer** to open a chat question. For a native permission, choose **Allow once** or **Deny**. For a pending Company approval, use **Details** or select and confirm **Approve** or **Reject**. If Company actions are unavailable on your connection, use **Open in Company**.
- **Working now** shows active chats and Paperclip runs, with the task and goal for Company work when reported. Tap a native task to open its chat; tap a Paperclip run to open that run’s transcript when it has a valid Paperclip run ID, or the run history otherwise. Where **Stop** is available, tap it and confirm to stop that specific run. The current step and elapsed time appear when reported.
- **CEO alerts** appears on Home when the company reports alerts. It shows the alert text and time, newest first.
- **Machines & limits** shows CPU, RAM, free disk space and reported Claude or Codex subscription limits. Offline machines are dimmed. The dashboard refreshes about every ten seconds while visible. A missing quota window is shown as unavailable, not as zero.
- **Pinned** shows **Chat with CEO** and the chats you saved on this device. **Recent** shows the eight latest chats and their outcomes when known. Tap **Continue** beside a stopped chat to send `continue` and reopen it. The Company line at the bottom opens **Team → Company**.

Tap the **App settings** gear in the Home header to open **Appearance**, **Machines**, **Notifications**, **Plugins**, and **About** on one page. **Theme** is dark by default; choose **Light** to change the app and its embedded views. In **Appearance → Text size**, choose **Small**, **Medium**, or **Large** for chat messages. To pair a phone, open **App settings → Machines** on the computer, tap the phone icon beside a machine, and scan the QR from **App settings → Machines** on the phone. **Add machine** accepts manual connection details.

On Android, **Back** first closes an open control or goes back inside the current embedded page. It then returns to the previous app screen. From a tab root it returns to **Chats**; from the Chats list it exits.

If upgrading an older Windows build that used a local file for its interface, you may need to re-add your machines in **App settings**. Your server sessions are not moved or deleted.
