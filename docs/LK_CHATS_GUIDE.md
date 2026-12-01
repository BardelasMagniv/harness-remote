# LK Chats quick start

[Install LK Chats on Android or Windows](LK.md). Connect Tailscale to reach your company and the Team call.

![LK Chats tabs: Chats, Inbox, Tasks, Team, and Home](lk-screenshots/tabs.png)

## Find a chat or reply

Open **Chats** to see coding sessions and company agents together. Use the magnifier to search. Use **Needs you**, **Working**, **Company**, or a machine chip to narrow the list. On a wide screen, coding chats open beside the list.

- **Orange**: the agent needs you. These chats are pinned at the top and counted on **Chats** and **Inbox**. Open one to approve, deny, or answer above the reply box.
- **Spinner**: working. **Blue**: unread. **Hollow**: idle. **Red**: failed.
- The same OMP chat does not show twice just because both server accounts can open it. If different chats share a title, a short ID distinguishes them.
- Empty OMP startup chats are hidden when browsing. **Search** can still find one by title or session ID. Once the first prompt of an **Untitled chat** is loaded, its short title appears in the header and the list.

Tap **+ New chat** to start a coding chat. Choose the machine, project, and agent, then tap **Start chat**. Oh My Pi (OMP) is the default when available. Type your first message and tap **Send**. Use **+** in the composer to attach an image when supported, or **Stop** to cancel a running turn.

Tap the title to rename a coding chat. Tap the model name below the message line to change model or effort. Tap a **Worked…** line to expand its steps; large tool results offer **Show full output**. If a long history stalls, tap **Retry**. Use **⋮** for **Model & mode**, **Continue on another machine**, **Handoff & lineage details**, **Outcome**, and **Open in Team** when available. **Open via other account** appears when a second account can open that chat. **Archive** and **Delete** ask for confirmation. Archiving may stop a running turn.

## Speak or listen in an OMP chat

- **Dictate a draft:** Hold the microphone beside **Send**, speak, then release. Review or edit the text before tapping **Send**; releasing the microphone does not send anything. The first use may ask for microphone access; allow access and then hold the button again. Choose **English** or **Hebrew** in **Home → App settings → Appearance → Dictation language**. Android uses offline speech recognition on the phone. Windows sends the recording to your private ax42 transcription service over Tailscale.
- **Read a reply:** Tap the speaker below an agent’s reply. To hear new replies while that chat is open, turn on **⋮ → Auto-read replies**. It is off by default and saved per chat on this device. If the app reports a missing voice, install an offline English or Hebrew voice in your device’s text-to-speech settings.
- **Start Live:** Tap the phone icon in the chat header. Speak when Live displays **Listening**. Captions appear during the call. When Live needs OMP to do work, it sends a turn to the chat you opened; you can review the prompt and result in that chat. Use **Mute** to disable your microphone or **Hang up** to return to chat. Hanging up stops audio, not work already accepted by OMP. Live uses your ax42 Codex sign-in and a Tailscale connection.

## Inbox, Tasks, and Team

- **Inbox** shows coding chats under **Waiting for you**, then board approvals, decisions, and assigned tasks under **Company**, newest first. Tap a row to open it in the app. To approve or reject a request, open its approval row. The same total appears on the Inbox badge and on Home.
- **Tasks** opens your Paperclip issues. Tap **+ New task** to open the task form.
- **Team → Call** opens the Everyone room: top-level coding sessions and company agents are together, without subagents. Tap someone to open their chat. Audio is off until you turn it on. **Team → Org** opens the Paperclip org view.

## Home and app settings

**Home** shows your company’s activity and a grid of Paperclip areas, including **Goals**, **Approvals**, and **Costs & budgets**. Tap an area to open it and use its header arrow to return to Home. If an embedded Paperclip page does not load, tap **Open in browser** in its header.

![Paperclip areas and App settings on the Home grid](lk-screenshots/home-grid.png)

**Home → App settings** puts **Appearance**, **Machines**, **Notifications**, **Plugins**, and **About** on one page. **Theme** is dark by default; choose **Light** to change the app and its embedded views. In **Appearance → Text size**, choose **Small**, **Medium**, or **Large** for chat messages. To pair a phone, open **App settings → Machines** on the computer, tap the phone icon beside a machine, and scan the QR from **App settings → Machines** on the phone. **Add machine** accepts manual connection details.

On Android, **Back** first closes an open control or goes back inside the current embedded page. It then returns to the previous app screen. From a tab root it returns to **Chats**; from the Chats list it exits.

If upgrading an older Windows build that used a local file for its interface, you may need to re-add your machines in **App settings**. Your server sessions are not moved or deleted.
