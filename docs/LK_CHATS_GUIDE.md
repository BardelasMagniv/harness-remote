# LK Chats quick start

[Install LK Chats on Android or Windows](LK.md), then connect Tailscale to reach your paired computers. LK Chats controls native agent sessions. Zoom reads their activity without asking them to join a meeting or using the old company board.

![LK Chats navigation: Sessions, Needs you, Dashboard and Zoom](lk-screenshots/tabs.png)

The guide screenshots hide private session and machine details.

## Find or start a session

**Sessions** opens by default. The list groups saved connections under **PC** or **Server**. **Pinned** and **Live in terminal** are above **Recent**. The chips are **All**, **Working**, **PC** and **Server**. To find the terminal you have open on the PC, tap **PC** and look under **Live in terminal**, or search by title or session ID. Desktop opens the session beside the list; on a phone use **Back to sessions** to return.

- Each row shows the project, machine, status and relative activity time. Orange means the session needs input; a spinner means working; blue means an unread reply; hollow means idle; red means failed.
- A session visible through more than one Server connection gets one row. **CTO** and **ops** tags identify the lanes that own those sessions. Account 2 is a provider choice under Server, not a machine.
- Open **Sessions → + New**, choose a **Project**, then choose a **Machine** and **Provider**. OMP is selected when available. Server can also offer **Claude Code**, **Codex**, and their **account 2** variants. Check the shown destination folder, tap **Open composer**, then type your first message and tap **Send**. Only regular connections can start a session; fleet and ops are for existing work.
- Tap **⋮ → Pin**, or hold a row and choose **Pin**. Pins stay on this device and keep their place in the Pinned section even when an agent needs you.
- To take over an existing CTO session, send a message in its chat. Reading alone does not take over the job. Send `/release` in that chat to hand it back. For a direct request to the server operator, search for **Main · server**.

### Start a Timed Server session

1. With Tailscale connected, go to **App settings → Machines → Add connection**.
   Use `http://100.113.127.95:5906` and the credentials issued for **Server · Timed**. Choose
   **Test connection → Save machine**. **Server · Timed** appears under **Server**. Repeat
   separately on each device you use.
2. Choose **Sessions → + New**, select your **Project**, then choose **Server · Timed** under
   **Machine**. **Provider** selects OMP. Check the folder, tap **Open composer**, and send your message.
3. A Timed session starts without admin access; requests for temporary admin appear in **Needs you**.
   Use **Server · Main** for an existing full-admin Server session or to start one with full admin.

![New session on a phone with Server · Timed and OMP selected](lk-screenshots/timed-session-picker.png)

### `omp server` — work in the full server terminal

1. Open **Windows Terminal** on your PC.
2. Enter `omp server` to open **Timed** on ax42 without admin access by default. Use `omp server --main` for **Main** with owner admin access.
3. The default project is `BIZnite`. For a different project, add its existing server folder name, for example `omp server agent-standup`.
4. Work in the normal OMP interface. Press **Ctrl+B**, then **D** to detach, and run the same command to reattach after detaching or losing the connection. `/exit` ends the session. Connection or missing-project errors do not start a local session.

Terminal sessions are **not eligible for CTO takeover**. If the terminal shares control, you can answer its shared requests in LK Chats or in the terminal. To start a separate session that can be eligible when takeover is enabled, open **Sessions → + New**, choose **Project**, choose **Server · Timed** or **Server · Main** under **Machine**, select **OMP** under **Provider**, then choose **Open composer** and **Send**.

#### עברית — עבודה בטרמינל המלא של השרת עם `omp server`

1. פתחו את **Windows Terminal** במחשב.
2. הקלידו `omp server` ולחצו Enter כדי לפתוח את **Timed** ב־ax42, ללא הרשאות ניהול כברירת מחדל. לפתיחת **Main** עם הרשאות הניהול של הבעלים, הקלידו `omp server --main`.
3. ברירת המחדל היא הפרויקט `BIZnite`. לפרויקט אחר הוסיפו את שם התיקייה הקיימת שלו בשרת, למשל `omp server agent-standup`.
4. העבודה מתבצעת בממשק OMP הרגיל. כדי להתנתק בלי לסיים לחצו **Ctrl+B** ואז **D**. אחרי ניתוק הריצו שוב את אותה פקודה כדי לחזור לסשן. הפקודה `/exit` מסיימת את הסשן. אם החיבור נכשל או שהתיקייה לא נמצאה, לא ייפתח סשן מקומי במחשב.

סשנים שנפתחו בטרמינל **אינם זכאים להשתלטות של ה־CTO**. אם המסוף משתף שליטה, אפשר לענות על בקשות משותפות ב־LK Chats או במסוף. כדי לפתוח סשן נפרד שיכול להיות זכאי להשתלטות כשהיא מופעלת, פתחו ב־LK Chats את **Sessions → + New**, בחרו **Project**, ב־**Machine** בחרו **Server · Timed** או **Server · Main**, ב־**Provider** בחרו **OMP**, ואז לחצו **Open composer** ו־**Send**.

## Use the conversation

- With LK Chats running on the paired PC, run `/collab` in the OMP terminal to share control. Open the session in LK Chats to read live replies, send messages, stop a turn, and answer a shared request. Set `collab.autoStart` to `control` in OMP only if you want all new terminal sessions to share control automatically.
- **Live in terminal — view only** means the terminal is not sharing control. A view-only share can be read but not controlled. Slash commands, model changes, and OMP dialogs that Collab does not share (such as the extra reason prompt after **Reject With Reason**) stay on the PC.
- Use the **⋮** menu for **Rename**, **Model & mode**, **Pin** and **Delete** when supported. The model and reasoning effort apply to the next message. For ACP sessions, **Delete** may only hide the session from the bridge; its confirmation explains the effect.
- Tap **Stop** to interrupt a running turn. **Queue** waits for the turn to end; harnesses that support **Steer** can receive the message during the turn. Use **+** for attachments where supported.
- To send later on a timed-message connection, type the message and use the chevron beside **Send**. Choose **Send in…** or **Steer in…**, then **5**, **10**, **15**, **30 min**, or **Custom**. The server keeps the schedule when you close the app. The countdown opens **Edit schedule**, **Send now**, and **Cancel schedule**.
- Tool calls start folded. Tap their heading for the input and output; a large result may offer **Show full output**. Thinking starts open. When scrolled up, **↓ New activity** jumps to the latest messages. The transcript and composer support mixed Hebrew and English text.
- For an early stop, the conversation shows the reported reason and may offer **Continue** without replacing your draft. A turn that ended normally without text says **Finished without a message**.

## Needs you

1. Open **Needs you** (Hebrew device: **נדרשת תגובתך**). The badge counts pending requests across paired computers, including the CTO and Ops lanes.
2. Read the recap and the fields directly on the card. Native text is labeled **UNTRUSTED** (**תוכן לא מהימן**) and is not a link or a command to run. A permission card shows the exact **Tool**, **Command**, and **Working directory** if the harness supplied them. A session's folder is not proof of where the command will run.
3. Enter text or select the answers and choose **Send answer** (**שליחת תשובה**). OMP forms can leave fields blank; use **Skip** (**דילוג**) when offered. On a permission, choose one of the decisions shown such as **Allow once** (**אישור חד־פעמי**) or **Deny** (**דחייה**). **Open session** (**פתיחת שיחה**) is optional.
4. Check **Recently resolved**. The first confirmed answer wins; old cards cannot be submitted again. If the issuing connection confirms who won, LK Chats says **Answered here**, **Answered on another device**, or **Answered by CTO**, with the local time when confirmed. Otherwise a closed request says **Request is no longer pending**, without guessing who answered. A terminal reply can be sent before the host confirms what happened.

![Needs you on a 390px phone: a three-field question](lk-screenshots/needs-you-en.png)
![Needs you on a 390px phone in Hebrew](lk-screenshots/needs-you-he.png)
![A permission on desktop with the exact command and working directory, and a confirmed inline approval receipt](lk-screenshots/needs-you-receipt-en.png)
![The same desktop view in Hebrew](lk-screenshots/needs-you-receipt-he.png)

### נדרשת תגובתך

1. פתחו את **נדרשת תגובתך**. המונה מציג את הבקשות הממתינות מכל המחשבים המחוברים.
2. קראו את התקציר והשדות בכרטיס. הטקסט מסומן **תוכן לא מהימן** ואינו קישור. בבקשת הרשאה, בדקו את **כלי**, **פקודה** ו־**תיקיית עבודה** אם הסוכן סיפק אותם.
3. בחרו תשובות או הקלידו טקסט ובחרו **שליחת תשובה**. אפשר להשאיר שדות ריקים בטופס OMP, או לבחור **דילוג** כשהוא מוצע. בבקשת הרשאה בחרו אחת מהפעולות שמופיעות בכרטיס. **פתיחת שיחה** אינה חובה.
4. בדקו את **טופלו לאחרונה**. רק התשובה הראשונה מתקבלת. אם המקור אישר מי ענה, יוצג **נענה כאן**, **נענה במכשיר אחר** או **נענה על ידי ה־CTO**. אם המקור לא אישר מי ענה, יוצג **הבקשה כבר לא ממתינה**. במסוף משותף מוצג בכל פעם רק השדה הנוכחי.

When automatic takeover is enabled, new enrolled OMP chats on **Server → Main**, **Account 2**, and **Timed** can use it. After more than two hours on the same supported request, the server queues an **Owner alerts** warning and waits another 15 minutes. Tap the warning and answer the matching card in **Needs you**, or choose **Open session**. Opening the chat while connected, or sending your reply, cancels automatic takeover of that request. An offline device can show the warning later. Which actions the CTO can take depends on the server's lane policy; the app doesn't grant extra permissions. Finished turns, PC, Fleet, Ops and terminal sessions are not eligible for automatic owner-session takeover.

![A Server conversation showing the CTO answered (takeover) receipt](lk-screenshots/takeover-receipt.png)

### Review and take back a CTO-controlled session

1. Open **Needs you** and review the card that says **CTO gets your full authority in this session**. Check the exact Server session and the reason. To grant access, choose **15 min**, **1 h**, **4 h**, or **8 h** and tap **Send answer**; choose **Deny** if you don't want to share control. Access is not active until the CTO takes it.
2. Go to **Sessions → Server** and open the approved chat. While the CTO holds it, the conversation shows **CTO controlling · [reason]** and an Owner alert confirms the takeover. Just viewing this chat doesn't end manual takeover.
3. Select **Take back** to reclaim it. Sending a message, answering a request, or stopping the turn also returns control. The banner disappears after the server confirms. A confirmed CTO answer remains marked **CTO answered at hh:mm (takeover)**. You can also revoke the grant under **Needs you → Stop now → Send answer**.
4. Control expires at the earlier of the approved end time or four hours without CTO activity. Returning control cannot undo an action already completed. The CTO can list server terminal sessions, but cannot control them or any session on your PC.

![The CTO controlling reason and Take back button in a sample Timed conversation](lk-screenshots/manual-takeover.png)

For a **Terminal request**, reply directly in **Needs you** or choose **Open session**. In both places, terminal approvals show the full context OMP supplied as **UNTRUSTED** plain text above the original choices. Read the action and reason, select a choice, then choose **Send answer**. For a list with checkboxes, send one choice to toggle it; select **Next** and send to continue. The terminal decides which response wins. If OMP doesn't share a follow-up dialog, finish it in the terminal. Messages you send to a shared terminal and their replies stay together when you reopen the conversation.

בבקשת מסוף, אפשר לענות ב־**נדרשת תגובתך** או לבחור **פתיחת שיחה**. בשני המקומות, בקשת אישור מהמסוף מציגה את מלוא ההקשר שסיפק OMP כטקסט רגיל המסומן **תוכן לא מהימן**, מעל האפשרויות המקוריות. קראו את הפעולה והסיבה, בחרו אפשרות ואז בחרו **שליחת תשובה**. אם OMP אינו משתף חלון המשך, השלימו את הפעולה במסוף. כשתפתחו מחדש את השיחה, ההודעות ששלחתם למסוף המשותף יופיעו לצד התשובות להן.

![Needs you on a phone, showing an inline PC terminal question](lk-screenshots/terminal-request.png)
![A conversation showing a terminal approval's full context and exact choices](lk-screenshots/terminal-approval-conversation.png)
![אישור מסוף עם ההקשר המלא בכרטיס נדרשת תגובתך](lk-screenshots/terminal-approval-needs-you-he.png)

For Android alerts and background setup see [Android notifications](ANDROID_NOTIFICATION_GUIDE.md#lk-chats-alerts).

### Elevated permissions

Use **App settings → Machines → Add connection** with
`http://100.113.127.95:5905` and the approvals login. Choose **Test connection → Save machine**.
**Approvals** appears under **Server**.
When a request arrives, open **Needs you** (or tap the notification) and read the **Server approvals** card.
Read the independent AI review, CTO decision, and **Exact request details** inline when shown.
If the server has not supplied the exact details of a request that requires them, you can deny but cannot approve from that card.

In the same card, select a displayed option, then tap **Send answer**. For temporary SSH,
server admin, or access to the PC or phone, the approval choices are **15 min**, **1 h**, **4 h**,
and **8 h**. **Deny** does not grant access. **AI review unavailable** means the request was not
assessed. On an active grant, select **Stop now → Send answer** to withdraw access; this does not
undo an action already taken.

![An elevated permissions card in Needs you showing the temporary approval durations](lk-screenshots/elevation-card.png)

#### Approve temporary access to your PC or phone

After device access has been set up, ask your **Server · Timed** OMP session to connect to the PC
(`pc-ssh`) or phone (`phone-adb`). Keep Tailscale connected on the target. In **Needs you** check
the target and reason before approving. The session reports whether it connected; approving
doesn't prove it did. **Stop now → Send answer** closes the managed connection, not phone
debugging or direct ADB on your PC. Device access adds no machine to LK Chats and isn't available
to CTO or ops sessions.

## Notifications on this device

Open **App settings → Notifications on this device** on your phone or PC. In LK Chats 3.12.8,
**Notify for CTO sessions** starts off, including after an update. Fleet, ops and CTO-marked jobs
stay visible in LK Chats and **Needs you**, but don't send session alerts, even after you take one
over. Turn the switch on to receive those alerts on this device. This does not change the settings
for your own sessions, elevation cards, or Owner alerts.

![LK Chats notification settings with CTO sessions off and Owner alerts on](lk-screenshots/owner-alert-settings.png)

## Owner alerts

1. In LK Chats 3.12.5 or later, pair **Server → Main** on each device and keep Tailscale connected.
2. Open **App settings → Notifications on this device**. Keep the main switch and **Owner alerts** on (the default). The switch is per device; it does not affect ordinary session alerts.
3. On Android, allow notifications and leave **Background connection** running. On Windows, keep LK Chats running, including in the tray. These alerts are not available in a browser tab.
4. Tap or click a notification to open **Needs you**. For releases and other operational notices there may be no session to answer; the summary is in the notification itself.

Owner alerts include CTO warnings and confirmed takeovers, release failures and rollbacks, and gateway operational notices. The server keeps alerts for 30 days; a device still offline after that can miss them. A notification posted by the device does not mean someone has read it.

## Dashboard

![LK Chats Dashboard with Working now, Machines and limits, and Recent](lk-screenshots/home-grid.png)

- **Dashboard → Working now** shows running sessions, machine and lane, the latest reported step, and elapsed time. Tap the row to view it. **Stop** requires a current turn and confirmation. **Recent** shows the eight latest sessions.
- **Machines & limits** reports PC and Server once each, with CPU, memory and disk space when available. Claude and Codex show OMP pools. **Grok** shows the connected subscription's SuperGrok and GrokBot weekly limits. **Cursor** shows its reported Cursor Models and Other Models monthly limits. These are provider-reported percentages from OMP, not estimates, Cloud Agents run limits, or paid-spend caps. **Unavailable** means the paired bridge could not verify that limit.

## Zoom

![Zoom on desktop: an illustrated session is speaking, with a caption and call controls](lk-screenshots/zoom-call.png)

1. Open **Zoom → Call**. Active sessions type at their desks and a raised hand means a native request needs you. Each tile shows its machine, lane tag, model when reported, and latest step. The desktop roster shortens long titles at the end; open a tile to read its full title.
2. Tap a tile to open **Spotlight** for **Done**, **Doing**, **Blocked** and **Recent steps**. Swipe the portrait on a phone, or use the arrows, to see the next participant.
3. **Open session** goes to the conversation. **Answer** opens the pending request; if it cannot be matched to the seat, it goes to **Needs you**. **Stop** appears only when the app can target a current turn and asks for confirmation.
4. Select **Start Zoom** for a round of short updates. The current tile is outlined; the speaking ring moves while the device voice is talking. Use **Pause**, **Resume**, previous/next arrows, the position slider, or **End Zoom**. Resuming repeats the current update from its start. **Mute** stops speech immediately and leaves captions on. A language without a usable offline voice also plays in captions only.
5. **Recap** opens the round's updates and **Copy recap** copies them as text. Finishing the round opens the recap automatically. Close it and select **Replay** to hear the same round or **Start Zoom** for a fresh snapshot.
6. **Tree** connects participants to observed helper calls, not live attendance. **Transcript → Replay activity** steps through recorded requests, tool events, and replies. The **Activity timeline** shows bars only for tools with recorded start and end times; select a bar to replay from there. Open a session for the original prompt, reply, or full tool detail.
7. Open **Zoom settings** to choose English/Hebrew, volume, speed, captions, and the **Illustrated**, **Two-ink print**, **Cats**, **Woodland**, or **Spooky Night** cast. In **Spotlight → Import avatar**, choose a PNG, JPEG, or WebP under 3 MB for that session. **Remove avatar** restores the cast image. Custom pictures stay on this device.
8. Under **Voice engine**, choose **Device voices**, **Kokoro**, **Supertonic**, or **Cartoon babble**. The two natural engines synthesize English captions on the private Zoom service; on Hebrew or if the service cannot answer, Zoom uses device speech, then captions-only. **Include your update** reads a generic request cue, never your prompts. **Radio** streams the selected FIP station and quiets during speech; **Off**, **Mute**, or leaving Zoom stops it. **Room sounds** controls local sound effects; **Ambient motion** honors reduced motion.
9. Switch on **Show shared tool output** only if you want raw tool excerpts on the active tile. They may contain private content. To save a clip, open **Recap → Export video**, wait through **Preparing private video…** and **Recording video…**, then choose where to save. Export records up to 24 updates or 80 seconds, with captions and generated audio (nothing audible when muted). It uses English natural audio when available and cartoon babble otherwise. It omits session names, custom avatars, shared tool output, and radio. The app creates MP4 when supported, otherwise WebM.

![Zoom on a phone in Hebrew: the two-ink cast, caption, and call controls](lk-screenshots/zoom-mobile.png)

![Zoom activity timeline with recorded tool bars and event replay](lk-screenshots/zoom-timeline.png)

Use **Last 24 hours**, **Last 7 days**, **Since last Zoom** (after a completed recent round), or **Refresh** to change who is reviewed. Sessions appear as their connections become available; recent steps can fill in after the tiles appear. The room checks active sessions about every 15 seconds, reads up to 24 messages per session and includes up to 12 recent idle sessions per connection. Unavailable connections or histories are reported. **Done today** counts seats with a recorded reply since midnight on your device, not assignments completed. Zoom never starts an agent turn. Only the short status caption is sent when using the natural voice service.

On a keyboard: **Space** plays/pauses outside controls, **←/→** steps through the round, **N/Shift+N** finds the next/previous replay highlight, **M** toggles mute, **T** switches Call/Tree, **L** opens Transcript, **R** opens Recap, **G** opens a waiting request, and **?** shows shortcuts.

## Voice and app settings

- **Dictate a draft:** Hold the microphone beside **Send** while speaking, then release. Review the text after **Transcribing…**, then tap **Send**. Releasing the microphone does not send it. Set **Appearance → Dictation language** to English or Hebrew in App settings.
- **Read a reply:** Tap the speaker below the reply. For an open OMP session, **⋮ → Auto-read replies** saves the choice on this device. A local text-to-speech voice is required.
- **Live:** Tap the phone icon in an OMP session, then speak when it says **Listening**. Pausing submits the utterance to that session and Live reads the reply aloud. **Mute**, **Interrupt** and **Hang up** control audio. Leaving the session ends Live without stopping work OMP already accepted. Android's **Download offline speech** prepares the chosen language for the on-device recognizer.
- The **App settings** gear is in each tab header. **Appearance** controls dark/light theme and chat text size. **Notifications** controls attention and session outcome alerts.
- Under **App settings → Machines**, PC and Server have separate cards. Server lists its underlying connections, each with its own login and connection controls. Use **Add connection** (or **Add manually** for your first one), then **Test connection → Save machine**. Pairing is per device. To pair a phone from your desktop, choose **Pair a phone** on a connection and scan the QR from App settings on the phone.
- On Android, **Back** closes the current sheet or settings first. It returns from a conversation or another tab to **Sessions**, then exits from the Sessions list.
