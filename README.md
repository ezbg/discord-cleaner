<div align="center">
  <picture><source media="(max-width: 600px)" srcset="assets/readme/banner-mobile.svg"><img src="assets/readme/banner.svg" alt="Discord Tools: Clean up your friends, groups, DMs and servers in one paste" width="100%"></picture>
</div>

<br>

<p align="center">
  <picture><img src="assets/readme/step-1.svg" alt="1. Open Discord Web, Then press F12, Console" width="260"></picture>
  <picture><img src="assets/readme/step-2.svg" alt="2. Paste the script, Then press Enter" width="260"></picture>
  <picture><img src="assets/readme/step-3.svg" alt="3. Pick and clean, One by one, or in bulk" width="260"></picture>
</p>

<p align="center">
  <picture><img src="assets/readme/preview.svg" alt="Animated preview: Discord Tools" width="440"></picture>
</p>

## How to use

1. Open [Discord](https://discord.com/app) in your browser, press `F12` and go to **Console**.
2. Paste the whole content of [`discord-tools.js`](discord-tools.js) and press `Enter`.
3. The panel appears inside Discord. Pick a tab, select what you want, then choose an action.

It also works as a bookmarklet, or with Tampermonkey and Violentmonkey.

## Tabs

| Tab | What it does |
| --- | --- |
| **All** | Everything in one list: friends, DMs, groups, servers, requests and blocked users |
| **Friends** | Remove or block in bulk, with an option to delete your messages first |
| **Groups** | Leave group DMs without notifying members |
| **Not Friends** | Every DM from a non-friend, with your message count |
| **Servers** | Mute, change notifications or leave, in bulk |
| **History** | Everything you did, with search |

## Before you start

- **Removing a friend, leaving and deleting messages are permanent.** Hit **Export** first to keep a JSON backup of your lists.
- **There is a ban risk.** Automating a user account is against Discord’s Terms of Service. Avoid removing hundreds of people in one go.
- **Nothing leaves your browser**: your token is only used for calls to `discord.com`. No tracking.
- Never paste code into your console that you have not read.

## More

<details>
<summary><b>All tab</b></summary>
<br>

**Chips:** All · 👤 Friends · 💬 DMs · 👥 Groups · 🌐 Servers · ⏳ Requests · 🚫 Blocked (with live counts)

**Sort:** last activity · name · created · type

**Per row (depends on type):** ↗ Open · 🧹 Clean · 👋 Unfriend · 🚫 Block · 🔓 Unblock · ✕ Close DM · ✓ Accept · ✕ Ignore · ↩ Cancel request · 🚪 Leave

**⚡ Actions:** select anything, mixed types allowed. The menu only lists actions that apply, with how many items each one affects.

**💾 Export:** downloads `discord-backup-<you>-<date>.json`

</details>

<details>
<summary><b>Friends tab</b></summary>
<br>

![Friends tab](assets/preview-friends.png)


**Chips:** All · 🆕 New · 👻 No avatar · 🌱 Fresh · ⏳ Long-time · 🟢🟡🔴⚫ Status

**Sort:** date added · name · account created · last DM

**Per row:** Open DM · 🧹 Clean + close · 🗑 Remove (click twice)

**Bulk:** remove + optional DM wipe, auto-close chat

</details>

<details>
<summary><b>Groups tab</b></summary>
<br>

![Groups tab](assets/preview-groups.png)


**Chips:** All · 👤 Solo · ✏️ Named · 💤 Inactive · 🆕 Recent · ⏳ Old

**Sort:** created · last activity · name · members

**Silent** checkbox (on by default), leave without notifying members

**Bulk:** delete your messages + leave, silently or not

</details>

<details>
<summary><b>Not Friends tab</b></summary>
<br>

![Not Friends tab](assets/preview-notfriends.png)

Auto-scans every non-friend DM on load (4 workers) to count your messages.

**Chips:** All · 💬 With messages / 🚫 Without · 📭 Empty · 🆕 New · 👻 No avatar · Status

**Sort:** last DM · name · account created · message count

**🔄 Rescan** re-runs the scan anytime

**Bulk:** clean + close

</details>

<details>
<summary><b>Servers tab</b></summary>
<br>

![Servers tab](assets/preview-servers.png)

Listed in your real Discord sidebar order.

**Chips:** All · 👑 Owned · 🔕 Muted · 🔔 Unmuted · 🆕 Recent · ⏳ Old

**Per row:** 🔕/🔔 Mute (15m/1h/8h/24h/Forever) · ⚙️ Settings · Open · 🚪 Leave (click twice)

**Bulk:** Settings · Mute · Unmute · Leave

**🔄 Rescan** refreshes muted/notification state

</details>

<details>
<summary><b>History tab</b></summary>
<br>

![History tab](assets/preview-history.png)

Every action logged: friends removed, users blocked / unblocked, requests handled, groups left, DMs cleaned, servers left.
Filter by type · search by name/ID · stats bar · 🗑 Clear

</details>

<details>
<summary><b>What happens during a cleanup</b></summary>
<br>

- **Block / unblock** anyone, accept / ignore / cancel friend requests.
- **"Clean first" option** on unfriend and block: your messages are deleted *before* the DM is closed. If some can't be deleted, the DM, friend or group is left as is, or you get asked first.
- **💾 Export**: JSON backup of friends, blocked users, requests, DMs, groups and servers before you clean up.
- **Cancel really cancels**: no new request after a click on Cancel, on ✕ or on a second paste, even in the middle of a rate limit.
- **No ghost DMs**: DMs the script opens just to count or delete messages are closed again afterwards.
- **Native look**: same fonts, colors, hover states as Discord.
- **Live presence**: 🟢 🟡 🔴 ⚫ refreshed every 15s on each avatar.
- **Fast message wipe**: paced on Discord's own rate-limit headers, up to 3 message deletes and 2 reaction removals in flight, and it starts while the history is still loading. Live speed and ETA. A `429` pauses every request of the wipe for as long as Discord asks.
- **Reactions too**: cleaning also removes your reactions on other people's messages. With someone you blocked, Discord refuses it: the script asks before unblocking them for a moment, then blocks them again.
- **Cleaned DMs get closed**, but only once everything was read and deleted.
- **Real-time feedback**: progress bars, per-conversation counters.
- **Zero dependencies**: pure vanilla JS, no build step.

</details>

<details>
<summary><b>Questions</b></summary>
<br>

### Will I get banned?
Automating a user account is against Discord's Terms of Service, so the risk is never zero. The script uses Discord's own API at the pace its rate-limit headers allow and waits on every `429`, but a fast wipe is still visible automation. Avoid blocking or unfriending hundreds of people in one go. Bulk actions are permanent.

### Where is my data stored?
- Preferences → `localStorage`
- History → `window.name` (cleared when you close the tab; a site opened later in that same tab may be able to read it)
- Server settings cache → `localStorage`

### How do I run the tests?
`node --test` in the project folder (Node 22, nothing to install). They cover the deletion core against a fake API.

### Can I undo?
Blocking can be undone (🔓 Unblock in the All tab). Removing a friend, leaving a group/server, or deleting messages is **permanent**, so hit 💾 Export first.

### Why are server mute states sometimes wrong at first?
Discord's webpack store is obfuscated. The script reads real values via the API, caches them, and offers a **🔄 Rescan**.

### Why do some buttons need two clicks?
To prevent accidental destructive clicks, first click arms (`⚠ sure?`), second confirms. A quick double-click only arms.

</details>

---

<div align="center">
  <sub>Found a bug or have an idea? <a href="https://github.com/ezbg/discord-cleaner/issues">Open an issue</a>.</sub>
</div>
