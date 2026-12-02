# LK Chats quick start

[Install LK Chats on Android or Windows](LK.md), then connect Tailscale to reach your paired computers. LK Chats controls native agent sessions. It does not show the old company board or ask agents to attend a meeting.

![LK Chats navigation: Sessions, Needs you, Dashboard and Standup](lk-screenshots/tabs.png)

The guide screenshots hide private session and machine details.

## Find or start a session

**Sessions** opens by default. The list groups saved connections under **PC** or **Server** and shows recently active sessions first, with a **Pinned** section above **Recent**. The chips are **All**, **Working**, **PC** and **Server**. Use the magnifier to search by title, project, machine or session ID. Desktop opens the session beside the list; on a phone use **Back to sessions** to return.

- Each row shows the project, machine, status and relative activity time. Orange means the session needs input; a spinner means working; blue means an unread reply; hollow means idle; red means failed.
- A session visible through more than one Server connection gets one row. **CTO** and **ops** tags identify the lanes that own those sessions. Account 2 is a provider choice under Server, not a machine.
- Open **Sessions → + New**, choose a **Project**, then choose a **Machine** and **Provider**. OMP is selected when available. Server can also offer **Claude Code**, **Codex**, and their **account 2** variants. Check the shown destination folder, tap **Open composer**, then type your first message and tap **Send**. Only regular connections can start a session; fleet and ops are for existing work.
- Tap **⋮ → Pin**, or hold a row and choose **Pin**. Pins stay on this device and keep their place in the Pinned section even when an agent needs you.
- To take over an existing CTO session, send a message in its chat. Reading alone does not take over the job. Send `/release` in that chat to hand it back. For a direct request to the server operator, search for **Main · server**.

## Use the conversation

- **Live in terminal — view only** means another OMP process holds the session. Reply or stop in that terminal, or let it release the session and wait for LK Chats to offer the controls. An unverified writer is view only too.
- Use the **⋮** menu for **Rename**, **Model & mode**, **Pin** and **Delete** when supported. The model and reasoning effort apply to the next message. For ACP sessions, **Delete** may only hide the session from the bridge; its confirmation explains the effect.
- Tap **Stop** to interrupt a running turn. **Queue** waits for the turn to end; harnesses that support **Steer** can receive the message during the turn. Use **+** for attachments where supported.
- To send later on a timed-message connection, type the message and use the chevron beside **Send**. Choose **Send in…** or **Steer in…**, then **5**, **10**, **15**, **30 min**, or **Custom**. The server keeps the schedule when you close the app. The countdown opens **Edit schedule**, **Send now**, and **Cancel schedule**.
- Tool calls start folded. Tap their heading for the input and output; a large result may offer **Show full output**. Thinking starts open. When scrolled up, **↓ New activity** jumps to the latest messages. The transcript and composer support mixed Hebrew and English text.
- For an early stop, the conversation shows the reported reason and may offer **Continue** without replacing your draft. A turn that ended normally without text says **Finished without a message**.

## Needs you

**Needs you** counts pending native questions and permissions from all paired connections, including Server's CTO and ops lanes. Choose **Answer** to open the question card. Enter or select the answer and tap **Send answer**. For an OMP form you can leave fields blank or choose **Skip**. For a permission, choose **Allow once** or **Deny** in the tab or in the conversation. The response goes to the daemon that issued the request. The composer and its draft return after the request is resolved.

For Android alerts and background setup see [Android notifications](ANDROID_NOTIFICATION_GUIDE.md#lk-chats-alerts).

## Dashboard and Standup

![LK Chats Dashboard with Working now, Machines and limits, and Recent](lk-screenshots/home-grid.png)

- **Dashboard → Working now** shows running sessions, machine and lane, the latest reported step, and elapsed time. Tap the row to view it. **Stop** requires a current turn and confirmation. **Recent** shows the eight latest sessions.
- **Machines & limits** reports PC and Server once each, with CPU, memory and disk space when available. Subscription limits are pooled by provider on current bridges; those bridges do not expose the usage of each individual account.
- **Standup** reads recent activity from paired daemons. Select **Last 24 hours** or **Last 7 days** and **Refresh** to reread. **Done** is the latest completed reply excerpt, **In progress** is a current turn or reported step, and **Blocked** is a pending native request or failed turn. Tap a session to see the source. It reads up to 24 of the latest messages for up to 12 sessions per connection and reports unavailable connections or transcripts. It does not send a prompt or run a model. Child-agent work is shown only through tool activity in the session transcript.

## Voice and app settings

- **Dictate a draft:** Hold the microphone beside **Send** while speaking, then release. Review the text after **Transcribing…**, then tap **Send**. Releasing the microphone does not send it. Set **Appearance → Dictation language** to English or Hebrew in App settings.
- **Read a reply:** Tap the speaker below the reply. For an open OMP session, **⋮ → Auto-read replies** saves the choice on this device. A local text-to-speech voice is required.
- **Live:** Tap the phone icon in an OMP session, then speak when it says **Listening**. Pausing submits the utterance to that session and Live reads the reply aloud. **Mute**, **Interrupt** and **Hang up** control audio. Leaving the session ends Live without stopping work OMP already accepted. Android's **Download offline speech** prepares the chosen language for the on-device recognizer.
- The **App settings** gear is in each tab header. **Appearance** controls dark/light theme and chat text size. **Notifications** controls attention and session outcome alerts.
- Under **App settings → Machines**, PC and Server have separate cards. Server lists its underlying connections, each with its own login and connection controls. Use **Add connection** (or **Add manually** for your first one), then **Test connection → Save machine**. Pairing is per device. To pair a phone from your desktop, choose **Pair a phone** on a connection and scan the QR from App settings on the phone.
- On Android, **Back** closes the current sheet or settings first. It returns from a conversation or another tab to **Sessions**, then exits from the Sessions list.
