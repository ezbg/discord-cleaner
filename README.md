<div align="center">

# 🛠 Discord Tools

### Clean up your Discord — friends, groups, DMs, and servers — in one paste.

A userscript that adds a native-looking panel right inside Discord Web.

![Version](https://img.shields.io/badge/version-1.6.0-5865f2?style=flat-square)
![Platform](https://img.shields.io/badge/platform-Discord%20Web-5865f2?style=flat-square)
![Language](https://img.shields.io/badge/language-JavaScript-f7df1e?style=flat-square)

**[⚡ Quick Start](#-quick-start)** · **[🎯 Features](#-features)** · **[🔒 Safety](#-is-it-safe)** · **[❓ FAQ](#-faq)**

</div>

---

## ⚡ Quick Start

1. Open **[Discord](https://discord.com/app)** (works on `discord.com`, `canary.`, `ptb.`)
2. Press `F12` → **Console** tab
3. Paste the entire content of `discord-tools.js` → `Enter`
4. Done. The panel appears.

> 💡 Also works as a **bookmarklet** or via **Tampermonkey / Violentmonkey**.

---

## 🎯 Features

| Tab | What it does |
|---|---|
| 🗂 **All** | **Everything in one list**: friends, DMs, groups, servers, friend requests and blocked users. Filter by type, search, sort, and run any action per row or in bulk. |
| 👥 **Friends** | Search, filter, sort, remove or 🚫 block in bulk. Optionally wipe your DM history first, then auto-close the chat. |
| 👥 **Groups** | Leave group DMs silently (no notification), optionally deleting your messages first. |
| 💬 **Not Friends** | Every DM from a non-friend. Filter by message count, clean + close or 🚫 block in bulk. |
| 🌐 **Servers** | Mute/unmute (with duration), bulk-edit notification settings, rescan state, leave servers. |
| 📜 **History** | Log of everything you've done. Search, filter, clear. |

### Why it feels good

- **Block / unblock** anyone, accept / ignore / cancel friend requests.
- **"Clean first" option** on unfriend and block: your messages are deleted *before* the DM is closed.
- **💾 Export**: JSON backup of friends, blocked users, requests, DMs, groups and servers before you clean up.
- **No ghost DMs**: DMs the script opens just to count or delete messages are closed again afterwards.
- **Native look** — same fonts, colors, hover states as Discord.
- **Live presence** — 🟢 🟡 🔴 ⚫ refreshed every 15s on each avatar.
- **Fast message wipe** — paced on Discord's own rate-limit headers (no fixed delay), up to 3 deletes in flight, deletion starts while history is still loading, live speed + ETA.
- **Real-time feedback** — progress bars, per-conversation counters.
- **Zero dependencies** — pure vanilla JS, no build step.

---

<details>
<summary>🗂 All — details</summary>

**Chips:** All · 👤 Friends · 💬 DMs · 👥 Groups · 🌐 Servers · ⏳ Requests · 🚫 Blocked (with live counts)
**Sort:** last activity · name · created · type
**Per row (depends on type):** ↗ Open · 🧹 Clean · 👋 Unfriend · 🚫 Block · 🔓 Unblock · ✕ Close DM · ✓ Accept · ✕ Ignore · ↩ Cancel request · 🚪 Leave
**⚡ Actions:** select anything, mixed types allowed. The menu only lists actions that apply, with how many items each one affects.
**💾 Export:** downloads `discord-backup-<you>-<date>.json`

</details>

<details>
<summary>👥 Friends — preview</summary>

![Friends tab](assets/preview-friends.png)

**Chips:** All · 🆕 New · 👻 No avatar · 🌱 Fresh · ⏳ Long-time · 🟢🟡🔴⚫ Status
**Sort:** date added · name · account created · last DM
**Per row:** Open DM · 🧹 Clean · 🗑 Remove (double-click to arm)
**Bulk:** remove + optional DM wipe, auto-close chat

</details>

<details>
<summary>👥 Groups — preview</summary>

![Groups tab](assets/preview-groups.png)

**Chips:** All · 👤 Solo · ✏️ Named · 💤 Inactive · 🆕 Recent · ⏳ Old
**Sort:** created · last activity · name · members
**Silent** checkbox (on by default) — leave without notifying members
**Bulk:** delete your messages + leave, silently or not

</details>

<details>
<summary>💬 Not Friends — preview</summary>

![Not Friends tab](assets/preview-notfriends.png)

Auto-scans every non-friend DM on load (4 workers) to count your messages.
**Chips:** All · 💬 With messages / 🚫 Without · 📭 Empty · 🆕 New · 👻 No avatar · Status
**Sort:** last DM · name · account created · message count
**🔄 Rescan** re-runs the scan anytime
**Bulk:** clean + close

</details>

<details>
<summary>🌐 Servers — preview</summary>

![Servers tab](assets/preview-servers.png)

Listed in your real Discord sidebar order.
**Chips:** All · 👑 Owned · 🔕 Muted · 🔔 Unmuted · 🆕 Recent · ⏳ Old
**Per row:** 🔕/🔔 Mute (15m/1h/8h/24h/Forever) · ⚙️ Settings · Open · 🚪 Leave (double-click)
**Bulk:** Settings · Mute · Unmute · Leave
**🔄 Rescan** refreshes muted/notification state

</details>

<details>
<summary>📜 History — preview</summary>

![History tab](assets/preview-history.png)

Every action logged: friends removed, users blocked / unblocked, requests handled, groups left, DMs cleaned, servers left.
Filter by type · search by name/ID · stats bar · 🗑 Clear

</details>

---

## 🔒 Is it safe?

- ✅ **100% client-side** — nothing sent to any external server.
- ✅ **Your token never leaves your browser** — used only for `discord.com` API calls.
- ✅ **Fully readable** — every line is auditable.
- ✅ **No analytics, tracking, or telemetry.**

> ⚠️ Never paste code into your console that you haven't read.

---

## ❓ FAQ

**Will I get banned?**
Automating a user account is against Discord's Terms of Service, so the risk is never zero. The script uses Discord's own API with human-like pacing and backs off on every `429`, which keeps it low in practice. Avoid blocking or unfriending hundreds of people in one go. Bulk actions are permanent.

**Where is my data stored?**
- Preferences → `localStorage`
- History → `window.name` (cleared when you close the tab)
- Server settings cache → `localStorage`

**Can I undo?**
Blocking can be undone (🔓 Unblock in the All tab). Removing a friend, leaving a group/server, or deleting messages is **permanent**, so hit 💾 Export first.

**Why are server mute states sometimes wrong at first?**
Discord's webpack store is obfuscated. The script reads real values via the API, caches them, and offers a **🔄 Rescan**.

**Why the "double-click to arm" on buttons?**
To prevent accidental destructive clicks — first click arms (`⚠ sure?`), second confirms.

---

<div align="center">

**Made with ❤️ for the Discord community**

</div>