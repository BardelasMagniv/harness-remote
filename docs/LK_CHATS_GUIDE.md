# LK Chats quick start

[Install LK Chats on Android or Windows](LK.md). Connect Tailscale before opening **Team** or **Company**.

## Find a chat

Open **Chats**. Tap a row to open the conversation at its latest messages. Tap the magnifier to search by title, project, machine or agent. Use **Working** or a machine chip to narrow the list. On a wide screen the list stays beside the conversation.

- **Orange**: the agent needs you. These chats are pinned at the top and counted on the **Chats** tab. Tap **Needs you** to see only those chats, then open one to approve, deny or answer above the reply box.
- **Spinner**: working. **Blue**: a new reply you haven't opened. **Hollow**: idle. **Red**: failed.
- The same OMP chat does not show twice just because both server accounts can open it. When different chats share a title, a short ID appears below each title.
- Empty OMP startup chats are hidden when browsing. Use **Search** to find one by title or session ID. When you reach the first prompt of an **Untitled chat**, its short title appears in the chat header and the list.

![Chats filtered by Needs you](lk-screenshots/needs-you.png)

## Start or manage a chat

1. Tap **+ New chat**. Confirm the machine, choose a recent project or type into **Search projects…**, and choose an agent. Oh My Pi (OMP) is the default when available.
2. Tap **Start chat**. Type your first message in the empty chat and tap **Send**. Use **+** to attach an image where the agent supports it, or **Stop** to cancel a running turn.
3. Tap the chat title to rename it. Tap a **Worked…** line to expand the agent's steps.

The **⋮** menu contains **Rename**, **Model & mode**, **Continue on another machine**, **Handoff & lineage details**, and **Outcome**. For OMP chats, **Open in Team** goes to the session's Standup card. **Open via other account** appears when another account can open the same chat. **Archive** or **Delete** appears if that agent supports the action; nothing is removed until you confirm. Archiving may stop a running turn.

![Chat actions menu](lk-screenshots/chat-actions.png)

## Team, Company and Settings

- **Team** opens the Agent Standup board. Tap **Open in Chats** on a card to return to that conversation. Audio doesn't start until you tap to play it.
- **Company** opens Paperclip, with **Inbox** as the landing page once authenticated. If the embedded page doesn't load or shows a sign-in screen, use **Open in browser** in the top right.
- Tap the gear in **Chats** for **Settings**. **Machines**, **Notifications**, **Plugins**, and **About** are on the same page. To pair a phone, open **Settings → Machines** on the computer, tap the phone icon beside a machine, and scan its QR code from **Settings → Machines** on the phone. Use **Add machine** to enter connection details manually.
- On Android, **Back** closes an open panel first, then goes from chat to the list. From **Team** or **Company** it returns to **Chats**. From the **Chats** list it exits LK Chats.
