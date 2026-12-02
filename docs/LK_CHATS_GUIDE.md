# LK Chats quick start

[Install LK Chats on Android or Windows](LK.md), then connect Tailscale to reach your paired computers. LK Chats controls native agent sessions. Standup reads their activity without asking them to join a meeting or using the old company board.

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

## Dashboard

![LK Chats Dashboard with Working now, Machines and limits, and Recent](lk-screenshots/home-grid.png)

- **Dashboard → Working now** shows running sessions, machine and lane, the latest reported step, and elapsed time. Tap the row to view it. **Stop** requires a current turn and confirmation. **Recent** shows the eight latest sessions.
- **Machines & limits** reports PC and Server once each, with CPU, memory and disk space when available. Subscription limits are pooled by provider on current bridges; those bridges do not expose the usage of each individual account.

## Standup

![Standup Call with the original illustrated rooms, session tiles and meeting controls](lk-screenshots/standup-call.png)

1. Open **Standup → Call**. Active sessions type at their desks and a raised hand means a native request needs you. Each tile shows its machine, lane tag, model when reported, and latest step. The desktop roster shortens long titles at the end; open a tile to read its full title.
2. Tap a tile to open **Spotlight** for **Done**, **Doing**, **Blocked** and **Recent steps**. Swipe the portrait on a phone, or use the arrows, to see the next participant.
3. **Open session** goes to the conversation. **Answer** opens the pending request; if it cannot be matched to the seat, it goes to **Needs you**. **Stop** appears only when the app can target a current turn and asks for confirmation.
4. **Start standup** moves through the room about every four seconds. Use **Pause**, **Resume** and **End standup**. **Recap** gives the room's updates in one place. Finishing the round opens the recap automatically.
5. **Tree** connects participants to observed helper calls. The small portraits on a tile are from those calls, not a live list of children or proof they are still working.

Use **Last 24 hours**, **Last 7 days** and **Refresh** to change what you review. Sessions appear as their connections become available; recent steps can fill in after the tiles appear. You can use **Refresh** while they load. The room checks active sessions about every 15 seconds, reads up to 24 messages per session and includes up to 12 recent idle sessions per connection. Unavailable connections or histories are reported. **Done today** counts seats with a recorded reply since midnight on your device, not assignments completed. Starting a round does not send anything or run a model.

## Voice and app settings

- **Dictate a draft:** Hold the microphone beside **Send** while speaking, then release. Review the text after **Transcribing…**, then tap **Send**. Releasing the microphone does not send it. Set **Appearance → Dictation language** to English or Hebrew in App settings.
- **Read a reply:** Tap the speaker below the reply. For an open OMP session, **⋮ → Auto-read replies** saves the choice on this device. A local text-to-speech voice is required.
- **Live:** Tap the phone icon in an OMP session, then speak when it says **Listening**. Pausing submits the utterance to that session and Live reads the reply aloud. **Mute**, **Interrupt** and **Hang up** control audio. Leaving the session ends Live without stopping work OMP already accepted. Android's **Download offline speech** prepares the chosen language for the on-device recognizer.
- The **App settings** gear is in each tab header. **Appearance** controls dark/light theme and chat text size. **Notifications** controls attention and session outcome alerts.
- Under **App settings → Machines**, PC and Server have separate cards. Server lists its underlying connections, each with its own login and connection controls. Use **Add connection** (or **Add manually** for your first one), then **Test connection → Save machine**. Pairing is per device. To pair a phone from your desktop, choose **Pair a phone** on a connection and scan the QR from App settings on the phone.
- On Android, **Back** closes the current sheet or settings first. It returns from a conversation or another tab to **Sessions**, then exits from the Sessions list.
