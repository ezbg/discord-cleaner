// ============================================================
//  Discord Tools v1.6.1
//  ✨ New: fast message wipe (paced on rate-limit headers), removes
//         your reactions too, cleaned DMs are closed automatically
// ============================================================
window.__dt_run = async () => {
  // A second paste (or the reload button) first stops the previous instance: requests, timers, listeners, panel.
  window.__dt_dispose?.();
  document.getElementById('__dt_box')?.remove();
  document.getElementById('__dt_style')?.remove();
  document.getElementById('__dt_progress')?.remove();
  document.getElementById('__dt_confirm')?.remove();

  // ── Lifecycle ───────────────────────────────────────────
  let disposed = false, authLost = false, dismissDialog = null;
  let _loadTarget = 0, _loadCurrent = 0, _loadTicker = null, _loadDotsTimer = null, _loadBaseText = '';
  const abort = new AbortController(), cleanups = [];
  const isDead = () => disposed || authLost;
  const stopError = () => Object.assign(new Error(authLost ? 'Session expired, reload Discord' : 'Stopped'), { stopped: true });
  const assertAlive = () => { if (disposed) throw stopError(); };
  const cancelWord = () => authLost ? '🔑 Session expired, reload Discord' : '⛔ Cancelled';
  const dispose = () => {
    if (disposed) return; disposed = true;
    abort.abort(); stopLoadingTicker(); dismissDialog?.();
    for (const fn of cleanups) { try { fn(); } catch (e) { console.warn('Cleanup failed:', e); } }
    for (const id of ['__dt_box', '__dt_style', '__dt_progress', '__dt_confirm', '__dt_loading', '__dt_status_masks']) document.getElementById(id)?.remove();
    if (window.__dt_dispose === dispose) delete window.__dt_dispose;
  };
  window.__dt_dispose = dispose;

  if (!/^((canary|ptb)\.)?discord\.com$/.test(location.hostname)) throw new Error('Open https://discord.com/app first, then paste the script there');

  // Discord removes window.localStorage: a throwaway iframe gives the getter back.
  const storage = (() => {
    try {
      const iframe = document.createElement('iframe');
      document.head.append(iframe);
      const pd = Object.getOwnPropertyDescriptor(iframe.contentWindow, 'localStorage');
      iframe.remove();
      return pd.get.call(window);
    } catch (_) {}
    try { return window.localStorage; } catch (_) { return null; }
  })();

  const isValidToken = t => typeof t === "string" && /^[A-Za-z0-9_-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(t);

  // ── Token extraction ────────────────────────────────────
  const TOKEN = (() => {
    try {
      for (const key of Object.keys(storage)) {
        const val = storage.getItem(key)?.replace(/^"|"$/g, "");
        if (isValidToken(val)) { console.log("🔑 Token via localStorage"); return val; }
      }
    } catch (_) {}
    try {
      let token = null;
      webpackChunkdiscord_app.push([[Symbol()], {}, ({ c }) => {
        for (const id in c) {
          const exp = c[id]?.exports;
          if (!exp) continue;
          const candidates = [exp, exp?.default, ...Object.values(exp)];
          for (const val of candidates) {
            if (typeof val?.getToken !== "function") continue;
            try { const t = val.getToken(); if (isValidToken(t)) { token = t; break; } } catch (_) {}
          }
          if (token) break;
        }
      }]);
      webpackChunkdiscord_app.pop();
      if (token) { console.log("🔑 Token via webpack"); return token; }
    } catch (_) {}
    throw new Error("Token not found — are you logged in on discord.com/app?");
  })();

  // 🔥 FIX CORS: On utilise le domaine actuel (canary.discord.com, ptb.discord.com, discord.com)
  const BASE  = `https://${location.host}/api/v10`;
  const HEADS = { Authorization: TOKEN, "Content-Type": "application/json" };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ── Discord status masks ─────────
  function ensureStatusMasks() {
    if (document.getElementById('__dt_status_masks')) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = '__dt_status_masks';
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    svg.innerHTML = `
      <defs>
        <mask id="svg-mask-avatar-status-round-44" maskContentUnits="objectBoundingBox" viewBox="0 0 1 1"><circle fill="white" cx="0.5" cy="0.5" r="0.5"></circle><circle fill="black" cx="0.84" cy="0.84" r="0.24"></circle></mask>
        <mask id="svg-mask-avatar-status-round-80" maskContentUnits="objectBoundingBox" viewBox="0 0 1 1"><circle fill="white" cx="0.5" cy="0.5" r="0.5"></circle><circle fill="black" cx="0.84" cy="0.84" r="0.24"></circle></mask>
        <mask id="svg-mask-status-online" maskContentUnits="objectBoundingBox" viewBox="0 0 1 1"><circle fill="white" cx="0.5" cy="0.5" r="0.5"></circle></mask>
        <mask id="svg-mask-status-idle" maskContentUnits="objectBoundingBox" viewBox="0 0 1 1"><circle fill="white" cx="0.5" cy="0.5" r="0.5"></circle><circle fill="black" cx="0.25" cy="0.25" r="0.5"></circle></mask>
        <mask id="svg-mask-status-dnd" maskContentUnits="objectBoundingBox" viewBox="0 0 1 1"><circle fill="white" cx="0.5" cy="0.5" r="0.5"></circle><rect fill="black" x="0.125" y="0.375" width="0.75" height="0.25" rx="0.125"></rect></mask>
        <mask id="svg-mask-status-offline" maskContentUnits="objectBoundingBox" viewBox="0 0 1 1"><circle fill="white" cx="0.5" cy="0.5" r="0.5"></circle><circle fill="black" cx="0.5" cy="0.5" r="0.25"></circle></mask>
      </defs>`;
    document.body.append(svg);
  }
  ensureStatusMasks();

  // #region network core (loaded as is by test/core.test.mjs)
  // Discord answers with retry_after (seconds), Cloudflare only with a Retry-After header.
  const retryAfterMs = (r, body) => {
    const secs = [body?.retry_after, r.headers?.get?.('retry-after')].map(Number).filter(n => Number.isFinite(n) && n > 0);
    return Math.ceil((secs.length ? Math.max(...secs) : 1) * 1000);
  };
  // sleep() that ends early once `isStopped` turns true, so Cancel never waits for a long rate limit.
  async function pause(ms, isStopped = () => false) {
    const end = Date.now() + ms;
    while (!isDead() && !isStopped()) { const left = end - Date.now(); if (left <= 0) return; await sleep(Math.min(200, left)); }
  }

  let globalHold = 0; // Discord's account-wide limit (`global: true`): nothing at all is sent before this time

  // `force` lets the final cleanup run after the panel is closed.
  async function apiFetch(url, { force = false, ...opts } = {}, onWait = null, isStopped = () => false) {
    const MAX = 8, stopped = () => !force && (isDead() || isStopped());
    for (let attempt = 0; attempt < MAX; attempt++) {
      if (globalHold > Date.now()) await pause(globalHold - Date.now(), isStopped);
      if (stopped()) throw stopError();
      let r;
      try { r = await fetch(url, { headers: HEADS, ...(force ? {} : { signal: abort.signal }), ...opts }); }
      catch (e) { if (stopped()) throw stopError(); if (attempt < 2) { await pause(800, isStopped); continue; } throw e; }
      if (r.status === 401) authLost = true;
      if (r.status === 429) {
        const body = await r.json().catch(() => ({}));
        const waitMs = Math.ceil(retryAfterMs(r, body) + 400 + Math.random() * 400);
        if (body?.global) globalHold = Math.max(globalHold, Date.now() + waitMs);
        if (onWait) onWait({ waitMs, attempt: attempt + 1, max: MAX });
        await (force ? sleep(waitMs) : pause(waitMs, isStopped));
        continue;
      }
      return r;
    }
    throw new Error(`Rate limited after ${MAX} attempts`);
  }

  // Paces deletes on Discord's own X-RateLimit headers: sends while the bucket has room, waits for its reset when it is empty.
  // `hold` is shared by every parallel request of a clean: one 429 pauses them all for at least the time asked.
  // The gap slows down after a 429, for the limits that never show up in the headers.
  class RateGate {
    remaining = 1; limit = 1; resetAt = 0; inflight = 0; lastSend = 0; gap = 0;
    static MAX_INFLIGHT = 3; static MAX_GAP = 3000; static BLIND_GAP = 800;
    constructor(hold = { until: 0 }) { this.hold = hold; }
    async acquire(isStopped) {
      while (!isStopped()) {
        const now = Date.now(), held = Math.max(this.hold.until, globalHold);
        if (held > now) { await sleep(Math.min(100, held - now)); continue; }
        if (this.remaining <= 0) { if (this.resetAt > now) { await sleep(Math.min(100, this.resetAt - now)); continue; } if (this.inflight === 0) this.remaining = 1; else { await sleep(15); continue; } }
        if (this.inflight >= Math.min(RateGate.MAX_INFLIGHT, Math.max(1, this.limit))) { await sleep(15); continue; }
        const nextAt = this.lastSend + this.gap;
        if (nextAt > now) { await sleep(Math.min(100, nextAt - now)); continue; }
        this.remaining--; this.inflight++; this.lastSend = now; return true;
      }
      return false;
    }
    release(r) {
      this.inflight = Math.max(0, this.inflight - 1);
      if (!r) return;
      const lim = Number(r.headers.get('x-ratelimit-limit')), rem = r.headers.get('x-ratelimit-remaining'), after = Number(r.headers.get('x-ratelimit-reset-after'));
      if (lim > 0) this.limit = lim;
      if (rem !== null) { this.remaining = Math.max(0, Number(rem) - this.inflight); if (after >= 0) this.resetAt = Math.max(this.resetAt, Date.now() + after * 1000 + 25); }
      else { this.remaining = 0; this.resetAt = Date.now() + RateGate.BLIND_GAP; } // no headers to go by: slow, one at a time
    }
    ok() { this.gap = Math.max(0, this.gap * 0.995 - 1); }
    hit(waitMs) { this.hold.until = Math.max(this.hold.until, Date.now() + waitMs + 60 + Math.random() * 120); this.remaining = 0; this.gap = Math.min(RateGate.MAX_GAP, this.gap * 1.2 + 80); }
  }
  const fmtEta = sec => { sec = Math.max(0, Math.round(sec)); if (sec < 60) return `${sec}s`; if (sec < 3600) return `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}`; return `${Math.floor(sec / 3600)}h${String(Math.floor(sec % 3600 / 60)).padStart(2, '0')}`; };

  const isMyMessage = m => m.author.id === ME.id && [0, 19, 20].includes(m.type);
  const emojiPath = em => encodeURIComponent(em.id ? `${em.name ?? '_'}:${em.id}` : em.name);
  // Your reactions on other people's messages (those on your own messages go away with them)
  const reactionJobs = m => isMyMessage(m) ? [] : (m.reactions || []).flatMap(rc => [
    ...(rc.me ? [{ msgId: m.id, emoji: rc.emoji, burst: false }] : []),
    ...(rc.me_burst ? [{ msgId: m.id, emoji: rc.emoji, burst: true }] : []),
  ]);
  const jobUrl = (channelId, kind, job) => kind === 'msg'
    ? `${BASE}/channels/${channelId}/messages/${job.id}`
    : `${BASE}/channels/${channelId}/messages/${job.msgId}/reactions/${emojiPath(job.emoji)}/@me${job.burst ? '?location=Message&burst=true' : ''}`;

  function createJobFeed(isStopped) {
    const q = { msg: [], react: [] }, found = { msg: 0, react: 0 }; let waiters = [];
    const wake = () => { const w = waiters; waiters = []; w.forEach(f => f()); };
    return {
      found, finished: false, complete: true, status: 0,
      push(kind, jobs) { if (!jobs.length) return; q[kind].push(...jobs); found[kind] += jobs.length; wake(); },
      finish(complete = true, status = 0) { this.finished = true; this.complete = complete; this.status = status; wake(); },
      async next(kind) { while (!isStopped()) { if (q[kind].length) return q[kind].shift(); if (this.finished) return null; await new Promise(done => { waiters.push(done); sleep(250).then(done); }); } return null; },
    };
  }

  // Reads the history page by page while the deletion already runs on what was found.
  // `complete: false` means a page could not be read: the caller must not act as if everything was cleaned.
  async function readHistory(channelId, feed, { isStopped, hold }) {
    let lastId = null;
    try {
      while (true) {
        while (hold.until > Date.now() && !isStopped()) await pause(hold.until - Date.now(), isStopped);
        const url = new URL(`${BASE}/channels/${channelId}/messages`); url.searchParams.set("limit", "100"); if (lastId) url.searchParams.set("before", lastId);
        const r = await apiFetch(url.toString(), {}, ({ waitMs }) => { hold.until = Math.max(hold.until, Date.now() + waitMs); }, isStopped);
        if (r.status === 404) return feed.finish(true, 404);
        if (!r.ok) return feed.finish(false, r.status);
        const batch = await r.json(); if (!batch.length) return feed.finish();
        feed.push('msg', batch.filter(isMyMessage)); feed.push('react', batch.flatMap(reactionJobs));
        lastId = batch.at(-1).id; if (batch.length < 100) return feed.finish();
      }
    } catch { feed.finish(false, -1); }
  }

  async function runJobs(channelId, feed, { isStopped, onProgress = null, hold = { until: 0 } }) {
    const t0 = Date.now(); let rateLimits = 0, lastErrorStatus = 0, lastReport = 0, offline = 0;
    const lost = () => offline >= 6; // connection lost: give up instead of failing the rest one by one
    const stopped = () => isStopped() || lost();
    const st = { msg: { gate: new RateGate(hold), done: 0, err: 0, workers: 3, refused: [] }, react: { gate: new RateGate(hold), done: 0, err: 0, workers: 2, refused: [] } };
    const report = (force = false) => {
      const now = Date.now(); if (!onProgress || (!force && now - lastReport < 120)) return; lastReport = now;
      onProgress({ deleted: st.msg.done, found: feed.found.msg, errors: st.msg.err, reactDone: st.react.done, reactFound: feed.found.react, reactErr: st.react.err, scanning: !feed.finished, waitMs: Math.max(0, Math.max(hold.until, globalHold) - now), rate: (st.msg.done + st.react.done) / Math.max(1, (now - t0) / 1000) });
    };
    const runOne = async (kind, job) => {
      const gate = st[kind].gate; let tries = 0;
      while (await gate.acquire(stopped)) {
        let r; try { r = await fetch(jobUrl(channelId, kind, job), { method: 'DELETE', headers: { Authorization: TOKEN }, signal: abort.signal }); }
        catch { gate.release(null); offline++; lastErrorStatus = -1; await pause(1500, stopped); continue; }
        gate.release(r); offline = 0;
        if (r.ok || r.status === 404) { gate.ok(); return 'ok'; }
        if (r.status === 401) { authLost = true; lastErrorStatus = 401; return null; }
        if (r.status === 429) { rateLimits++; const body = await r.json().catch(() => ({})), wait = retryAfterMs(r, body); gate.hit(wait); if (body?.global) globalHold = Math.max(globalHold, hold.until); report(true); continue; }
        lastErrorStatus = r.status;
        if (r.status >= 500 && ++tries < 3) { await pause(800 * tries, stopped); continue; }
        if (r.status === 403) st[kind].refused.push(job);
        return 'err'; // 400 / 403: no access or blocked, retrying won't help
      }
      return null; // stopped before an answer: neither done nor refused
    };
    const worker = async kind => { let job; while (!stopped() && (job = await feed.next(kind))) { const res = await runOne(kind, job); if (res === 'ok') st[kind].done++; else if (res === 'err') st[kind].err++; report(); } };
    await Promise.all(['msg', 'react'].flatMap(k => Array.from({ length: st[k].workers }, () => worker(k))));
    if (lost()) { st.msg.err = feed.found.msg - st.msg.done; st.react.err = feed.found.react - st.react.done; }
    report(true);
    return { deleted: st.msg.done, total: feed.found.msg, messageErrors: st.msg.err, reactions: st.react.done, reactionsTotal: feed.found.react, reactionErrors: st.react.err, refusedReactions: st.react.refused, rateLimits, cancelled: isStopped(), lost: lost(), lastErrorStatus };
  }

  // Deletes your messages and removes your reactions. `errors > 0` = something of yours is still there; `unread` = part of the history could not be read.
  // `blockedUserId`: Discord refuses reaction changes with someone you blocked. The user is asked before a short unblock, and the block always comes back.
  async function cleanChannelMessages(channel, progress, label, { blockedUserId = null } = {}) {
    const isStopped = () => isDead() || !!progress?.isCancelled(), hold = { until: 0 };
    let modeSet = false;
    const onProgress = p => {
      if (!progress) return;
      if (!modeSet) { progress.setMode('clean'); modeSet = true; }
      const left = (p.found - p.deleted - p.errors) + (p.reactFound - p.reactDone - p.reactErr);
      const react = p.reactFound ? ` · 💔 ${p.reactDone}/${p.reactFound} reactions` : '';
      const extra = p.scanning ? ' · scanning…' : (p.rate > 0 && left > 0 ? ` · ETA ${fmtEta(left / p.rate)}` : '');
      progress.update(p.deleted, p.found, `🧹 ${label}${react} · ⚡ ${p.rate.toFixed(1)}/s${extra}`, p.errors + p.reactErr);
      if (p.waitMs > 0) progress.setRateLimit(p.waitMs, 0, 0); else progress.clearRateLimit();
    };
    const feed = createJobFeed(isStopped), controls = { stop: false }, reading = readHistory(channel.id, feed, { isStopped: () => controls.stop || isStopped(), hold });
    const res = await runJobs(channel.id, feed, { isStopped, onProgress, hold });
    controls.stop = true; await reading;
    if (blockedUserId && res.refusedReactions.length && !res.cancelled && !res.lost) {
      const jobs = res.refusedReactions, n = jobs.length;
      const go = await choiceDialog({ title: `💔 ${n} reaction${n > 1 ? 's' : ''} left with ${label}`, message: `Discord refuses to remove reactions while <b style="color:#fff">${esc(label)}</b> is blocked. Unblock them for a moment, remove the reactions, then block them again?<br><br><span style="color:#faa61a">⚠️ They can message you until the block is back. Don't close the tab meanwhile.</span>`, choices: [{ label: 'Keep the reactions', value: null }, { label: '🔓 Unblock, remove, block again', value: 'go', danger: true }] });
      if (!go) { res.keptReactions = n; res.reactionErrors -= n; }
      else {
        let unblocked = false;
        try {
          // Assume unblocked as soon as the request leaves: a lost answer must not leave the person unblocked.
          unblocked = true; unblocked = await removeFriendAPI(blockedUserId, null, isStopped);
          if (unblocked) {
            const again = createJobFeed(isStopped); again.push('react', jobs); again.finish();
            const retry = await runJobs(channel.id, again, { isStopped, hold, onProgress: p => onProgress({ ...p, deleted: res.deleted, found: res.total, errors: res.messageErrors, reactDone: res.reactions + p.reactDone, reactFound: res.reactionsTotal }) });
            res.reactions += retry.reactions; res.reactionErrors += retry.reactionErrors - n; res.lost = retry.lost;
          }
        } catch {} finally {
          let back = !unblocked;
          for (let i = 0; i < 4 && !back; i++) { try { back = await blockUserAPI(blockedUserId, null, undefined, true); } catch {} if (!back) await sleep(1500); }
          if (!back) { res.reblockFailed = true; console.warn(`⚠️ Could not block ${label} (${blockedUserId}) again. Do it manually!`); }
        }
        res.cancelled = isStopped();
      }
    }
    const unread = !feed.complete && !res.cancelled;
    return { ...res, unread, errors: res.messageErrors + res.reactionErrors + (unread ? 1 : 0), skipped: feed.complete && !res.cancelled && !res.total && !res.reactionsTotal };
  }
  const cleanErrorText = res => {
    const some = (n, word) => n ? `${n} ${word}${n > 1 ? 's' : ''}` : '';
    const left = [some(res.messageErrors, 'message'), some(res.reactionErrors, 'reaction')].filter(Boolean).join(' and ');
    return [res.unread && "couldn't read the whole conversation", left && `${left} could not be deleted`, res.lost && 'connection lost'].filter(Boolean).join(', ');
  };
  // #endregion network core

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const createdAt = id => new Date(Number((BigInt(id) >> 22n) + 1420070400000n));
  const fmtDate = d => d ? d.toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' }) : 'unknown';
  const fmtDateTime = ts => { if (!ts) return 'unknown'; const d = new Date(ts); return d.toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }); };
  const displayName = u => u.global_name || u.username;
  const avatarUrl = u => u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.webp?size=64` : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;
  const iconUrl = g => g.icon ? `https://cdn.discordapp.com/channel-icons/${g.id}/${g.icon}.webp?size=64` : null;
  const serverIconUrl = s => s.icon ? `https://cdn.discordapp.com/icons/${s.id}/${s.icon}.webp?size=64` : null;
  const fmtRelative = d => { if (!d) return 'never'; const diff = Date.now() - d.getTime(), abs = Math.abs(diff), DAY = 86400000; if (abs < 60000) return diff > 0 ? 'just now' : 'in a moment'; if (abs < 3600000) return diff > 0 ? `${Math.floor(abs/60000)} min ago` : `in ${Math.floor(abs/60000)} min`; if (abs < DAY) return diff > 0 ? `${Math.floor(abs/3600000)} h ago` : `in ${Math.floor(abs/3600000)} h`; if (abs < 30*DAY) return diff > 0 ? `${Math.floor(abs/DAY)} d ago` : `in ${Math.floor(abs/DAY)} d`; if (abs < 365*DAY) return diff > 0 ? `${Math.floor(abs/(30*DAY))} mo ago` : `in ${Math.floor(abs/(30*DAY))} mo`; return diff > 0 ? `${Math.floor(abs/(365*DAY))} y ago` : `in ${Math.floor(abs/(365*DAY))} y`; };
  const fmtTsRelative = ts => fmtRelative(new Date(ts));

  const PREF_KEY = '__dt_prefs_v1'; const loadPrefs = () => { try { return JSON.parse(storage.getItem(PREF_KEY)) || {}; } catch { return {}; } }; const savePrefs = (p) => { try { storage.setItem(PREF_KEY, JSON.stringify(p)); } catch {} }; const prefs = loadPrefs();
  const SILENT_KEY = '__dt_silent'; const loadSilentPref = () => { try { const v = storage.getItem(SILENT_KEY); return v === null ? true : v === '1'; } catch { return true; } }; const saveSilentPref = v => { try { storage.setItem(SILENT_KEY, v ? '1' : '0'); } catch {} };

  // ════════════════════════════════════════════════════════
  //  GUILD SETTINGS — Webpack Store (évite le CORS)
  // ════════════════════════════════════════════════════════
  const GUILD_SETTINGS_CACHE_KEY = '__dt_guild_settings_v1';
  const loadGuildSettingsCache = () => { try { return JSON.parse(storage.getItem(GUILD_SETTINGS_CACHE_KEY)) || {}; } catch { return {}; } };
  const saveGuildSettingsCache = () => { try { storage.setItem(GUILD_SETTINGS_CACHE_KEY, JSON.stringify(guildSettingsCache)); } catch {} };
  const guildSettingsCache = loadGuildSettingsCache();

  const applyGuildSettingsToServer = (server, raw) => {
    if (!server || !raw) return;
    server.mutedUntil = raw.mute_config?.end_time ? new Date(raw.mute_config.end_time).getTime() : null;
    server.muted = raw.muted === true && !(server.mutedUntil && server.mutedUntil <= Date.now()); // Discord keeps muted:true after a timed mute has expired
    server.notifications = typeof raw.message_notifications === 'number' ? raw.message_notifications : 0;
    server.suppressEveryone = raw.suppress_everyone === true;
    server.suppressRoles = raw.suppress_roles === true;
    server.mobilePush = raw.mobile_push !== false;
  };

  // ✅ Lecture fiable via PATCH {} (= GET déguisé qui retourne les vraies valeurs)
  // (getGuildSettings() du Webpack store est obfusqué par Discord → retourne i18n)
  const readGuildSettings = async (guildId) => {
    try {
      const r = await apiFetch(`${BASE}/users/@me/guilds/${guildId}/settings`, {
        method: 'PATCH',
        body: JSON.stringify({}),
      });
      if (!r.ok) return null;
      const data = await r.json();
      guildSettingsCache[guildId] = data;
      saveGuildSettingsCache();
      return data;
    } catch { return null; }
  };

  async function updateGuildSettingsAPI(guildId, settings, onWait = null) {
    try {
      // ✅ Endpoint correct (le même que readGuildSettings)
      const r = await apiFetch(`${BASE}/users/@me/guilds/${guildId}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(settings),
      }, onWait);
      if (r.ok) {
        const data = await r.json();
        guildSettingsCache[guildId] = data;
        saveGuildSettingsCache();
        return data;
      }
      console.warn(`⚠️ PATCH guild settings ${guildId} failed: ${r.status}`);
    } catch (e) {
      console.warn('updateGuildSettingsAPI error:', e);
    }
    return null;
  }

  // window.name can be written by any site opened earlier in this tab: keep only well-formed entries.
  const HIST_KINDS = ['friend', 'group', 'notfriend', 'server', 'block', 'unblock', 'request', 'clean'];
  const normalizeHistory = raw => (Array.isArray(raw) ? raw : []).filter(h => h && HIST_KINDS.includes(h.kind) && /^\d{1,25}$/.test(h.id)).map(h => {
    const out = { ...h, id: String(h.id) };
    for (const k of ['dmDeleted', 'msgDeleted', 'size', 'removedAt', 'leftAt', 'at', 'friendSince', 'createdTs']) if (k in out) out[k] = Number(out[k]) || 0;
    for (const k of ['avatarUrl', 'iconUrl']) if (k in out && !/^https:\/\/cdn\.discordapp\.com\/[\w\/.?=-]+$/.test(out[k])) out[k] = null;
    for (const k of ['name', 'username', 'global_name']) if (out[k] != null) out[k] = String(out[k]);
    return out;
  });
  const HISTORY_MAX = 500; const WN_KEY = '__dt_history_v1__'; let history = [];
  try { if (typeof window.name === 'string' && window.name.startsWith(WN_KEY)) history = normalizeHistory(JSON.parse(window.name.slice(WN_KEY.length))); } catch {}
  
  const saveHistory = () => { try { if (history.length > HISTORY_MAX) history = history.slice(0, HISTORY_MAX); window.name = WN_KEY + JSON.stringify(history); } catch {} };
  const pushHistory = (entry) => { history = history.filter(h => !(h.id === entry.id && h.kind === entry.kind)); history.unshift(entry); saveHistory(); const hc = document.getElementById('dt-hcount'); if (hc) hc.textContent = history.length; if (activeTab === 'history') renderHistory(); };
  const clearHistory = () => { history = []; saveHistory(); const hc = document.getElementById('dt-hcount'); if (hc) hc.textContent = '0'; if (activeTab === 'history') renderHistory(); };

  showLoadingModal('Connecting to Discord');
  setLoadingStep('Connecting to Discord', 5);
  await sleep(120);
  setLoadingStep('Fetching your profile', 15);
  await sleep(100);

  const [rMe, rRel, rCh, rGuilds] = await Promise.all([apiFetch(`${BASE}/users/@me`), apiFetch(`${BASE}/users/@me/relationships`), apiFetch(`${BASE}/users/@me/channels`), apiFetch(`${BASE}/users/@me/guilds`)]);

  setLoadingStep('Verifying session', 35); await sleep(80);
  if (!rMe.ok) throw new Error(`Could not fetch profile (${rMe.status})`);
  if (!rRel.ok) throw new Error(`Could not fetch friends (${rRel.status})`);
  if (!rCh.ok) throw new Error(`Could not fetch channels (${rCh.status})`);
  if (!rGuilds.ok) throw new Error(`Could not fetch servers (${rGuilds.status})`);

  setLoadingStep('Reading your profile', 45); await sleep(100);
  const ME = await rMe.json();
  setLoadingStep('Loading your friends list', 55); await sleep(80);

  // Relationship types: 1 = friend, 2 = blocked, 3 = incoming request, 4 = outgoing request
  const relsRaw = await rRel.json();
  const toRel = r => ({ id: r.id, user: r.user, since: r.since ? new Date(r.since) : null, created: createdAt(r.id) });
  let friends = relsRaw.filter(r => r.type === 1).map(toRel);
  let blocked = relsRaw.filter(r => r.type === 2).map(toRel);
  let pending = relsRaw.filter(r => r.type === 3 || r.type === 4).map(r => ({ ...toRel(r), incoming: r.type === 3 }));
  const friendIds = new Set(friends.map(f => f.id));
  const isBlocked = id => blocked.some(b => b.id === id);

  setLoadingStep('Reading your conversations', 65); await sleep(80);
  const channels = await rCh.json();
  const dmChannelByUserId = new Map(), dmLastByUserId = new Map();
  for (const ch of channels) { if (ch.type === 1 && ch.recipients?.[0]) { dmChannelByUserId.set(ch.recipients[0].id, ch.id); if (ch.last_message_id) dmLastByUserId.set(ch.recipients[0].id, createdAt(ch.last_message_id)); } }

  const toGroup = ch => { const rec = ch.recipients ?? []; return { id: ch.id, name: ch.name || (rec.length ? rec.map(u => u.global_name || u.username).join(', ') : `Unnamed group`), named: !!ch.name, size: rec.length + 1, solo: rec.length === 0, icon: ch.icon || null, created: createdAt(ch.id), last: ch.last_message_id ? createdAt(ch.last_message_id) : null, members: rec.map(u => `${u.username}`).join(' ') }; };
  let groups = channels.filter(ch => ch.type === 3).map(toGroup);

  setLoadingStep('Scanning your DMs', 75); await sleep(80);
  const notFriendChannels = channels.filter(ch => ch.type === 1 && ch.recipients?.[0] && !friendIds.has(ch.recipients[0].id)).map(ch => ({ id: ch.id, user: ch.recipients[0], lastMessageId: ch.last_message_id || null, lastMessage: ch.last_message_id ? createdAt(ch.last_message_id) : null }));
  let notFriends = notFriendChannels.map(c => ({ id: c.user.id, user: c.user, channelId: c.id, created: createdAt(c.user.id), last: c.lastMessage, count: -1 }));

  setLoadingStep('Loading your servers', 80); await sleep(80);
  const guildsRaw = await rGuilds.json();

  // 🔥 FIX Webpack: SortedGuildStore (recherche stricte)
  let sidebarOrder = [];
  try {
    let store = null;
    window.webpackChunkdiscord_app?.push([[Symbol()], {}, ({ c }) => {
      for (const id in c) {
        const exp = c[id]?.exports;
        if (!exp) continue;
        for (const v of [exp, exp?.default, ...Object.values(exp)]) {
          if (!v || typeof v !== 'object') continue;
          try {
            if (typeof v.getFlattenedGuildIds === 'function') {
              const test = v.getFlattenedGuildIds();
              // Vérifie que c'est bien un tableau d'IDs de serveurs (17-20 chiffres)
              if (Array.isArray(test) && test.length > 0 && typeof test[0] === 'string' && /^\d{17,20}$/.test(test[0])) {
                store = v;
              }
            }
          } catch (_) {}
        }
      }
    }]);
    window.webpackChunkdiscord_app?.pop();
    if (store) sidebarOrder = store.getFlattenedGuildIds() || [];
  } catch (e) {}

  if (sidebarOrder.length === 0) {
    try {
      const rSettings = await apiFetch(`${BASE}/users/@me/settings`);
      if (rSettings.ok) {
        const settings = await rSettings.json();
        if (settings.guild_folders) for (const folder of settings.guild_folders) if (Array.isArray(folder.guild_ids)) sidebarOrder.push(...folder.guild_ids);
      }
    } catch (e) {}
  }

  const realGuildIds = new Set(guildsRaw.map(g => g.id));
  const sidebarPos = new Map();
  sidebarOrder.forEach((id, i) => { if (realGuildIds.has(id)) sidebarPos.set(id, i); });

  let servers = guildsRaw.map((g, index) => {
    const srv = { id: g.id, name: g.name, icon: g.icon || null, owner: !!g.owner, features: g.features || [], created: createdAt(g.id), originalIndex: sidebarPos.has(g.id) ? sidebarPos.get(g.id) : (10000 + index), muted: false, mutedUntil: null, notifications: 0, suppressEveryone: false, suppressRoles: false, mobilePush: true };
    const cached = guildSettingsCache[g.id];
    if (cached) applyGuildSettingsToServer(srv, cached);
    return srv;
  });

  setLoadingStep('Preparing the interface', 88); await sleep(100);

  const DAY = 86400000;
  const isNewAccount     = f => (Date.now() - f.created.getTime()) < 30 * DAY;
  const isNoAvatar       = f => !f.user.avatar;
  const isFreshFriend    = f => f.since && (Date.now() - f.since.getTime()) < 7 * DAY;
  const isLongTimeFriend = f => f.since && (Date.now() - f.since.getTime()) > 365 * DAY;
  const isNewGroup  = g => (Date.now() - g.created.getTime()) < 30 * DAY;
  const isOldGroup  = g => (Date.now() - g.created.getTime()) > 365 * DAY;
  const isInactive  = g => !g.last || (Date.now() - g.last.getTime()) > 90 * DAY;
  const isNewServer = s => (Date.now() - s.created.getTime()) < 30 * DAY;
  const isOldServer = s => (Date.now() - s.created.getTime()) > 365 * DAY;

  function badgesForFriend(f) { const out = []; if (isNewAccount(f)) out.push({ icon: '🆕', label: 'New account', color: '#5865f2' }); if (isNoAvatar(f)) out.push({ icon: '👻', label: 'No avatar', color: '#b5bac1' }); if (isFreshFriend(f)) out.push({ icon: '🌱', label: '< 7 days', color: '#23a55a' }); if (isLongTimeFriend(f)) out.push({ icon: '⏳', label: '> 1 year', color: '#faa61a' }); return out; }
  function badgesForGroup(g) { const out = []; if (g.solo) out.push({ icon: '👤', label: 'Solo', color: '#faa61a' }); if (isNewGroup(g)) out.push({ icon: '🆕', label: 'New', color: '#5865f2' }); if (isOldGroup(g)) out.push({ icon: '⏳', label: 'Old', color: '#b5bac1' }); if (isInactive(g)) out.push({ icon: '💤', label: 'Inactive', color: '#949ba4' }); return out; }
  function badgesForNotFriend(nf) { const out = []; const u = nf.user; if ((Date.now() - createdAt(u.id).getTime()) < 30 * DAY) out.push({ icon: '🆕', label: 'New', color: '#5865f2' }); if (!u.avatar) out.push({ icon: '👻', label: 'No avatar', color: '#b5bac1' }); if (isBlocked(u.id)) out.push({ icon: '🚫', label: 'Blocked', color: '#da373c' }); if (nf.count > 0) out.push({ icon: '💬', label: `${nf.count} msg`, color: '#5865f2' }); else if (nf.count === 0 && !nf.anyMessage) out.push({ icon: '📭', label: 'Empty', color: '#949ba4' }); else if (nf.count === 0) out.push({ icon: '💤', label: 'No reply', color: '#949ba4' }); return out; }
  function badgesForServer(s) { const out = []; if (s.owner) out.push({ icon: '👑', label: 'Owned', color: '#faa61a' }); if (s.muted) out.push({ icon: '🔕', label: 'Muted', color: '#da373c' }); if (s.notifications === 1) out.push({ icon: '📢', label: '@mentions', color: '#5865f2' }); if (s.notifications === 2) out.push({ icon: '🔕', label: 'Nothing', color: '#da373c' }); if (s.suppressEveryone) out.push({ icon: '@', label: '@everyone', color: '#949ba4' }); if (isNewServer(s)) out.push({ icon: '🆕', label: 'Recent', color: '#5865f2' }); if (isOldServer(s)) out.push({ icon: '⏳', label: 'Old', color: '#b5bac1' }); return out; }

  let _flux = null, _fluxTried = false;
  function getFluxDispatcher() { if (_fluxTried) return _flux; _fluxTried = true; let found = null; window.webpackChunkdiscord_app?.push([[Symbol()], {}, ({ c }) => { for (const id in c) { const exp = c[id]?.exports; if (!exp) continue; for (const v of [exp, exp?.default, ...Object.values(exp)]) { try { if (v && typeof v.dispatch === 'function' && '_actionHandlers' in v) { found = v; return; } } catch {} } } }]); window.webpackChunkdiscord_app?.pop(); _flux = found; return _flux; }
  
  let _presenceStore = null, _presenceStoreTried = false;
  function getPresenceStore() {
    if (_presenceStoreTried) return _presenceStore; _presenceStoreTried = true;
    const candidates = [];
    window.webpackChunkdiscord_app?.push([[Symbol()], {}, ({ c }) => { for (const id in c) { const exp = c[id]?.exports; if (!exp) continue; for (const v of [exp, exp?.default, ...Object.values(exp)]) { if (!v || typeof v !== 'object') continue; try { if (typeof v.getStatus === 'function' && typeof v.getActivities === 'function' && typeof v.addChangeListener === 'function' && '_changeCallbacks' in v && '_dispatcher' in v) { if (!candidates.includes(v)) candidates.push(v); } } catch {} } } }]);
    window.webpackChunkdiscord_app?.pop();
    const valid = [];
    for (const obj of candidates) { try { if (obj.getStatus('000000000000000000') === 'offline') valid.push(obj); } catch {} }
    _presenceStore = valid.length ? valid[0] : (candidates.length ? candidates[0] : null);
    return _presenceStore;
  }

  const STATUS_META = { online: { color: '#45a366', mask: 'svg-mask-status-online', label: 'Online' }, idle: { color: '#ffc04e', mask: 'svg-mask-status-idle', label: 'Idle' }, dnd: { color: '#f23f43', mask: 'svg-mask-status-dnd', label: 'Do Not Disturb' }, offline: { color: '#84858d', mask: 'svg-mask-status-offline', label: 'Offline' } };
  function getStatus(userId) { if (!_presenceStoreTried) getPresenceStore(); if (!_presenceStore) return 'offline'; try { const s = _presenceStore.getStatus(userId); return STATUS_META[s] ? s : 'offline'; } catch { return 'offline'; } }
  
  const STATUS_FILTER_CYCLE = ['online', 'idle', 'dnd', 'offline'];
  const STATUS_FILTER_LABEL = { online: { icon: '🟢', label: 'Online' }, idle: { icon: '🟡', label: 'Idle' }, dnd: { icon: '🔴', label: 'DND' }, offline: { icon: '⚫', label: 'Offline' } };
  
  function avatarWithStatus(user, size = 40, opts = {}) {
    const st = opts.status ?? getStatus(user.id); const meta = STATUS_META[st]; const maskSize = size <= 32 ? 44 : 80;
    return `<div class="dt-av-wrap" style="width:${size}px;height:${size}px"><svg class="dt-av-svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><foreignObject x="0" y="0" width="${size}" height="${size}" mask="url(#svg-mask-avatar-status-round-${maskSize})"><img src="${esc(opts.url ?? avatarUrl(user))}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;display:block"></foreignObject><rect x="${size * 0.75}" y="${size * 0.75}" width="${size * 0.25}" height="${size * 0.25}" fill="${meta.color}" mask="url(#${meta.mask})" class="dt-status-rect" data-uid="${esc(user.id)}" data-size="${size}"></rect></svg></div>`;
  }
  function refreshStatusDots() { document.querySelectorAll('.dt-status-rect[data-uid]').forEach(rect => { const uid = rect.dataset.uid; const st = getStatus(uid); if (rect.dataset.status === st) return; rect.dataset.status = st; const meta = STATUS_META[st]; rect.setAttribute('fill', meta.color); rect.setAttribute('mask', `url(#${meta.mask})`); }); }
  function openProfile(userId) { try { const el = document.querySelector(`img[src*="/users/${userId}/"]`)?.closest('[role="listitem"]'); if (el) { el.click(); return; } } catch {} try { const flux = getFluxDispatcher(); if (flux) { flux.dispatch({ type: 'USER_PROFILE_MODAL_OPEN', userId }); return; } } catch {} window.open(`discord://-/users/${userId}`); }
  function navigateToChannel(channelId) { const path = `/channels/@me/${channelId}`; if (location.pathname === path) return; window.history.pushState({}, '', path); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }
  function navigateToGuild(guildId) { const path = `/channels/${guildId}`; if (location.pathname.startsWith(path)) return; window.history.pushState({}, '', path); window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); }

  // DMs that the script had to open itself (to count / delete messages). They get closed again
  // afterwards so the user's DM list doesn't fill up with conversations they never opened.
  const tempChannels = new Map();
  async function resolveDMChannel(userId, temp = false) { let id = dmChannelByUserId.get(userId); if (id) { if (!temp) tempChannels.delete(userId); return id; } try { const r = await apiFetch(`${BASE}/users/@me/channels`, { method: 'POST', body: JSON.stringify({ recipient_id: userId }) }); if (r.ok) { const ch = await r.json(); dmChannelByUserId.set(userId, ch.id); if (temp) tempChannels.set(userId, ch.id); return ch.id; } } catch {} return null; }
  async function cleanupTempChannels(force = false) { for (const [uid, ch] of [...tempChannels]) { tempChannels.delete(uid); if (dmChannelByUserId.get(uid) !== ch) continue; if (await closeDMChannel(ch, force)) dmChannelByUserId.delete(uid); } }
  cleanups.push(() => { void cleanupTempChannels(true); });
  // No Content-Type: Discord can reject a bodiless DELETE that claims JSON.
  // If Discord accepted but the row stays in the sidebar, its own "Close DM" button refreshes the display.
  // Never clicked when the API refused: that would work around the refusal.
  const dmSidebarRow = channelId => document.querySelector(`a[href="/channels/@me/${channelId}"]`)?.closest('li');
  async function closeDMChannel(channelId, force = false) {
    if (!channelId) return false;
    try {
      const r = await apiFetch(`${BASE}/channels/${channelId}`, { method: 'DELETE', headers: { Authorization: TOKEN }, force });
      if (!r.ok && r.status !== 404) { console.warn(`⚠️ Close DM ${channelId}: HTTP ${r.status}`); return false; }
    } catch { return false; }
    if (force) return true;
    for (let i = 0; i < 10 && dmSidebarRow(channelId) && !isDead(); i++) await sleep(150);
    if (!isDead()) dmSidebarRow(channelId)?.querySelector('[class*="closeButton"], [aria-label="Fermer le MP"], [aria-label="Close DM"]')?.click();
    return true;
  }
  async function openDM(userId) { let channelId = await resolveDMChannel(userId); if (!channelId) { window.open(`discord://-/users/${userId}`); return false; } navigateToChannel(channelId); return true; }

  async function quickCountMyMessages(channelId) { try { const url = new URL(`${BASE}/channels/${channelId}/messages`); url.searchParams.set("limit", "100"); const r = await apiFetch(url.toString()); if (!r.ok) return 0; return (await r.json()).filter(isMyMessage).length; } catch { return 0; } } // only a hint for the dialogs, the real clean reads everything

  // DELETE on a relationship = unfriend / unblock / ignore or cancel a request
  async function removeFriendAPI(id, onWait, isStopped) { const r = await apiFetch(`${BASE}/users/@me/relationships/${id}`, { method: 'DELETE' }, onWait, isStopped); return r.status === 204 || r.status === 200 || r.status === 404; }
  async function blockUserAPI(id, onWait, isStopped, force = false) { const r = await apiFetch(`${BASE}/users/@me/relationships/${id}`, { method: 'PUT', body: JSON.stringify({ type: 2 }), force }, onWait, isStopped); return r.ok; }
  async function acceptRequestAPI(id, onWait, isStopped) { const r = await apiFetch(`${BASE}/users/@me/relationships/${id}`, { method: 'PUT', body: JSON.stringify({}) }, onWait, isStopped); return r.ok; }
  async function leaveGroupAPI(group, silent = true, onWait = null, isStopped = undefined) { try { const r = await apiFetch(`${BASE}/channels/${group.id}${silent ? '?silent=true' : ''}`, { method: "DELETE" }, onWait, isStopped); return r.status === 200 || r.status === 204 || r.status === 404; } catch (e) { console.warn(`Could not leave ${group.name}:`, e.message); return false; } }
  async function leaveGuildAPI(guildId, onWait = null, isStopped = undefined) {
    // Discord refuse qu'un propriétaire quitte son serveur (400) : on évite l'appel
    // et on renvoie un message clair au lieu d'une erreur API opaque.
    if (servers.find(x => x.id === guildId)?.owner) return { success: false, status: 0, message: 'You own this server: transfer ownership or delete it first' };
    try {
      // Headers spécifiques SANS le Content-Type : cette requête DELETE n'a pas de body
      const r = await apiFetch(`${BASE}/users/@me/guilds/${guildId}`, { method: 'DELETE', headers: { Authorization: TOKEN } }, onWait, isStopped);
      if (r.ok) return { success: true };
      const body = await r.json().catch(() => ({}));
      console.error(`❌ Leave failed [${r.status}] for ${guildId}:`, body);
      return { success: false, status: r.status, message: body?.message || 'Unknown error' };
    } catch (e) {
      return { success: false, status: -1, message: e.message };
    }
  }

  // First click arms the button, second one confirms. A plain double click only arms it.
  function confirmTwice(btn, armedLabel = '⚠ sure?') {
    const disarm = () => { clearTimeout(btn._armTimer); delete btn.dataset.armed; btn.classList.remove('armed'); btn.textContent = btn.dataset.label; };
    if (!btn.dataset.armed) { btn.dataset.label = btn.textContent; btn.dataset.armed = Date.now(); btn.classList.add('armed'); btn.textContent = armedLabel; btn._armTimer = setTimeout(disarm, 3000); return false; }
    if (Date.now() - Number(btn.dataset.armed) < 450) return false;
    disarm(); return true;
  }

  // Shared by every dialog. Escape, a click outside or a newer dialog all resolve to null, which always means "do nothing".
  function mountDialog(ov, dialog, titleEl, focusEl, resolve) {
    dismissDialog?.();
    const opener = document.activeElement;
    const close = value => { if (dismissDialog !== dismiss) return; dismissDialog = null; window.removeEventListener('keydown', onKey, true); ov.remove(); if (opener?.isConnected) opener.focus({ preventScroll: true }); resolve(value); };
    const dismiss = () => close(null);
    const onKey = e => {
      e.stopImmediatePropagation(); // Discord has its own Escape and typing shortcuts
      if (e.key === 'Escape') { e.preventDefault(); dismiss(); return; }
      if ((e.key === 'Enter' || e.key === ' ') && e.repeat) { e.preventDefault(); return; }
      if (e.key !== 'Tab') return;
      const f = [...dialog.querySelectorAll('button')], i = f.indexOf(document.activeElement);
      e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length]?.focus();
    };
    dismissDialog = dismiss;
    titleEl.id = '__dt_dialog_title'; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', titleEl.id);
    ov.addEventListener('click', e => { if (e.target === ov) dismiss(); });
    window.addEventListener('keydown', onKey, true);
    ov.append(dialog); document.body.append(ov); focusEl?.focus();
    return close;
  }
  // Names what a bulk action is about to touch, including selected items the current filter hides.
  const targetsHtml = (names, hidden = 0) => `<div style="margin-top:8px;font-size:12px;color:#949ba4;overflow-wrap:anywhere">${names.slice(0, 6).map(esc).join(', ')}${names.length > 6 ? ` +${names.length - 6}` : ''}${hidden ? `<br><span style="color:#faa61a">${hidden} of them hidden by the current filter.</span>` : ''}</div>`;

  function choiceDialog({ title, message, choices }) {
    return new Promise(resolve => {
      const ov = document.createElement('div'); ov.id = '__dt_confirm'; Object.assign(ov.style, { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: '100001', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: '"gg sans","Noto Sans",sans-serif' });
      const box = document.createElement('div'); Object.assign(box.style, { background: '#313338', borderRadius: '12px', padding: '24px 28px 22px', width: '480px', maxWidth: '92vw', color: '#dbdee1', textAlign: 'center', boxShadow: '0 12px 48px rgba(0,0,0,0.85), 0 0 0 1px rgba(255,255,255,0.06)' });
      const t = document.createElement('div'); t.textContent = title; Object.assign(t.style, { fontSize: '18px', fontWeight: '700', color: '#fff', marginBottom: '10px' });
      const m = document.createElement('div'); m.innerHTML = message; Object.assign(m.style, { fontSize: '13px', color: '#b5bac1', lineHeight: '1.55', marginBottom: '20px', textAlign: 'left' });
      box.append(t, m);
      const row = document.createElement('div'); Object.assign(row.style, { display: 'flex', gap: '8px', flexWrap: 'wrap' });
      let close, safeBtn = null;
      for (const c of choices) {
        const bg = c.danger ? '#da373c' : '#4e5058', hover = c.danger ? '#a12d31' : '#6d6f78';
        const b = document.createElement('button'); b.textContent = c.label; Object.assign(b.style, { flex: '1 1 0', minWidth: '110px', padding: '10px 14px', borderRadius: '6px', border: 'none', background: bg, color: '#fff', fontSize: '13px', fontWeight: '600', cursor: 'pointer', transition: 'background .15s', fontFamily: 'inherit' });
        b.onmouseenter = () => b.style.background = hover; b.onmouseleave = () => b.style.background = bg; b.onclick = () => close(c.value);
        if (c.value === null || !safeBtn) safeBtn = b;
        row.append(b);
      }
      box.append(row); close = mountDialog(ov, box, t, safeBtn, resolve);
    });
  }

  function openServerSettingsModal(server) {
    return new Promise(resolve => {
      const ov = document.createElement('div'); ov.id = '__dt_confirm'; Object.assign(ov.style, { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: '100001', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: '"gg sans","Noto Sans",sans-serif' });
      const box = document.createElement('div'); Object.assign(box.style, { background: '#313338', borderRadius: '12px', padding: '22px 24px 20px', width: '500px', maxWidth: '94vw', maxHeight: '82vh', overflowY: 'auto', color: '#dbdee1', boxShadow: '0 12px 48px rgba(0,0,0,0.85), 0 0 0 1px rgba(255,255,255,0.06)' });
      const muteLeft = server.mutedUntil ? Math.round((server.mutedUntil - Date.now()) / 1000) : null, stillMuted = server.muted && (muteLeft === null || muteLeft > 0);
      const state = { muted: stillMuted, muteDuration: stillMuted ? (muteLeft ?? -1) : 0, notifications: server.notifications ?? 0, suppressEveryone: server.suppressEveryone ?? false, suppressRoles: server.suppressRoles ?? false, mobilePush: server.mobilePush ?? true };
      const title = document.createElement('div'); title.textContent = server.name; Object.assign(title.style, { fontSize: '18px', fontWeight: '700', color: '#fff', marginBottom: '4px' });
      const subtitle = document.createElement('div'); subtitle.textContent = server.id ? `Created ${fmtDate(server.created)}${server.owner ? ' · 👑 Owner' : ''}` : 'These settings replace the current ones on every selected server'; Object.assign(subtitle.style, { fontSize: '11px', color: '#949ba4', marginBottom: '18px' });
      box.append(title, subtitle);
      const sectionLabel = text => { const el = document.createElement('div'); el.textContent = text; Object.assign(el.style, { fontSize: '11px', fontWeight: '700', color: '#b5bac1', textTransform: 'uppercase', letterSpacing: '0.02em', marginTop: '16px', marginBottom: '8px' }); return el; };

      const refreshNotifButtons = () => { notifRow.querySelectorAll('button').forEach(b => { const active = state.notifications === Number(b.dataset.value); b.style.background = active ? '#5865f2' : 'transparent'; b.style.borderColor = active ? '#5865f2' : '#4e5058'; b.style.color = active ? '#fff' : '#dbdee1'; }); };
      const refreshMuteButtons = () => { muteRow.querySelectorAll('button').forEach(b => { const v = Number(b.dataset.duration); const active = state.muted ? (v === state.muteDuration || (v === -1 && state.muteDuration === -1)) : v === 0; b.style.background = active ? '#5865f2' : 'transparent'; b.style.borderColor = active ? '#5865f2' : '#4e5058'; b.style.color = active ? '#fff' : '#dbdee1'; }); };

      box.append(sectionLabel('Notification Settings'));
      const notifRow = document.createElement('div'); Object.assign(notifRow.style, { display: 'flex', gap: '6px', flexWrap: 'wrap' });
      [{ value: 0, label: '🔔 All' }, { value: 1, label: '📢 @mentions' }, { value: 2, label: '🔕 Nothing' }].forEach(opt => {
        const b = document.createElement('button'); b.textContent = opt.label; b.dataset.value = opt.value; Object.assign(b.style, { flex: '1 1 0', minWidth: '100px', padding: '9px 10px', borderRadius: '6px', border: '1px solid #4e5058', background: 'transparent', color: '#dbdee1', fontSize: '12px', fontWeight: '600', cursor: 'pointer', fontFamily: 'inherit' });
        b.onclick = () => { state.notifications = opt.value; refreshNotifButtons(); }; notifRow.append(b);
      });
      refreshNotifButtons(); box.append(notifRow);

      box.append(sectionLabel('Mute Server'));
      const muteRow = document.createElement('div'); Object.assign(muteRow.style, { display: 'flex', gap: '6px', flexWrap: 'wrap' });
      [{ label: 'Off', value: 0 }, { label: '15 min', value: 900 }, { label: '1 h', value: 3600 }, { label: '8 h', value: 28800 }, { label: '24 h', value: 86400 }, { label: 'Forever', value: -1 }].forEach(opt => {
        const b = document.createElement('button'); b.textContent = opt.label; b.dataset.duration = opt.value; Object.assign(b.style, { flex: '1 1 0', minWidth: '60px', padding: '9px 8px', borderRadius: '6px', border: '1px solid #4e5058', background: 'transparent', color: '#dbdee1', fontSize: '12px', fontWeight: '600', cursor: 'pointer', fontFamily: 'inherit' });
        b.onclick = () => { state.muted = opt.value !== 0; state.muteDuration = opt.value; refreshMuteButtons(); }; muteRow.append(b);
      });
      refreshMuteButtons(); box.append(muteRow);

      const footer = document.createElement('div'); Object.assign(footer.style, { display: 'flex', gap: '8px', marginTop: '20px' });
      const cancelBtn = document.createElement('button'); cancelBtn.textContent = 'Cancel'; Object.assign(cancelBtn.style, { flex: '1', padding: '10px', borderRadius: '6px', border: 'none', background: '#4e5058', color: '#fff', fontSize: '13px', fontWeight: '600', cursor: 'pointer', fontFamily: 'inherit' }); cancelBtn.onclick = () => close(null);
      const saveBtn = document.createElement('button'); saveBtn.textContent = '💾 Save'; Object.assign(saveBtn.style, { flex: '1', padding: '10px', borderRadius: '6px', border: 'none', background: '#5865f2', color: '#fff', fontSize: '13px', fontWeight: '600', cursor: 'pointer', fontFamily: 'inherit' }); saveBtn.onclick = () => close(state);
      footer.append(cancelBtn, saveBtn); box.append(footer);
      const close = mountDialog(ov, box, title, cancelBtn, resolve);
    });
  }

  let progressSeq = 0;
  function createProgressOverlay(initialMode = 'remove', silent = true) {
    document.getElementById('__dt_progress')?.remove();
    const mine = ++progressSeq; let _cancelled = false, _mode = initialMode, _currentDone = 0, _currentTotal = 0, _currentErr = 0;
    const configs = {
      remove: { icon: '🗑', title: 'Removing friends', noun: 'Removed', word: 'friend', done: 'removed', color: '#da373c' },
      leave: { icon: '🚪', title: 'Leaving groups', noun: 'Left', word: 'group', done: 'left', color: '#da373c' },
      server: { icon: '🌐', title: 'Leaving servers', noun: 'Left', word: 'server', done: 'left', color: '#da373c' },
      clean: { icon: '🧹', title: 'Deleting messages', noun: 'Deleted', word: 'message', done: 'deleted', color: '#5865f2' },
      block: { icon: '🚫', title: 'Blocking users', noun: 'Blocked', word: 'user', done: 'blocked', color: '#da373c' },
      leaveAny: { icon: '🚪', title: 'Leaving', noun: 'Left', word: 'item', done: 'left', color: '#da373c' },
      action: { icon: '⚡', title: 'Processing', noun: 'Done', word: 'item', done: 'processed', color: '#5865f2' },
    };
    footbar.classList.add('visible');
    let cancelBtn = document.getElementById('__dt_cancel');
    if (!cancelBtn) {
      cancelBtn = document.createElement('button'); cancelBtn.id = '__dt_cancel'; cancelBtn.className = 'dt-btn'; cancelBtn.textContent = '✕ Cancel';
      Object.assign(cancelBtn.style, { padding: '4px 8px', fontSize: '11px', background: 'transparent', border: '1px solid #4e5058', color: '#b5bac1', flexShrink: '0' });
      cancelBtn.onmouseenter = () => { cancelBtn.style.background = '#da373c'; cancelBtn.style.color = '#fff'; cancelBtn.style.borderColor = '#da373c'; };
      cancelBtn.onmouseleave = () => { cancelBtn.style.background = 'transparent'; cancelBtn.style.color = '#b5bac1'; cancelBtn.style.borderColor = '#4e5058'; };
      delBtn.parentNode.insertBefore(cancelBtn, delBtn);
    }
    // Rebound on every run: the button is reused, its handler must stop the current operation and not the first one.
    cancelBtn.onclick = () => { _cancelled = true; cancelBtn.disabled = true; cancelBtn.textContent = '…'; statusEl.style.color = '#faa61a'; };
    footbarClean.style.display = 'none'; cleanLabel.style.display = 'none';
    cancelBtn.style.display = ''; cancelBtn.disabled = false; cancelBtn.textContent = '✕ Cancel';

    const applyBarColor = (mode) => { const c = configs[mode] || configs.remove; footbarFill.style.background = c.color === '#da373c' ? 'linear-gradient(90deg,#da373c,#ff6b6b)' : 'linear-gradient(90deg,#5865f2,#8891ff)'; };
    const setMode = mode => { _mode = mode; applyBarColor(mode); if (!_cancelled) statusEl.style.color = ''; };
    setMode(initialMode);

    return {
      setMode,
      update: (done, total, name, err = 0) => { const c = configs[_mode] || configs.remove; const errTxt = err > 0 ? `  ⚠️ ${err}` : ''; statusEl.textContent = `${c.icon} ${c.noun}: ${done}/${total}${errTxt}  ·  ⏳ ${name}`; footbarFill.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`; },
      setGlobal: (done, total, name, err = 0) => { _currentDone = done; _currentTotal = total; _currentErr = err; const c = configs[_mode] || configs.remove; const errTxt = err > 0 ? `  ⚠️ ${err}` : ''; statusEl.textContent = `${c.icon} ${c.noun}: ${done}/${total}${errTxt}${name ? `  ·  ⏳ ${name}` : ''}`; footbarFill.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`; },
      setRateLimit: (waitMs, attempt, max) => { statusEl.textContent = attempt ? `🐢 Rate limited — retry ${attempt}/${max} in ${(waitMs/1000).toFixed(1)}s` : `🐢 Rate limited — waiting ${(waitMs/1000).toFixed(1)}s`; statusEl.style.color = '#faa61a'; },
      clearRateLimit: () => { if (!_cancelled) statusEl.style.color = ''; },
      setCleanProgress: (done, total, name, err = 0) => {
        if (total === 0 && done === 0 && !name) { footbarClean.style.display = 'none'; footbarCleanFill.style.width = '0%'; cleanLabel.style.display = 'none'; cleanNameEl.textContent = ''; cleanCounterEl.textContent = '0/0'; const c = configs[_mode] || configs.remove; statusEl.textContent = `${c.icon} ${c.noun}: ${_currentDone}/${_currentTotal}`; return; }
        footbarClean.style.display = 'block'; cleanLabel.style.display = 'block'; const pct = total > 0 ? Math.round((done / total) * 100) : 0; footbarCleanFill.style.width = pct + '%'; cleanNameEl.textContent = name || 'unknown'; cleanCounterEl.textContent = `${done}/${total}`; const c = configs[_mode] || configs.remove; statusEl.textContent = `${c.icon} ${c.noun}: ${_currentDone}/${_currentTotal}${err > 0 ? ` ⚠️ ${err}` : ''}`;
      },
      finish: (done, total, err, cancelled = false) => {
        const c = configs[_mode] || configs.remove; const errTxt = err > 0 ? `  ⚠️ ${err}` : '';
        statusEl.textContent = cancelled ? `${cancelWord()} — ${done}/${total} ${c.word}s ${c.done}${errTxt}` : `✅ Done — ${done}/${total} ${c.word}s ${c.done}${errTxt}`;
        statusEl.style.color = cancelled ? '#faa61a' : '#23a55a'; footbarFill.style.background = cancelled ? 'linear-gradient(90deg,#faa61a,#ffcf72)' : 'linear-gradient(90deg,#23a55a,#57f287)'; footbarFill.style.width = '100%';
        setTimeout(() => { if (mine !== progressSeq) return; footbar.classList.remove('visible'); footbarClean.style.display = 'none'; footbarCleanFill.style.width = '0%'; cleanLabel.style.display = 'none'; cleanNameEl.textContent = ''; cleanCounterEl.textContent = '0/0'; setTimeout(() => { if (mine === progressSeq) footbarFill.style.width = '0%'; }, 300); cancelBtn.style.display = 'none'; }, 3000);
      },
      remove: () => { footbar.classList.remove('visible'); footbarClean.style.display = 'none'; footbarCleanFill.style.width = '0%'; cleanLabel.style.display = 'none'; cleanNameEl.textContent = ''; cleanCounterEl.textContent = '0/0'; cancelBtn.style.display = 'none'; },
      isCancelled: () => _cancelled || isDead(),
    };
  }

  // ── Styles ──────────────────────────────────────────────
  const style = document.createElement('style');
  style.id = '__dt_style';
  style.textContent = `
    #__dt_box { position:fixed; top:6vh; left:max(2vw, calc(50% - 430px)); width:860px; max-width:96vw; height:88vh; background:#313338; color:#dbdee1; border-radius:12px; z-index:1000; display:flex; flex-direction:column; font-family:"gg sans","Noto Sans",sans-serif; box-shadow:0 12px 48px rgba(0,0,0,.85),0 0 0 1px rgba(255,255,255,.06); }
    #__dt_box * { box-sizing:border-box; }
    #__dt_box :focus-visible, #__dt_confirm :focus-visible { outline:2px solid #00a8fc; outline-offset:1px; }
    .dt-av-wrap { position:relative; flex-shrink:0; display:inline-block; }
    .dt-av-svg { display:block; overflow:visible; }
    .dt-av-svg foreignObject { display:block; }
    .dt-av-svg img { border-radius:0; cursor:pointer; background:#1e1f22; }
    .dt-av-svg img.dt-av-click:hover { opacity:.85; }
    .dt-status-rect { transition:fill .2s; pointer-events:none; }
    .dt-head { display:flex; align-items:center; padding:10px 14px; cursor:grab; user-select:none; border-bottom:1px solid #1e1f22; flex-shrink:0; gap:6px; }
    .dt-logo { width:22px; height:22px; flex-shrink:0; color:#5865f2; }
    .dt-title { font-size:14px; font-weight:700; color:#fff; white-space:nowrap; margin:0 8px; }
    .dt-x { background:transparent; border:none; color:#b5bac1; font-size:16px; cursor:pointer; padding:2px 6px; border-radius:4px; } .dt-x:hover { background:#da373c; color:#fff; }
    .dt-min { background:transparent; border:none; color:#b5bac1; cursor:pointer; padding:4px 6px; border-radius:4px; display:flex; align-items:center; } .dt-min:hover { background:#4e5058; color:#fff; }
    .dt-refresh { background:transparent; border:none; color:#b5bac1; cursor:pointer; padding:4px 6px; border-radius:4px; display:flex; align-items:center; } .dt-refresh:hover { background:#4e5058; color:#fff; }
    #__dt_box.min { height:auto; width:auto; min-width:0; } #__dt_box.min .dt-body, #__dt_box.min .dt-foot, #__dt_box.min .dt-tabs { display:none; } #__dt_box.min .dt-head { border-bottom:none; padding:8px 12px; gap:6px; } #__dt_box.min .dt-title { margin:0 6px 0 2px; }
    .dt-tabs { display:flex; gap:2px; flex:1; overflow-x:auto; scrollbar-width:none; } .dt-tabs::-webkit-scrollbar { display:none; }
    .dt-tab { background:transparent; border:none; color:#949ba4; padding:6px 10px; border-radius:6px; font-size:12px; font-weight:600; cursor:pointer; display:flex; align-items:center; gap:5px; transition:all .12s; font-family:inherit; white-space:nowrap; flex-shrink:0; } .dt-tab:hover { background:#3a3c43; color:#fff; } .dt-tab.active { background:#5865f2; color:#fff; }
    .dt-tabcount { background:rgba(255,255,255,.12); padding:0 6px; border-radius:99px; font-size:10px; font-weight:700; min-width:18px; text-align:center; line-height:16px; height:16px; } .dt-tab.active .dt-tabcount { background:rgba(0,0,0,.22); }
    .dt-body { flex:1; display:flex; overflow:hidden; position:relative; } .dt-panel { flex:1; display:flex; flex-direction:column; overflow:hidden; } .dt-panel:not(.active) { display:none; }
    .dt-bar { padding:10px 16px 8px; display:flex; flex-wrap:wrap; gap:8px; align-items:center; flex-shrink:0; }
    .dt-bar input, .dt-bar select { background:#1e1f22; color:#dbdee1; border:1px solid #2b2d31; border-radius:4px; padding:6px 8px; font-size:12px; outline:none; font-family:inherit; } .dt-bar input:focus, .dt-bar select:focus { border-color:#5865f2; }
    .dt-btn { background:#4e5058; color:#fff; border:none; border-radius:4px; padding:6px 10px; font-size:12px; font-weight:600; cursor:pointer; transition:background .15s; font-family:inherit; } .dt-btn:hover { background:#6d6f78; } .dt-btn.red { background:#da373c; } .dt-btn.red:hover { background:#a12d31; } .dt-btn.blue { background:#5865f2; } .dt-btn.blue:hover { background:#4752c4; } .dt-btn:disabled { opacity:.45; cursor:not-allowed; }
    .dt-chips { display:flex; flex-wrap:wrap; gap:6px; padding:0 16px 10px; flex-shrink:0; align-items:center; }
    .dt-chip { background:#1e1f22; color:#b5bac1; border:1px solid #2b2d31; border-radius:99px; padding:4px 10px; font-size:11px; font-weight:600; cursor:pointer; transition:all .12s; font-family:inherit; } .dt-chip:hover { border-color:#5865f2; } .dt-chip.active { background:rgba(88,101,242,.15); border-color:#5865f2; color:#fff; }
    .dt-selall-label { cursor:pointer; font-size:11px; color:#b5bac1; background:#1e1f22; border:1px solid #2b2d31; border-radius:8px; padding:5px 8px; display:flex; align-items:center; gap:6px; font-weight:600; user-select:none; transition:border-color .15s; order:-1; margin-right:4px; } .dt-selall-label:hover { border-color:#5865f2; color:#fff; } .dt-selall-label input:checked + span { color: #fff; }
    .dt-adv { display:none; padding:10px 16px; gap:8px; flex-wrap:wrap; align-items:center; border-top:1px dashed #2b2d31; margin-top:2px; } .dt-adv.open { display:flex; } .dt-adv label { font-size:11px; color:#b5bac1; display:flex; align-items:center; gap:4px; }
    .dt-list { flex:1; overflow-y:auto; padding:6px 10px; background:#2b2d31; border-top:1px solid #1e1f22; }
    .dt-row { display:flex; align-items:center; gap:10px; padding:8px; border-radius:6px; cursor:pointer; border-bottom:1px solid #313338; transition:background .12s; } .dt-row:hover { background:#35373c; } .dt-row.sel { background:rgba(218,55,60,.15); }
    .dt-cb { accent-color:#da373c; width:16px; height:16px; flex-shrink:0; cursor:pointer; }
    .dt-av { width:40px; height:40px; border-radius:50%; flex-shrink:0; background:#1e1f22; object-fit:cover; cursor:pointer; }
    .dt-av-ph { display:flex; align-items:center; justify-content:center; font-size:20px; background:#5865f2; } .dt-av-ph.solo { background:#faa61a; }
    .dt-info { flex:1; min-width:0; }
    .dt-name { font-size:14px; font-weight:600; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; width:fit-content; max-width:100%; cursor:pointer; } .dt-name:hover { text-decoration:underline; } .dt-name span { font-weight:400; color:#b5bac1; font-size:12px; margin-left:6px; }
    .dt-sub { font-size:11px; color:#b5bac1; margin-top:2px; }
    .dt-badges { display:flex; gap:4px; flex-shrink:0; } .dt-badge { font-size:11px; padding:1px 5px; border-radius:4px; line-height:1.4; }
    .dt-actions { display:flex; gap:4px; flex-shrink:0; }
    .dt-dm, .dt-open, .dt-s-mute, .dt-s-settings { background:transparent; border:1px solid #4e5058; color:#b5bac1; font-size:13px; padding:4px 8px; border-radius:4px; cursor:pointer; font-weight:600; transition:all .12s; font-family:inherit; display:inline-flex; align-items:center; justify-content:center; min-width:32px; }
    .dt-dm:hover, .dt-open:hover, .dt-s-mute:hover, .dt-s-settings:hover { border-color:#5865f2; color:#5865f2; }
    .dt-s-mute.on { border-color:#da373c; color:#da373c; background:rgba(218,55,60,.08); }
    .dt-rm { background:transparent; border:1px solid #4e5058; color:#b5bac1; font-size:12px; padding:4px 8px; border-radius:4px; cursor:pointer; font-weight:600; transition:all .12s; min-width:74px; font-family:inherit; } .dt-rm:hover { border-color:#da373c; color:#da373c; background:rgba(218,55,60,.08); } .dt-rm.armed { border-color:#da373c; color:#fff; background:#da373c; } .dt-rm.loading { opacity:.6; cursor:wait; } .dt-rm.err { border-color:#da373c; color:#da373c; }
    .dt-cl { background:transparent; border:1px solid #4e5058; color:#b5bac1; font-size:12px; padding:4px 8px; border-radius:4px; cursor:pointer; font-weight:600; transition:all .12s; min-width:84px; font-family:inherit; } .dt-cl:hover { border-color:#5865f2; color:#5865f2; background:rgba(88,101,242,.08); } .dt-cl.armed { border-color:#5865f2; color:#fff; background:#5865f2; } .dt-cl.loading { opacity:.6; cursor:wait; }
    .dt-foot { padding:10px 16px; border-top:1px solid #1e1f22; display:flex; align-items:center; gap:10px; flex-shrink:0; flex-wrap:wrap; }
    .dt-status { flex:1; font-size:12px; color:#b5bac1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:120px; }
    .dt-silent { cursor:pointer; font-size:12px; color:#dbdee1; background:#1e1f22; border:1px solid #2b2d31; border-radius:4px; padding:5px 8px; display:flex; align-items:center; gap:6px; } .dt-silent:hover { border-color:#5865f2; }
    .dt-footbar { width:100%; height:6px; background:#1e1f22; border-radius:99px; overflow:hidden; margin-top:6px; display:none; } .dt-footbar.visible { display:block; }
    .dt-footbar > div { height:100%; width:0%; background:linear-gradient(90deg,#da373c,#ff6b6b); border-radius:99px; transition:width .4s ease; }
    .dt-footbar-clean > div { background:linear-gradient(90deg,#5865f2,#8891ff); }
    .dt-clean-label { width:100%; font-size:11px; color:#8891ff; font-weight:600; margin-top:6px; margin-bottom:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .dt-clean-label #dt-clean-name { color:#fff; }
    .dt-empty { text-align:center; color:#b5bac1; padding:30px; font-size:13px; }
    .dt-hist-meta { display:flex; gap:6px; flex-wrap:wrap; margin-top:4px; } .dt-hist-tag { font-size:10px; padding:2px 6px; border-radius:4px; font-weight:600; background:rgba(88,101,242,.12); color:#8891ff; border:1px solid rgba(88,101,242,.3); }
    .dt-hist-tag.green { background:rgba(35,165,90,.12); color:#57f287; border-color:rgba(35,165,90,.3); } .dt-hist-tag.orange { background:rgba(250,166,26,.12); color:#faa61a; border-color:rgba(250,166,26,.3); } .dt-hist-tag.grey { background:rgba(181,186,193,.1); color:#b5bac1; border-color:rgba(181,186,193,.25); }
    .dt-hist-tag.friend { background:rgba(218,55,60,.12); color:#ff8189; border-color:rgba(218,55,60,.3); } .dt-hist-tag.group { background:rgba(88,101,242,.12); color:#8891ff; border-color:rgba(88,101,242,.3); } .dt-hist-tag.notfriend { background:rgba(35,165,90,.12); color:#57f287; border-color:rgba(35,165,90,.3); } .dt-hist-tag.server { background:rgba(88,101,242,.12); color:#8891ff; border-color:rgba(88,101,242,.3); }
    .dt-hist-date { font-size:10px; color:#6d6f78; margin-top:3px; } #__dt_box .dt-hrow { cursor:default; }
    .dt-kind { font-size:10px; font-weight:700; padding:1px 6px; border-radius:4px; border:1px solid; white-space:nowrap; line-height:1.5; }
    .dt-ab { background:transparent; border:1px solid #4e5058; color:#b5bac1; font-size:12px; padding:4px 7px; border-radius:4px; cursor:pointer; font-weight:600; transition:all .12s; font-family:inherit; min-width:30px; display:inline-flex; align-items:center; justify-content:center; white-space:nowrap; }
    .dt-ab:hover { border-color:#5865f2; color:#fff; } .dt-ab.ok:hover { border-color:#23a55a; color:#23a55a; background:rgba(35,165,90,.08); } .dt-ab.danger:hover { border-color:#da373c; color:#da373c; background:rgba(218,55,60,.08); }
    .dt-ab.armed, .dt-ab.armed:hover { background:#da373c; border-color:#da373c; color:#fff; } .dt-ab.loading { opacity:.6; cursor:wait; }
    .dt-cc { font-weight:700; opacity:.6; margin-left:3px; } .dt-chip.active .dt-cc { opacity:.9; }
    @media (max-width:700px) { #__dt_box .dt-title, #__dt_box .dt-logo { display:none; } #__dt_box .dt-row { flex-wrap:wrap; } #__dt_box .dt-info { flex-basis:55%; } #__dt_box .dt-actions { margin-left:auto; flex-wrap:wrap; justify-content:flex-end; } }
    .dt-list::-webkit-scrollbar { width: 6px; } .dt-list::-webkit-scrollbar-track { background: transparent; } .dt-list::-webkit-scrollbar-thumb { background: #5865f2; border-radius: 99px; cursor: pointer; } .dt-list::-webkit-scrollbar-thumb:hover { background: #4752c4; }
  `;
  assertAlive(); document.head.append(style);

  function showLoadingModal(text = 'Loading Discord Tools…') {
    document.getElementById('__dt_loading')?.remove(); stopLoadingTicker(); _loadCurrent = 0; _loadTarget = 0; _loadBaseText = text;
    const ov = document.createElement('div'); ov.id = '__dt_loading'; Object.assign(ov.style, { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: '100002', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: '"gg sans","Noto Sans",sans-serif', backdropFilter: 'blur(4px)' });
    const card = document.createElement('div'); Object.assign(card.style, { background: '#313338', borderRadius: '14px', padding: '28px 36px', width: '360px', maxWidth: '92vw', color: '#dbdee1', textAlign: 'center', boxShadow: '0 16px 60px rgba(0,0,0,0.9), 0 0 0 1px rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px' });
    const logo = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); logo.setAttribute('viewBox', '0 0 127.14 96.36'); logo.setAttribute('width', '42'); logo.setAttribute('height', '42'); logo.setAttribute('fill', '#5865f2');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,105.73,0,0,0,32.71,96.36,77.7,77.7,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z'); logo.append(path);
    const title = document.createElement('div'); title.textContent = 'Discord Tools'; Object.assign(title.style, { fontSize: '17px', fontWeight: '700', color: '#fff' });
    const status = document.createElement('div'); status.id = '__dt_loading_status'; status.textContent = text; Object.assign(status.style, { fontSize: '13px', color: '#b5bac1', minHeight: '18px' });
    const barTrack = document.createElement('div'); Object.assign(barTrack.style, { width: '100%', height: '6px', background: '#1e1f22', borderRadius: '99px', overflow: 'hidden' });
    const barFill = document.createElement('div'); barFill.id = '__dt_loading_fill'; Object.assign(barFill.style, { height: '100%', width: '0%', borderRadius: '99px', background: 'linear-gradient(90deg,#5865f2,#8891ff)' });
    barTrack.append(barFill); card.append(logo, title, status, barTrack); ov.append(card); document.body.append(ov);
  }
  function _renderLoadingText() { const s = document.getElementById('__dt_loading_status'); if (!s) return; const dots = '.'.repeat((Math.floor(Date.now() / 350) % 4)); s.textContent = _loadBaseText + dots; }
  function setLoadingStep(text, pct) {
    if (disposed) return;
    _loadBaseText = text; if (typeof pct === 'number') _loadTarget = Math.max(_loadTarget, Math.max(0, Math.min(100, pct)));
    const s = document.getElementById('__dt_loading_status'); if (s) s.textContent = text;
    if (!_loadTicker) _loadTicker = setInterval(() => { const f = document.getElementById('__dt_loading_fill'); if (!f) { clearInterval(_loadTicker); _loadTicker = null; return; } const diff = _loadTarget - _loadCurrent; if (Math.abs(diff) < 0.1) _loadCurrent = _loadTarget; else _loadCurrent += diff * 0.08; f.style.width = _loadCurrent.toFixed(2) + '%'; }, 30);
    if (!_loadDotsTimer) _loadDotsTimer = setInterval(_renderLoadingText, 300);
  }
  function stopLoadingTicker() { if (_loadTicker) { clearInterval(_loadTicker); _loadTicker = null; } if (_loadDotsTimer) { clearInterval(_loadDotsTimer); _loadDotsTimer = null; } }
  function hideLoadingModal() { if (disposed) return; const ov = document.getElementById('__dt_loading'); if (!ov) return; stopLoadingTicker(); const f = document.getElementById('__dt_loading_fill'); if (f) f.style.width = '100%'; ov.style.transition = 'opacity .25s ease'; ov.style.opacity = '0'; setTimeout(() => ov.remove(), 260); }

  // ── Build window ────────────────────────────────────────
  const box = document.createElement('div'); box.id = '__dt_box';
  box.innerHTML = `
    <div class="dt-head">
      <button class="dt-min" title="Collapse"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9l7 7 7-7"/></svg></button>
      <button class="dt-refresh" title="Reload Discord Tools"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v5h-5"/></svg></button>
      <svg class="dt-logo" viewBox="0 0 127.14 96.36" fill="currentColor" aria-hidden="true"><path d="M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,105.73,0,0,0,32.71,96.36,77.7,77.7,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z"/></svg>
      <div class="dt-title">Discord Tools</div>
      <div class="dt-tabs">
        <button class="dt-tab" data-tab="all">🗂 All <span class="dt-tabcount" id="dt-acount">…</span></button>
        <button class="dt-tab active" data-tab="friends">👥 Friends <span class="dt-tabcount" id="dt-fcount">${friends.length}</span></button>
        <button class="dt-tab" data-tab="groups">👥 Groups <span class="dt-tabcount" id="dt-gcount">${groups.length}</span></button>
        <button class="dt-tab" data-tab="notfriends">💬 Not Friends <span class="dt-tabcount" id="dt-ncount">${notFriends.length}</span></button>
        <button class="dt-tab" data-tab="servers">🌐 Servers <span class="dt-tabcount" id="dt-scount">${servers.length}</span></button>
        <button class="dt-tab" data-tab="history">📜 History <span class="dt-tabcount" id="dt-hcount">${history.length}</span></button>
      </div>
      <button class="dt-x" title="Close">✕</button>
    </div>
    <div class="dt-body">
      <div class="dt-panel" data-panel="all">
        <div class="dt-bar">
          <input id="dt-a-q" placeholder="🔍 Search name / username / ID / group member" style="flex:1;min-width:150px">
          <select id="dt-a-sort" title="Sort by"><option value="activity">Last activity</option><option value="name">Name</option><option value="created">Created</option><option value="type">Type</option></select>
          <button class="dt-btn" id="dt-a-dir" style="min-width:32px;font-size:14px;padding:4px 8px">↓</button>
          <button class="dt-btn" id="dt-a-export" title="Download a JSON backup of your friends, blocked users, requests, DMs, groups and servers">💾 Export</button>
        </div>
        <div class="dt-chips" id="dt-a-chips">
          <button class="dt-chip" data-chip="all">All<span class="dt-cc" data-cc="all"></span></button><button class="dt-chip" data-chip="friend">👤 Friends<span class="dt-cc" data-cc="friend"></span></button><button class="dt-chip" data-chip="dm">💬 DMs<span class="dt-cc" data-cc="dm"></span></button><button class="dt-chip" data-chip="group">👥 Groups<span class="dt-cc" data-cc="group"></span></button><button class="dt-chip" data-chip="server">🌐 Servers<span class="dt-cc" data-cc="server"></span></button><button class="dt-chip" data-chip="pending">⏳ Requests<span class="dt-cc" data-cc="pending"></span></button><button class="dt-chip" data-chip="blocked">🚫 Blocked<span class="dt-cc" data-cc="blocked"></span></button>
          <label class="dt-selall-label"><input type="checkbox" id="dt-a-selall" class="dt-cb" style="width:14px;height:14px"> <span>Select all</span></label>
        </div>
        <div class="dt-list" id="dt-a-list"></div>
      </div>
      <div class="dt-panel active" data-panel="friends">
        <div class="dt-bar">
          <input id="dt-f-q" placeholder="🔍 Search username / ID" style="flex:1;min-width:150px">
          <select id="dt-f-sort" title="Sort by"><option value="added">Date added</option><option value="name">Name</option><option value="created">Account created</option><option value="lastdm">Last DM</option></select>
          <button class="dt-btn" id="dt-f-dir" style="min-width:32px;font-size:14px;padding:4px 8px">↓</button>
          <button class="dt-btn" id="dt-f-adv-toggle" style="font-size:14px;padding:4px 10px">⚙️</button>
        </div>
        <div class="dt-chips" id="dt-f-chips">
          <button class="dt-chip active" data-chip="all">All</button><button class="dt-chip" data-chip="newacct">🆕 New accounts</button><button class="dt-chip" data-chip="noavatar">👻 No avatar</button><button class="dt-chip" data-chip="fresh">🌱 Fresh friends</button><button class="dt-chip" data-chip="long">⏳ Long-time</button>
          <button class="dt-chip" data-chip="status" id="dt-f-status-toggle"><span class="dt-n-msg-arrow" id="dt-f-status-arrow" style="display:none"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 4 3 8 7 12"/><line x1="3" y1="8" x2="21" y2="8"/><polyline points="17 12 21 16 17 20"/><line x1="21" y1="16" x2="3" y2="16"/></svg></span><span id="dt-f-status-label">🟢 Online</span></button>
          <label class="dt-selall-label"><input type="checkbox" id="dt-f-selall" class="dt-cb" style="width:14px;height:14px"> <span>Select all</span></label>
        </div>
        <div class="dt-adv" id="dt-f-adv"><label>Added after <input type="date" id="dt-f-from"></label><label>before <input type="date" id="dt-f-to"></label><select id="dt-f-av"><option value="all">All avatars</option><option value="def">Default avatar</option><option value="custom">Custom avatar</option></select></div>
        <div class="dt-list" id="dt-f-list"></div>
      </div>
      <div class="dt-panel" data-panel="groups">
        <div class="dt-bar">
          <input id="dt-g-q" placeholder="🔍 Search name / member / ID" style="flex:1;min-width:150px">
          <select id="dt-g-sort" title="Sort by"><option value="created">Date created</option><option value="activity">Last activity</option><option value="name">Name</option><option value="members">Members</option></select>
          <button class="dt-btn" id="dt-g-dir" style="min-width:32px;font-size:14px;padding:4px 8px">↓</button>
          <button class="dt-btn" id="dt-g-adv-toggle" style="font-size:14px;padding:4px 10px">⚙️</button>
        </div>
        <div class="dt-chips" id="dt-g-chips">
          <button class="dt-chip active" data-chip="all">All</button><button class="dt-chip" data-chip="solo">👤 Solo</button><button class="dt-chip" data-chip="named">✏️ Named</button><button class="dt-chip" data-chip="inactive">💤 Inactive</button><button class="dt-chip" data-chip="new">🆕 Recent</button><button class="dt-chip" data-chip="old">⏳ Old</button>
          <label class="dt-selall-label"><input type="checkbox" id="dt-g-selall" class="dt-cb" style="width:14px;height:14px"> <span>Select all</span></label>
        </div>
        <div class="dt-adv" id="dt-g-adv"><label>Created after <input type="date" id="dt-g-from"></label><label>before <input type="date" id="dt-g-to"></label><select id="dt-g-ic"><option value="all">All icons</option><option value="def">Default icon</option><option value="custom">Custom icon</option></select></div>
        <div class="dt-list" id="dt-g-list"></div>
      </div>
      <div class="dt-panel" data-panel="notfriends">
        <div class="dt-bar">
          <input id="dt-n-q" placeholder="🔍 Search username / ID" style="flex:1;min-width:150px">
          <select id="dt-n-sort" title="Sort by"><option value="lastdm">Last DM</option><option value="name">Name</option><option value="created">Account created</option><option value="count">Message count</option></select>
          <button class="dt-btn" id="dt-n-dir" style="min-width:32px;font-size:14px;padding:4px 8px">↓</button>
          <button class="dt-btn" id="dt-n-rescan" title="Re-scan messages">🔄 Rescan</button>
        </div>
        <div class="dt-chips" id="dt-n-chips">
          <button class="dt-chip active" data-chip="all">All</button><button class="dt-chip" data-chip="withmsg" id="dt-n-msg-toggle"><span class="dt-n-msg-arrow" id="dt-n-msg-arrow" style="display:none"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 4 3 8 7 12"/><line x1="3" y1="8" x2="21" y2="8"/><polyline points="17 12 21 16 17 20"/><line x1="21" y1="16" x2="3" y2="16"/></svg></span><span id="dt-n-msg-label">💬 With my messages</span></button>
          <button class="dt-chip" data-chip="empty">📭 Empty</button><button class="dt-chip" data-chip="newacct">🆕 New accounts</button><button class="dt-chip" data-chip="noavatar">👻 No avatar</button>
          <button class="dt-chip" data-chip="status" id="dt-n-status-toggle"><span class="dt-n-msg-arrow" id="dt-n-status-arrow" style="display:none"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 4 3 8 7 12"/><line x1="3" y1="8" x2="21" y2="8"/><polyline points="17 12 21 16 17 20"/><line x1="21" y1="16" x2="3" y2="16"/></svg></span><span id="dt-n-status-label">🟢 Online</span></button>
          <label class="dt-selall-label"><input type="checkbox" id="dt-n-selall" class="dt-cb" style="width:14px;height:14px"> <span>Select all</span></label>
        </div>
        <div class="dt-list" id="dt-n-list"></div>
      </div>
      <div class="dt-panel" data-panel="servers">
        <div class="dt-bar">
          <input id="dt-s-q" placeholder="🔍 Search server name / ID" style="flex:1;min-width:150px">
          <select id="dt-s-sort" title="Sort by"><option value="default">Discord order</option><option value="name">Name</option><option value="created">Date created</option></select>
          <button class="dt-btn" id="dt-s-dir" style="min-width:32px;font-size:14px;padding:4px 8px">↓</button>
          <button class="dt-btn" id="dt-s-rescan" title="Re-scan muted/notifs for all servers">🔄 Rescan</button>
        </div>
        <div class="dt-chips" id="dt-s-chips">
          <button class="dt-chip active" data-chip="all">All</button><button class="dt-chip" data-chip="owned">👑 Owned</button><button class="dt-chip" data-chip="muted">🔕 Muted</button><button class="dt-chip" data-chip="unmuted">🔔 Unmuted</button><button class="dt-chip" data-chip="recent">🆕 Recent</button><button class="dt-chip" data-chip="old">⏳ Old</button>
          <label class="dt-selall-label"><input type="checkbox" id="dt-s-selall" class="dt-cb" style="width:14px;height:14px"> <span>Select all</span></label>
        </div>
        <div class="dt-list" id="dt-s-list"></div>
      </div>
      <div class="dt-panel" data-panel="history">
        <div class="dt-bar">
          <input id="dt-hq" placeholder="🔍 Search in history" style="flex:1;min-width:150px">
          <select id="dt-hfilter" title="Filter by type"><option value="all">All types</option><option value="friend">👤 Friends</option><option value="group">👥 Groups</option><option value="notfriend">💬 Not-friends</option><option value="server">🌐 Servers</option><option value="block">🚫 Blocked</option><option value="unblock">🔓 Unblocked</option><option value="request">⏳ Requests</option><option value="clean">🧹 Cleaned</option></select>
          <span id="dt-hstats" style="font-size:11px;color:#949ba4"></span>
          <button class="dt-btn red" id="dt-hclear" title="Clear all history">🗑 Clear</button>
        </div>
        <div class="dt-list" id="dt-hlist"></div>
      </div>
    </div>
    <div class="dt-foot" id="dt-foot">
      <div class="dt-status" id="dt-status"></div>
      <label class="dt-silent" id="dt-silent-wrap" title="No notification will be sent to the other members" style="display:none"><input type="checkbox" id="dt-silent" class="dt-cb" style="width:14px;height:14px;accent-color:#5865f2"> 🔇 Silent</label>
      <button class="dt-btn blue" id="dt-s-bulk-settings" style="display:none">⚙️️ Bulk Settings</button>
      <button class="dt-btn blue" id="dt-s-mute-all" style="display:none">🔕 Mute</button>
      <button class="dt-btn" id="dt-s-unmute-all" style="display:none">🔔 Unmute</button>
      <button class="dt-btn red" id="dt-block-sel" style="display:none" disabled>🚫 Block (0)</button>
      <button class="dt-btn red" id="dt-del" disabled>🗑 Remove selected</button>
      <div class="dt-footbar" id="dt-footbar"><div></div></div>
      <div class="dt-clean-label" id="dt-clean-label" style="display:none">🧹 <span id="dt-clean-name"></span> — <span id="dt-clean-counter">0/0</span> messages</div>
      <div class="dt-footbar dt-footbar-clean" id="dt-footbar-clean" style="display:none"><div id="dt-footbar-clean-fill"></div></div>
    </div>`;
  document.body.append(box);

  const $ = id => box.querySelector('#' + id);
  const VALID_TABS = ['all', 'friends', 'groups', 'notfriends', 'servers', 'history'];
  let busy = false, activeTab = VALID_TABS.includes(prefs.activeTab) ? prefs.activeTab : 'all';
  let activeChipAll = prefs.chipAll || 'all', sortDirAll = prefs.dirAll === 'asc' ? 'asc' : 'desc';
  let visibleFriends = [], visibleGroups = [], visibleNotFriends = [], visibleServers = [];
  let sortDirFriend = prefs.dirFriend === 'asc' ? 'asc' : 'desc', sortDirGroup = prefs.dirGroup === 'asc' ? 'asc' : 'desc', sortDirNotFriends = prefs.dirNotFriends === 'asc' ? 'asc' : 'desc', sortDirServer = prefs.dirServer === 'asc' ? 'asc' : 'desc';
  let activeChipFriend = prefs.chipFriend || 'all', statusFilterFriend = prefs.statusFilterFriend || 'online', activeChipGroup = prefs.chipGroup || 'all', activeChipNotFriends = prefs.chipNotFriends || 'all', statusFilterNotFriends = prefs.statusFilterNotFriends || 'online', notFriendsMsgMode = prefs.notFriendsMsgMode || 'with', activeChipServer = prefs.chipServer || 'all';

  const blockSelBtn = $('dt-block-sel'), aListEl = $('dt-a-list');
  $('dt-a-sort').value = prefs.sortAll || 'activity';
  const statusEl = $('dt-status'), delBtn = $('dt-del'), silentCb = $('dt-silent'), silentWrap = $('dt-silent-wrap'), footEl = $('dt-foot');
  const footbar = $('dt-footbar'), footbarFill = footbar.firstElementChild;
  const footbarClean = $('dt-footbar-clean'), footbarCleanFill = footbarClean.firstElementChild;
  const cleanLabel = $('dt-clean-label'), cleanNameEl = $('dt-clean-name'), cleanCounterEl = $('dt-clean-counter');
  const fListEl = $('dt-f-list'), gListEl = $('dt-g-list'), hListEl = $('dt-hlist'), nListEl = $('dt-n-list'), sListEl = $('dt-s-list');

  $('dt-f-sort').value = prefs.sortFriend || 'added'; $('dt-f-av').value = prefs.avFriend || 'all';
  if (prefs.fromFriend) $('dt-f-from').value = prefs.fromFriend; if (prefs.toFriend) $('dt-f-to').value = prefs.toFriend;
  function updateFriendDirLabel() { const key = $('dt-f-sort').value; const btn = $('dt-f-dir'); btn.textContent = sortDirFriend === 'asc' ? '↑' : '↓'; btn.title = key !== 'name' ? (sortDirFriend === 'asc' ? "Plus ancien d'abord" : 'Plus récent d’abord') : (sortDirFriend === 'asc' ? 'A → Z' : 'Z → A'); }
  function updateGroupDirLabel() { const key = $('dt-g-sort').value; const btn = $('dt-g-dir'); btn.textContent = sortDirGroup === 'asc' ? '↑' : '↓'; btn.title = ['created', 'activity'].includes(key) ? (sortDirGroup === 'asc' ? "Plus ancien d'abord" : 'Plus récent d’abord') : (sortDirGroup === 'asc' ? 'A → Z' : 'Z → A'); }
  function updateNotFriendsDirLabel() { const key = $('dt-n-sort').value; const btn = $('dt-n-dir'); btn.textContent = sortDirNotFriends === 'asc' ? '↑' : '↓'; btn.title = ['lastdm', 'created'].includes(key) ? (sortDirNotFriends === 'asc' ? "Plus ancien d'abord" : 'Plus récent d’abord') : (sortDirNotFriends === 'asc' ? 'A → Z' : 'Z → A'); }
  function updateServerDirLabel() { const key = $('dt-s-sort').value; const btn = $('dt-s-dir'); btn.textContent = sortDirServer === 'asc' ? '↑' : '↓'; btn.title = key === 'default' ? (sortDirServer === 'asc' ? 'Ordre Discord inversé' : 'Ordre Discord') : (sortDirServer === 'asc' ? "Plus ancien d'abord" : 'Plus récent d’abord'); }
  updateFriendDirLabel(); updateGroupDirLabel(); updateNotFriendsDirLabel(); updateServerDirLabel();

  $('dt-g-sort').value = prefs.sortGroup || 'created'; $('dt-g-ic').value = prefs.icGroup || 'all';
  if (prefs.fromGroup) $('dt-g-from').value = prefs.fromGroup; if (prefs.toGroup) $('dt-g-to').value = prefs.toGroup;
  $('dt-n-sort').value = prefs.sortNotFriends || 'lastdm'; $('dt-s-sort').value = prefs.sortServer || 'default';
  silentCb.checked = loadSilentPref(); silentCb.onchange = () => saveSilentPref(silentCb.checked);

  const initChipState = () => {
    const fLabel = document.getElementById('dt-f-status-label'); if (fLabel && STATUS_FILTER_LABEL[statusFilterFriend]) fLabel.textContent = `${STATUS_FILTER_LABEL[statusFilterFriend].icon} ${STATUS_FILTER_LABEL[statusFilterFriend].label}`;
    box.querySelectorAll('#dt-f-chips .dt-chip').forEach(c => c.classList.toggle('active', c.dataset.chip === activeChipFriend));
    const fArrow = document.querySelector('#dt-f-status-toggle .dt-n-msg-arrow'); if (fArrow) fArrow.style.display = (activeChipFriend === 'status') ? '' : 'none';
    box.querySelectorAll('#dt-g-chips .dt-chip').forEach(c => c.classList.toggle('active', c.dataset.chip === activeChipGroup));
    box.querySelectorAll('#dt-n-chips .dt-chip').forEach(c => c.classList.toggle('active', c.dataset.chip === activeChipNotFriends));
    box.querySelectorAll('#dt-s-chips .dt-chip').forEach(c => c.classList.toggle('active', c.dataset.chip === activeChipServer));
    const nLabel = document.getElementById('dt-n-msg-label'); if (nLabel) nLabel.textContent = notFriendsMsgMode === 'with' ? '💬 With my messages' : '🚫 Without my messages';
    const nArrow = document.getElementById('dt-n-msg-arrow'); if (nArrow) nArrow.style.display = (activeChipNotFriends === 'withmsg') ? '' : 'none';
    const nStatusLabel = document.getElementById('dt-n-status-label'); if (nStatusLabel && STATUS_FILTER_LABEL[statusFilterNotFriends]) nStatusLabel.textContent = `${STATUS_FILTER_LABEL[statusFilterNotFriends].icon} ${STATUS_FILTER_LABEL[statusFilterNotFriends].label}`;
    const nStatusArrow = document.getElementById('dt-n-status-arrow'); if (nStatusArrow) nStatusArrow.style.display = (activeChipNotFriends === 'status') ? '' : 'none';
  };
  initChipState();

  const saveCurrentPrefs = () => savePrefs({ sortFriend: $('dt-f-sort').value, dirFriend: sortDirFriend, avFriend: $('dt-f-av').value, fromFriend: $('dt-f-from').value, toFriend: $('dt-f-to').value, chipFriend: activeChipFriend, statusFilterFriend, sortGroup: $('dt-g-sort').value, dirGroup: sortDirGroup, icGroup: $('dt-g-ic').value, fromGroup: $('dt-g-from').value, toGroup: $('dt-g-to').value, chipGroup: activeChipGroup, sortNotFriends: $('dt-n-sort').value, dirNotFriends: sortDirNotFriends, chipNotFriends: activeChipNotFriends, statusFilterNotFriends, notFriendsMsgMode, sortServer: $('dt-s-sort').value, dirServer: sortDirServer, chipServer: activeChipServer, sortAll: $('dt-a-sort').value, dirAll: sortDirAll, chipAll: activeChipAll, activeTab });

  const head = box.querySelector('.dt-head'); let drag = null;
  head.addEventListener('mousedown', e => { if (e.target.closest('button')) return; const r = box.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top }; head.style.cursor = 'grabbing'; e.preventDefault(); });
  const onMove = e => { if (!drag) return; box.style.left = Math.min(Math.max(0, e.clientX - drag.dx), innerWidth - 60) + 'px'; box.style.top = Math.min(Math.max(0, e.clientY - drag.dy), innerHeight - 40) + 'px'; };
  const onUp = () => { drag = null; head.style.cursor = 'grab'; };
  // Keeps the header reachable when the window gets smaller
  const onResize = () => { const r = box.getBoundingClientRect(); if (r.right > innerWidth) box.style.left = Math.max(0, innerWidth - r.width) + 'px'; if (r.top > innerHeight - 40) box.style.top = Math.max(0, innerHeight - r.height) + 'px'; };
  document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp); window.addEventListener('resize', onResize);
  const presenceTimer = setInterval(() => { if (box.isConnected && !document.hidden) refreshStatusDots(); }, 15000);
  cleanups.push(() => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); window.removeEventListener('resize', onResize); clearInterval(presenceTimer); clearTimeout(window._dt_toast_timer); });
  const minBtn = box.querySelector('.dt-min');
  const toggleMin = () => { const m = box.classList.toggle('min'); minBtn.title = m ? 'Expand' : 'Collapse'; requestAnimationFrame(() => { const r = box.getBoundingClientRect(); if (r.right > innerWidth - 8) box.style.left = Math.max(8, innerWidth - r.width - 8) + 'px'; if (r.left < 8) box.style.left = '8px'; }); };
  minBtn.onclick = toggleMin; head.addEventListener('dblclick', e => { if (!e.target.closest('button')) toggleMin(); });
  box.querySelector('.dt-x').onclick = dispose;

  $('dt-f-adv-toggle').onclick = () => $('dt-f-adv').classList.toggle('open'); $('dt-g-adv-toggle').onclick = () => $('dt-g-adv').classList.toggle('open');
  box.querySelector('.dt-refresh').onclick = () => { dispose(); window.__dt_start(); };

  const applyTab = () => {
    box.querySelectorAll('.dt-tab').forEach(x => { x.classList.toggle('active', x.dataset.tab === activeTab); x.setAttribute('aria-pressed', x.dataset.tab === activeTab); });
    box.querySelectorAll('.dt-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === activeTab));
    footEl.style.display = activeTab === 'history' ? 'none' : '';
    silentWrap.style.display = (activeTab === 'groups' || activeTab === 'all') ? 'flex' : 'none';
    blockSelBtn.style.display = (activeTab === 'friends' || activeTab === 'notfriends') ? '' : 'none';
    $('dt-s-bulk-settings').style.display = activeTab === 'servers' ? '' : 'none';
    $('dt-s-mute-all').style.display = activeTab === 'servers' ? '' : 'none';
    $('dt-s-unmute-all').style.display = activeTab === 'servers' ? '' : 'none';
    if (activeTab === 'all') { updateAllFooter(); }
    else if (activeTab === 'friends') { blockSelBtn.textContent = `🚫 Block (${selectedFriends.size})`; blockSelBtn.disabled = busy || selectedFriends.size === 0; delBtn.textContent = `🗑 Remove selected (${selectedFriends.size})`; delBtn.disabled = busy || selectedFriends.size === 0; statusEl.textContent = `${visibleFriends.length} shown / ${friends.length} friend(s) · ${selectedFriends.size} selected`; }
    else if (activeTab === 'groups') { delBtn.textContent = `🚪 Leave selected (${selectedGroups.size})`; delBtn.disabled = busy || selectedGroups.size === 0; const solo = groups.filter(g => g.solo).length; statusEl.textContent = `${visibleGroups.length} shown / ${groups.length} group(s)${solo ? ` (${solo} solo)` : ''} · ${selectedGroups.size} selected`; }
    else if (activeTab === 'notfriends') { blockSelBtn.textContent = `🚫 Block (${selectedNotFriends.size})`; blockSelBtn.disabled = busy || selectedNotFriends.size === 0; delBtn.textContent = `🧹 Clean + close (${selectedNotFriends.size})`; delBtn.disabled = busy || selectedNotFriends.size === 0; statusEl.textContent = `${visibleNotFriends.length} shown / ${notFriends.length} non-friend DM(s) · ${selectedNotFriends.size} selected`; }
    else if (activeTab === 'servers') { delBtn.textContent = `🚪 Leave selected (${selectedServers.size})`; delBtn.disabled = busy || selectedServers.size === 0; const owned = servers.filter(s => s.owner).length; statusEl.textContent = `${visibleServers.length} shown / ${servers.length} server(s)${owned ? ` (${owned} owned)` : ''} · ${selectedServers.size} selected`; }
  };
  box.querySelectorAll('.dt-tab').forEach(t => { t.onclick = () => { activeTab = t.dataset.tab; applyTab(); if (activeTab === 'all') renderAll(true); else if (activeTab === 'friends') renderFriends(); else if (activeTab === 'groups') renderGroups(); else if (activeTab === 'notfriends') ensureNotFriendsScanned(); else if (activeTab === 'servers') renderServers(); else renderHistory(); saveCurrentPrefs(); }; });

  // ════════════════════════════════════════════════════════
  //  FRIENDS TAB
  // ════════════════════════════════════════════════════════
  const selectedFriends = new Set();
  const getVisibleFriends = () => {
    const q = $('dt-f-q').value.trim().toLowerCase(), av = $('dt-f-av').value;
    const from = $('dt-f-from').value ? new Date($('dt-f-from').value + 'T00:00:00') : null, to = $('dt-f-to').value ? new Date($('dt-f-to').value + 'T23:59:59') : null;
    let l = friends.filter(f => {
      const u = f.user;
      if (q && !(`${u.username} ${u.global_name ?? ''} ${f.id}`.toLowerCase().includes(q))) return false;
      if (from && (!f.since || f.since < from)) return false;
      if (to && (!f.since || f.since > to)) return false;
      if (av === 'def' && u.avatar) return false; if (av === 'custom' && !u.avatar) return false;
      if (activeChipFriend === 'newacct' && !isNewAccount(f)) return false;
      if (activeChipFriend === 'noavatar' && !isNoAvatar(f)) return false;
      if (activeChipFriend === 'fresh' && !isFreshFriend(f)) return false;
      if (activeChipFriend === 'long' && !isLongTimeFriend(f)) return false;
      if (activeChipFriend === 'status' && getStatus(f.id) !== statusFilterFriend) return false;
      return true;
    });
    const key = $('dt-f-sort').value, m = sortDirFriend === 'asc' ? 1 : -1, emptyTs = m === 1 ? Infinity : -Infinity;
    const val = { added: f => f.since?.getTime() ?? emptyTs, created: f => f.created.getTime(), lastdm: f => dmLastByUserId.get(f.user.id)?.getTime() ?? emptyTs };
    l.sort((a, b) => key === 'name' ? m * displayName(a.user).localeCompare(displayName(b.user), undefined, { sensitivity: 'base' }) : m * (val[key](a) - val[key](b)));
    return l;
  };
  const friendRowHtml = f => {
    const u = f.user; 
    const badges = badgesForFriend(f).map(b => `<span class="dt-badge" title="${esc(b.label)}" style="color:${b.color};background:${b.color}20;border:1px solid ${b.color}55">${b.icon}</span>`).join('');
    
    // J'ai ajouté le bloc <div class="dt-info"> manquant
    return `<div class="dt-row ${selectedFriends.has(f.id) ? 'sel' : ''}" data-id="${esc(f.id)}">
      <input type="checkbox" class="dt-cb" aria-label="Select ${esc(displayName(u))}" ${selectedFriends.has(f.id) ? 'checked' : ''}>${avatarWithStatus(u, 40)}
      
      <div class="dt-info">
        <div class="dt-name" title="View profile">${esc(displayName(u))}<span>@${esc(u.username)}</span></div>
        <div class="dt-sub">Friend since ${f.since ? fmtDate(f.since) : 'unknown'} · Created ${fmtDate(f.created)}</div>
      </div>
      
      <div class="dt-badges">${badges}</div>
      <div class="dt-actions">
        <button class="dt-dm" title="Open DM"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></button>
        <button class="dt-cl" title="Delete your messages + your reactions, then close the DM (click twice)">🧹 Clean + close</button>
        <button class="dt-ab danger dt-bk" title="Block">🚫</button>
        <button class="dt-rm" title="Remove friend (click twice)">🗑 Remove</button>
      </div>
    </div>`;
  };
    const updateFriendFooter = (msg) => { 
    const sa = $('dt-f-selall'); 
    if (sa) { 
      const n = visibleFriends.filter(f => selectedFriends.has(f.id)).length; 
      sa.checked = visibleFriends.length > 0 && n === visibleFriends.length; 
      sa.indeterminate = n > 0 && n < visibleFriends.length; 
    } 
    $('dt-fcount').textContent = friends.length; $('dt-acount').textContent = buildAllEntries().length;
    if (activeTab === 'friends') { 
      delBtn.disabled = busy || selectedFriends.size === 0; 
      delBtn.textContent = `🗑 Remove selected (${selectedFriends.size})`; 
      blockSelBtn.disabled = busy || selectedFriends.size === 0; blockSelBtn.textContent = `🚫 Block (${selectedFriends.size})`;
      if (!msg) statusEl.style.color = ''; // 👈 AJOUT ICI
      statusEl.textContent = msg ?? `${visibleFriends.length} shown / ${friends.length} friend(s) · ${selectedFriends.size} selected`; 
      if (msg) { clearTimeout(window._dt_toast_timer); window._dt_toast_timer = setTimeout(() => { if (!busy && activeTab === 'friends') updateFriendFooter(); }, 4000); }
    } 
  };
  let _lastFriendsHash = null;
  const renderFriends = (force = false) => { visibleFriends = getVisibleFriends(); const hash = visibleFriends.map(f => f.id + ':' + (selectedFriends.has(f.id) ? '1' : '0')).join(','); if (!force && hash === _lastFriendsHash) { updateFriendFooter(); refreshStatusDots(); return; } _lastFriendsHash = hash; fListEl.innerHTML = visibleFriends.length ? visibleFriends.map(friendRowHtml).join('') : `<div class="dt-empty">${friends.length === 0 ? 'No friends yet.' : 'No friends match the filters.'}</div>`; updateFriendFooter(); refreshStatusDots(); };

  async function cleanDMWithFriend(friend, progress) { const channelId = await resolveDMChannel(friend.id, true); if (!channelId) return { deleted: 0, total: 0, errors: 1, unread: true, messageErrors: 0, reactionErrors: 0, cancelled: isDead() }; return await cleanChannelMessages({ id: channelId }, progress, displayName(friend.user)); }
  async function askFriendChoice({ count, totalMsgCount, individualName, targets = '' }) {
    const hasMessages = totalMsgCount === undefined ? count > 0 : totalMsgCount > 0;
    const title = individualName ? `Remove ${individualName}?` : `Remove ${count} friend${count > 1 ? 's' : ''}?`;
    const baseMsg = individualName ? `You're about to permanently remove <b style="color:#fff">${esc(individualName)}</b>.` : `You're about to permanently remove <b style="color:#fff">${count}</b> friend${count > 1 ? 's' : ''}.${targets}`;
    if (!hasMessages) return await choiceDialog({ title, message: `${baseMsg}<br><br><span style="color:#949ba4;font-size:12px">💡 No messages from you.</span><br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: '🗑 Remove', value: 'plain', danger: true }] });
    const msgLine = individualName ? `Also <b style="color:#fff">delete your DM messages + reactions</b> (${totalMsgCount ?? count}+)?` : `Also <b style="color:#fff">delete your DM messages + reactions</b>?<br><span style="color:#949ba4;font-size:12px">${totalMsgCount} message(s) found.</span>`;
    return await choiceDialog({ title, message: `${baseMsg}<br><br>${msgLine}<br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: '🗑 Remove only', value: 'plain' }, { label: '🧹 Clean DMs + remove', value: 'clean', danger: true }] });
  }
  async function removeOneFriend(id, btn, row) {
    if (busy) return; const f = friends.find(x => x.id === id); if (!f) return; const name = displayName(f.user); busy = true;
    if (btn) { btn.classList.add('loading'); btn.textContent = '…'; } statusEl.textContent = `🔍 Checking messages with ${name}…`;
    let channelId = null; try { channelId = await resolveDMChannel(id, true); } catch {} let msgCount = 0; if (channelId) msgCount = await quickCountMyMessages(channelId);
    if (!box.isConnected) { busy = false; return; } const action = await askFriendChoice({ count: msgCount, individualName: name });
    if (btn) { btn.classList.remove('loading'); btn.textContent = '🗑 Remove'; } busy = false;
    if (!box.isConnected || !action) { await cleanupTempChannels(); updateFriendFooter(); return; } busy = true; if (btn) { btn.classList.add('loading'); btn.textContent = '…'; }
    let dmResult = null; if (action === 'clean') { statusEl.textContent = `🧹 Cleaning DM with ${name}…`; const progress = createProgressOverlay('clean'); try { dmResult = await cleanDMWithFriend(f, progress); } catch {} progress.finish(dmResult?.deleted ?? 0, dmResult?.total ?? 0, dmResult?.errors ?? 0, dmResult?.cancelled ?? false); }
    let abortRemove = false; if (dmResult?.cancelled) { abortRemove = true; } else if (dmResult && dmResult.errors > 0) { const choice = await choiceDialog({ title: `Messages left in the DM`, message: `${esc(name)}: ${cleanErrorText(dmResult)}. Still remove?`, choices: [{ label: '❌ Keep friend', value: 'keep' }, { label: '🗑 Remove anyway', value: 'remove', danger: true }] }); if (choice !== 'remove') abortRemove = true; }
    if (abortRemove) { await cleanupTempChannels(); busy = false; if (btn) { btn.classList.remove('loading'); btn.textContent = '🗑 Remove'; } if (box.isConnected) updateFriendFooter(); return; }
    statusEl.textContent = `🗑 Removing ${name}…`; let removed = false; try { removed = await removeFriendAPI(id, ({ waitMs, attempt, max }) => statusEl.textContent = `🐢 Rate limited — retry ${attempt}/${max} in ${(waitMs/1000).toFixed(1)}s`); } catch {}
    if (!box.isConnected) { busy = false; return; }
    if (removed) {
      let dmClosed = false; if (channelId) { statusEl.textContent = `👋 Closing DM with ${name}…`; dmClosed = await closeDMChannel(channelId); }
      pushHistory({ kind: 'friend', id: f.id, username: f.user.username, global_name: f.user.global_name || null, avatarUrl: avatarUrl(f.user), removedAt: Date.now(), cleaned: !!(dmResult?.deleted || dmResult?.total), dmDeleted: dmResult?.deleted || 0, dmClosed, friendSince: f.since ? f.since.getTime() : null });
      friends = friends.filter(x => x.id !== id); friendIds.delete(id); selectedFriends.delete(id); dmChannelByUserId.delete(id); busy = false;
      if (row) { row.style.transition = 'opacity .25s, transform .25s, max-height .25s, padding .25s'; row.style.opacity = '0'; row.style.transform = 'translateX(24px)'; row.style.maxHeight = row.offsetHeight + 'px'; requestAnimationFrame(() => { row.style.maxHeight = '0'; row.style.paddingTop = '0'; row.style.paddingBottom = '0'; row.style.borderBottom = 'none'; }); setTimeout(() => { const top = fListEl.scrollTop; renderFriends(); fListEl.scrollTop = top; }, 260); } else updateFriendFooter(`✅ ${name} removed.`);
    } else { busy = false; if (btn) { btn.classList.remove('loading'); btn.classList.add('err'); btn.textContent = '✕ Failed'; } updateFriendFooter(authLost ? cancelWord() : `⚠️ Failed to remove ${name}`); }
  }
  async function cleanOneFriendDM(id, btn) {
    if (busy) return; const f = friends.find(x => x.id === id); if (!f) return; const name = displayName(f.user); busy = true;
    if (btn) { btn.classList.add('loading'); btn.textContent = '…'; } statusEl.textContent = `🧹 Cleaning DM with ${name}…`;
    const progress = createProgressOverlay('clean'); let res = null; try { res = await cleanDMWithFriend(f, progress); } catch {}
    if (res?.skipped) progress.remove(); else progress.finish(res?.deleted ?? 0, res?.total ?? 0, res?.errors ?? 0, res?.cancelled ?? false);
    // Cancelled or incomplete: the DM stays open so the rest can still be reached.
    const chId = dmChannelByUserId.get(id); let closed = false;
    if (chId && res && !res.cancelled && !res.errors) { closed = await closeDMChannel(chId); if (closed) { dmChannelByUserId.delete(id); tempChannels.delete(id); } } else await cleanupTempChannels();
    if (res?.deleted || closed) logClean(f, res.deleted, closed);
    busy = false; if (!box.isConnected) return; if (btn?.isConnected) { btn.classList.remove('loading'); btn.textContent = '🧹 Clean + close'; }
    let msg; if (res?.cancelled) msg = `⛔ Cancelled.`; else if (res?.errors > 0) msg = `⚠️ ${name}: ${cleanErrorText(res)}`; else if (!res) msg = `⚠️ ${name}: failed`; else msg = `${res.deleted || res.reactions ? `✅ ${res.deleted} deleted${res.reactions ? ` · 💔 ${res.reactions} reactions` : ''}` : 'ℹ️ 0 message'}${closed ? ' · DM closed' : ' · ⚠️ DM not closed'}`; updateFriendFooter(msg);
  }

  fListEl.addEventListener('click', async e => {
    const row = e.target.closest('.dt-row'); if (!row) return; const id = row.dataset.id;
    if (e.target.closest('.dt-av-wrap, .dt-name')) { openProfile(id); return; }
    const bkBtn = e.target.closest('.dt-bk'); if (bkBtn) { e.stopPropagation(); const en = entryForUser(id); if (en) await singleAction(en, 'block', bkBtn); return; }
    const dmBtn = e.target.closest('.dt-dm'); if (dmBtn) { e.stopPropagation(); if (dmBtn.classList.contains('loading')) return; dmBtn.classList.add('loading'); try { await openDM(id); } catch {} setTimeout(() => { if (dmBtn.isConnected) dmBtn.classList.remove('loading'); }, 400); return; }
    const clBtn = e.target.closest('.dt-cl'); if (clBtn) { e.stopPropagation(); if (clBtn.classList.contains('loading')) return; if (busy || !confirmTwice(clBtn)) return; await cleanOneFriendDM(id, clBtn); return; }
    const rmBtn = e.target.closest('.dt-rm'); if (rmBtn) { e.stopPropagation(); if (rmBtn.classList.contains('loading') || rmBtn.classList.contains('err')) return; if (busy || !confirmTwice(rmBtn)) return; await removeOneFriend(id, rmBtn, row); return; }
    const cb = row.querySelector('.dt-cb'); if (e.target !== cb) cb.checked = !cb.checked; cb.checked ? selectedFriends.add(id) : selectedFriends.delete(id); row.classList.toggle('sel', cb.checked); updateFriendFooter();
  });

  let _fSearchTimer = null; $('dt-f-q').addEventListener('input', () => { clearTimeout(_fSearchTimer); _fSearchTimer = setTimeout(() => { saveCurrentPrefs(); renderFriends(); }, 180); });
  ['dt-f-from', 'dt-f-to', 'dt-f-av'].forEach(id => $(id).addEventListener('change', () => { saveCurrentPrefs(); renderFriends(); }));
  $('dt-f-sort').addEventListener('change', () => { updateFriendDirLabel(); saveCurrentPrefs(); renderFriends(); }); $('dt-f-dir').onclick = () => { sortDirFriend = sortDirFriend === 'desc' ? 'asc' : 'desc'; updateFriendDirLabel(); saveCurrentPrefs(); renderFriends(); };
  $('dt-f-selall').onchange = e => { if (e.target.checked) visibleFriends.forEach(f => selectedFriends.add(f.id)); else visibleFriends.forEach(f => selectedFriends.delete(f.id)); renderFriends(); };
  box.querySelectorAll('#dt-f-chips .dt-chip').forEach(chip => { chip.onclick = () => { const chipName = chip.dataset.chip; const alreadyActive = chip.classList.contains('active') && activeChipFriend === chipName; if (chipName === 'status' && alreadyActive) { const idx = STATUS_FILTER_CYCLE.indexOf(statusFilterFriend); const next = STATUS_FILTER_CYCLE[(idx + 1) % STATUS_FILTER_CYCLE.length]; statusFilterFriend = next; document.getElementById('dt-f-status-label').textContent = `${STATUS_FILTER_LABEL[next].icon} ${STATUS_FILTER_LABEL[next].label}`; saveCurrentPrefs(); renderFriends(); return; } box.querySelectorAll('#dt-f-chips .dt-chip').forEach(c => c.classList.remove('active')); chip.classList.add('active'); activeChipFriend = chipName; const arrowEl = document.querySelector('#dt-f-status-toggle .dt-n-msg-arrow'); if (arrowEl) arrowEl.style.display = (chipName === 'status') ? '' : 'none'; saveCurrentPrefs(); renderFriends(); }; });

  // ════════════════════════════════════════════════════════
  //  GROUPS TAB
  // ════════════════════════════════════════════════════════
  const selectedGroups = new Set();
  const getVisibleGroups = () => {
    const q = $('dt-g-q').value.trim().toLowerCase(), ic = $('dt-g-ic').value; const from = $('dt-g-from').value ? new Date($('dt-g-from').value + 'T00:00:00') : null, to = $('dt-g-to').value ? new Date($('dt-g-to').value + 'T23:59:59') : null;
    const l = groups.filter(g => { if (q && !(`${g.name} ${g.members} ${g.id}`.toLowerCase().includes(q))) return false; if (from && g.created < from) return false; if (to && g.created > to) return false; if (ic === 'def' && g.icon) return false; if (ic === 'custom' && !g.icon) return false; if (activeChipGroup === 'solo' && !g.solo) return false; if (activeChipGroup === 'named' && !g.named) return false; if (activeChipGroup === 'inactive' && !isInactive(g)) return false; if (activeChipGroup === 'new' && !isNewGroup(g)) return false; if (activeChipGroup === 'old' && !isOldGroup(g)) return false; return true; });
    const key = $('dt-g-sort').value, m = sortDirGroup === 'asc' ? 1 : -1, emptyTs = m === 1 ? Infinity : -Infinity; const val = { created: g => g.created.getTime(), activity: g => g.last?.getTime() ?? emptyTs, members: g => g.size };
    l.sort((a, b) => key === 'name' ? m * a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : m * (val[key](a) - val[key](b))); return l;
  };
  const groupRowHtml = g => {
    const badges = badgesForGroup(g).map(b => `<span class="dt-badge" title="${esc(b.label)}" style="color:${b.color};background:${b.color}20;border:1px solid ${b.color}55">${b.icon}</span>`).join('');
    const av = g.icon ? `<img class="dt-av" loading="lazy" src="${esc(iconUrl(g))}" title="Open group">` : `<div class="dt-av dt-av-ph ${g.solo ? 'solo' : ''}" title="Open group">👥</div>`;
    return `<div class="dt-row ${selectedGroups.has(g.id) ? 'sel' : ''}" data-id="${esc(g.id)}"><input type="checkbox" class="dt-cb" aria-label="Select ${esc(g.name)}" ${selectedGroups.has(g.id) ? 'checked' : ''}>${av}<div class="dt-info"><div class="dt-name" title="Open group">${esc(g.name)}</div><div class="dt-sub">${g.size} member${g.size > 1 ? 's' : ''} · Created ${fmtDate(g.created)} (${fmtRelative(g.created)}) · Last activity ${g.last ? fmtRelative(g.last) : 'unknown'}</div></div><div class="dt-badges">${badges}</div><div class="dt-actions"><button class="dt-open" title="Open group"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></button><button class="dt-rm" title="Leave (click twice)">🚪 Leave</button></div></div>`;
  };
  const updateGroupFooter = (msg) => { 
    const sa = $('dt-g-selall'); 
    if (sa) { 
      const n = visibleGroups.filter(g => selectedGroups.has(g.id)).length; 
      sa.checked = visibleGroups.length > 0 && n === visibleGroups.length; 
      sa.indeterminate = n > 0 && n < visibleGroups.length; 
    } 
    $('dt-gcount').textContent = groups.length; $('dt-acount').textContent = buildAllEntries().length;
    if (activeTab === 'groups') { 
      delBtn.disabled = busy || selectedGroups.size === 0; 
      delBtn.textContent = `🚪 Leave selected (${selectedGroups.size})`; 
      const solo = groups.filter(g => g.solo).length; 
      if (!msg) statusEl.style.color = ''; // 👈 AJOUT ICI
      statusEl.textContent = msg ?? `${visibleGroups.length} shown / ${groups.length} group(s)${solo ? ` (${solo} solo)` : ''} · ${selectedGroups.size} selected`; 
      if (msg) { clearTimeout(window._dt_toast_timer); window._dt_toast_timer = setTimeout(() => { if (!busy && activeTab === 'groups') updateGroupFooter(); }, 4000); }
    } 
  };
  const renderGroups = () => { visibleGroups = getVisibleGroups(); gListEl.innerHTML = visibleGroups.length ? visibleGroups.map(groupRowHtml).join('') : `<div class="dt-empty">${groups.length === 0 ? "No group DM 🎉" : 'No groups match.'}</div>`; updateGroupFooter(); };

  async function askGroupChoice({ count, totalMsgCount, individualName, targets = '' }) {
    const found = individualName ? count : totalMsgCount; const title = individualName ? `Leave ${individualName}?` : `Leave ${count} group${count > 1 ? 's' : ''}?`; const baseMsg = individualName ? `You're about to leave <b style="color:#fff">${esc(individualName)}</b>.` : `You're about to leave <b style="color:#fff">${count}</b> group${count > 1 ? 's' : ''}.${targets}`;
    const hint = found > 0 ? `At least <b style="color:#fff">${found}</b> message${found > 1 ? 's' : ''} from you.` : `No message from you among the latest 100.`;
    return await choiceDialog({ title, message: `${baseMsg}<br><br>Also <b style="color:#fff">delete your messages + reactions</b> before leaving?<br><span style="color:#949ba4;font-size:12px">${hint}<br>Must be deleted <i>before</i> leaving.</span><br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: '🚪 Leave only', value: 'plain' }, { label: '🧹 Delete + leave', value: 'clean', danger: true }] });
  }
  async function cleanGroupMessages(group, progress) { return await cleanChannelMessages(group, progress, group.name); }
  async function leaveOneGroupWithChoice(group, silent) {
    const count = await quickCountMyMessages(group.id); const action = await askGroupChoice({ count, individualName: group.name }); if (!action) return { status: 'cancelled', deleted: 0 };
    let deleted = 0;
    if (action === 'clean') { const progress = createProgressOverlay('clean', silent); let res = null; try { res = await cleanGroupMessages(group, progress); } catch {} progress.finish(res?.deleted ?? 0, res?.total ?? 0, res?.errors ?? 0, res?.cancelled ?? false); deleted = res?.deleted ?? 0; if (res?.cancelled) return { status: 'cancelled', deleted }; if (res && res.errors > 0) { const choice = await choiceDialog({ title: `Messages left in the group`, message: `${esc(group.name)}: ${cleanErrorText(res)}. Still leave?`, choices: [{ label: '❌ Stay', value: 'keep' }, { label: '🚪 Leave anyway', value: 'leave', danger: true }] }); if (choice !== 'leave') return { status: 'cancelled', deleted }; } }
    const ok = await leaveGroupAPI(group, silent); return { status: ok ? 'left' : 'failed', deleted };
  }
  const logLeftGroup = (g, { deleted = 0, silent }) => pushHistory({ kind: 'group', id: g.id, name: g.name, iconUrl: iconUrl(g), size: g.size, solo: g.solo, leftAt: Date.now(), msgDeleted: deleted, silent: !!silent, createdTs: g.created.getTime() });
  async function leaveOneGroupRow(id, btn, row) {
    if (busy) return; const g = groups.find(x => x.id === id); if (!g) return; busy = true; if (btn) { btn.classList.add('loading'); btn.textContent = '…'; } statusEl.textContent = `🔍 Checking…`;
    const silent = silentCb.checked; const res = await leaveOneGroupWithChoice(g, silent); busy = false; if (!box.isConnected) return;
    if (res.status === 'cancelled') { if (btn) { btn.classList.remove('loading'); btn.textContent = '🚪 Leave'; } updateGroupFooter(); return; }
    if (res.status === 'left') { logLeftGroup(g, { deleted: res.deleted, silent }); groups = groups.filter(x => x.id !== id); selectedGroups.delete(id); const info = res.deleted ? ` · 🧹 ${res.deleted} msg` : '';
      if (row) { row.style.transition = 'opacity .25s, transform .25s, max-height .25s, padding .25s'; row.style.opacity = '0'; row.style.transform = 'translateX(24px)'; row.style.maxHeight = row.offsetHeight + 'px'; requestAnimationFrame(() => { row.style.maxHeight = '0'; row.style.paddingTop = '0'; row.style.paddingBottom = '0'; row.style.borderBottom = 'none'; }); setTimeout(() => { const top = gListEl.scrollTop; renderGroups(); gListEl.scrollTop = top; updateGroupFooter(`✅ Left${info}.`); }, 260); } else { renderGroups(); updateGroupFooter(`✅ Left${info}.`); }
    } else { if (btn) { btn.classList.remove('loading'); btn.classList.add('err'); btn.textContent = '✕ Failed'; } updateGroupFooter(authLost ? cancelWord() : `⚠️ Failed.`); }
  }

  gListEl.addEventListener('click', async e => {
    const row = e.target.closest('.dt-row'); if (!row) return; const id = row.dataset.id;
    if (e.target.closest('.dt-av, .dt-name, .dt-open')) { navigateToChannel(id); return; }
    const rmBtn = e.target.closest('.dt-rm'); if (rmBtn) { e.stopPropagation(); if (rmBtn.classList.contains('loading') || rmBtn.classList.contains('err')) return; if (busy || !confirmTwice(rmBtn)) return; await leaveOneGroupRow(id, rmBtn, row); return; }
    const cb = row.querySelector('.dt-cb'); if (e.target !== cb) cb.checked = !cb.checked; cb.checked ? selectedGroups.add(id) : selectedGroups.delete(id); row.classList.toggle('sel', cb.checked); updateGroupFooter();
  });

  let _gSearchTimer = null; $('dt-g-q').addEventListener('input', () => { clearTimeout(_gSearchTimer); _gSearchTimer = setTimeout(() => { saveCurrentPrefs(); renderGroups(); }, 180); });
  ['dt-g-from', 'dt-g-to', 'dt-g-ic'].forEach(id => $(id).addEventListener('change', () => { saveCurrentPrefs(); renderGroups(); }));
  $('dt-g-sort').addEventListener('change', () => { updateGroupDirLabel(); saveCurrentPrefs(); renderGroups(); }); $('dt-g-dir').onclick = () => { sortDirGroup = sortDirGroup === 'desc' ? 'asc' : 'desc'; updateGroupDirLabel(); saveCurrentPrefs(); renderGroups(); };
  $('dt-g-selall').onchange = e => { if (e.target.checked) visibleGroups.forEach(g => selectedGroups.add(g.id)); else visibleGroups.forEach(g => selectedGroups.delete(g.id)); renderGroups(); };
  box.querySelectorAll('#dt-g-chips .dt-chip').forEach(chip => { chip.onclick = () => { box.querySelectorAll('#dt-g-chips .dt-chip').forEach(c => c.classList.remove('active')); chip.classList.add('active'); activeChipGroup = chip.dataset.chip; saveCurrentPrefs(); renderGroups(); }; });

  // ════════════════════════════════════════════════════════
  //  NOT FRIENDS TAB
  // ════════════════════════════════════════════════════════
  const selectedNotFriends = new Set();
  const getVisibleNotFriends = () => {
    const q = $('dt-n-q').value.trim().toLowerCase(); let l = notFriends.filter(n => { const u = n.user;
      if (q && !(`${u.username} ${u.global_name ?? ''} ${n.id}`.toLowerCase().includes(q))) return false;
      if (activeChipNotFriends === 'withmsg' && notFriendsMsgMode === 'with' && !(n.count > 0)) return false;
      if (activeChipNotFriends === 'withmsg' && notFriendsMsgMode === 'without' && !(n.count === 0 && n.anyMessage)) return false;
      if (activeChipNotFriends === 'empty' && !(n.count === 0 && !n.anyMessage)) return false;
      if (activeChipNotFriends === 'newacct' && !isNewAccount({ created: n.created })) return false;
      if (activeChipNotFriends === 'noavatar' && u.avatar) return false;
      if (activeChipNotFriends === 'status' && getStatus(n.id) !== statusFilterNotFriends) return false;
      return true;
    });
    const key = $('dt-n-sort').value, m = sortDirNotFriends === 'asc' ? 1 : -1, emptyTs = m === 1 ? Infinity : -Infinity; const val = { lastdm: n => n.last?.getTime() ?? emptyTs, created: n => n.created.getTime(), count: n => n.count < 0 ? -1 : n.count };
    l.sort((a, b) => key === 'name' ? m * displayName(a.user).localeCompare(displayName(b.user), undefined, { sensitivity: 'base' }) : m * (val[key](a) - val[key](b))); return l;
  };
  const countLabel = n => n.count >= 0 ? (n.count >= 100 ? '100+' : n.count) : n.scanError ? '?' : '…'; // the scan reads the latest 100 messages
  const notFriendRowHtml = n => {
    const u = n.user; const badges = badgesForNotFriend(n).map(b => `<span class="dt-badge" title="${esc(b.label)}" style="color:${b.color};background:${b.color}20;border:1px solid ${b.color}55">${b.icon}</span>`).join(''); const countTxt = countLabel(n);
    return `<div class="dt-row ${selectedNotFriends.has(n.id) ? 'sel' : ''}" data-id="${esc(n.id)}"><input type="checkbox" class="dt-cb" aria-label="Select ${esc(displayName(u))}" ${selectedNotFriends.has(n.id) ? 'checked' : ''}>${avatarWithStatus(u, 40)}<div class="dt-info"><div class="dt-name" title="View profile">${esc(displayName(u))}<span>@${esc(u.username)}</span></div><div class="dt-sub">💬 ${countTxt} message(s) from you · Last DM ${n.last ? fmtRelative(n.last) : 'unknown'} · Created ${fmtDate(n.created)}</div></div><div class="dt-badges">${badges}</div><div class="dt-actions"><button class="dt-dm" title="Open DM"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></button><button class="dt-ab danger dt-bk" title="${isBlocked(n.id) ? 'Unblock' : 'Block'}">${isBlocked(n.id) ? '🔓' : '🚫'}</button><button class="dt-cl" title="Delete your messages + your reactions, then close the DM (click twice)">🧹 Clean + close</button></div></div>`;
  };
  const updateNotFriendsFooter = (msg) => { 
    const sa = $('dt-n-selall'); 
    if (sa) { 
      const k = visibleNotFriends.filter(n => selectedNotFriends.has(n.id)).length; 
      sa.checked = visibleNotFriends.length > 0 && k === visibleNotFriends.length; 
      sa.indeterminate = k > 0 && k < visibleNotFriends.length; 
    } 
    $('dt-ncount').textContent = notFriends.length; $('dt-acount').textContent = buildAllEntries().length;
    if (activeTab === 'notfriends') { 
      delBtn.disabled = busy || selectedNotFriends.size === 0; 
      delBtn.textContent = `🧹 Clean + close (${selectedNotFriends.size})`; 
      blockSelBtn.disabled = busy || selectedNotFriends.size === 0; blockSelBtn.textContent = `🚫 Block (${selectedNotFriends.size})`;
      if (!msg) statusEl.style.color = ''; // 👈 AJOUT ICI
      statusEl.textContent = msg ?? `${visibleNotFriends.length} shown / ${notFriends.length} DM(s) · ${selectedNotFriends.size} selected`; 
      if (msg) { clearTimeout(window._dt_toast_timer); window._dt_toast_timer = setTimeout(() => { if (!busy && activeTab === 'notfriends') updateNotFriendsFooter(); }, 4000); }
    } 
  };
  let _lastNotFriendsHash = null;
    const renderNotFriends = (force = false) => { 
    visibleNotFriends = getVisibleNotFriends(); 
    const hash = visibleNotFriends.map(n => n.id + ':' + countLabel(n) + ':' + (selectedNotFriends.has(n.id) ? '1' : '0')).join(','); 
    if (!force && hash === _lastNotFriendsHash) { updateNotFriendsFooter(); refreshStatusDots(); return; } 
    _lastNotFriendsHash = hash; 
    
    // 👇 MESSAGE MODIFIÉ ICI 👇
    nListEl.innerHTML = visibleNotFriends.length ? visibleNotFriends.map(notFriendRowHtml).join('') : `<div class="dt-empty">${notFriends.length === 0 ? '🎉 You have no non-friends DMs! 🎉' : 'No matches for your filters.'}</div>`; 
    
    updateNotFriendsFooter(); 
    refreshStatusDots(); 
  };

  let notFriendsScanState = 'idle', _nScanRunning = false, _nScanDone = 0, _nScanTotal = 0, _nScanFill = null, _nScanText = null;
  function renderNotFriendsProgress() { _lastNotFriendsHash = null; const pct = _nScanTotal > 0 ? Math.round((_nScanDone / _nScanTotal) * 100) : 0; nListEl.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:60px 20px;gap:16px;color:#b5bac1;font-size:13px"><div style="font-size:15px;font-weight:600;color:#fff">Scanning DMs…</div><div style="width:80%;max-width:420px;height:8px;background:#1e1f22;border-radius:99px;overflow:hidden"><div id="dt-n-progress-fill" style="height:100%;width:${pct}%;background:linear-gradient(90deg,#5865f2,#8891ff);border-radius:99px;transition:width .25s ease"></div></div><div id="dt-n-progress-text" style="font-size:12px;color:#949ba4">${_nScanDone} / ${_nScanTotal}</div></div>`; _nScanFill = document.getElementById('dt-n-progress-fill'); _nScanText = document.getElementById('dt-n-progress-text'); lockNotFriendsControls(true); }
  function lockNotFriendsControls(locked) { const panel = box.querySelector('[data-panel="notfriends"]'); if (!panel) return; ['#dt-n-q', '#dt-n-sort', '#dt-n-dir', '#dt-n-selall', '#dt-n-chips .dt-chip'].forEach(sel => { panel.querySelectorAll(sel).forEach(el => { el.disabled = locked; el.style.pointerEvents = locked ? 'none' : ''; el.style.opacity = locked ? '0.45' : ''; el.style.cursor = locked ? 'not-allowed' : ''; }); }); }
  async function pMap(items, fn, concurrency = 4) { const results = new Array(items.length); let i = 0; const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => { while (i < items.length) { const idx = i++; results[idx] = await fn(items[idx], idx); } }); await Promise.all(workers); return results; }
  async function scanChannelFast(channelId) { const url = new URL(`${BASE}/channels/${channelId}/messages`); url.searchParams.set("limit", "100"); const r = await apiFetch(url.toString()); if (!r.ok) return { count: -1, scanError: true }; const batch = await r.json(); return { count: batch.filter(isMyMessage).length, anyMessage: batch.length > 0 }; }
  async function scanAllNotFriends() {
    if (_nScanRunning) return; _nScanRunning = true; notFriendsScanState = 'running'; _nScanDone = 0; _nScanTotal = notFriends.length; if (activeTab === 'notfriends') renderNotFriendsProgress(); for (const n of notFriends) { n.count = -1; n.anyMessage = undefined; n.scanError = false; }
    let _updateScheduled = false; const scheduleUI = () => { if (_updateScheduled || activeTab !== 'notfriends') return; _updateScheduled = true; requestAnimationFrame(() => { _updateScheduled = false; if (_nScanFill) _nScanFill.style.width = `${Math.round((_nScanDone / _nScanTotal) * 100)}%`; if (_nScanText) _nScanText.textContent = `${_nScanDone} / ${_nScanTotal}`; }); };
    await pMap(notFriends, async (n) => { if (isDead()) return; try { const res = await scanChannelFast(n.channelId); n.count = res.count; n.anyMessage = res.anyMessage; n.scanError = !!res.scanError; } catch { n.count = -1; n.scanError = true; } _nScanDone++; scheduleUI(); await sleep(10); }, 4);
    notFriendsScanState = 'done'; _nScanRunning = false; lockNotFriendsControls(false); if (disposed) return; if (activeTab === 'notfriends') renderNotFriends(); else if (activeTab === 'all' && !busy) refreshAfterChange();
  }
  function ensureNotFriendsScanned() { if (notFriendsScanState === 'done') { renderNotFriends(); return; } if (notFriendsScanState === 'running') { renderNotFriendsProgress(); return; } scanAllNotFriends(); }

  const logClean = (n, deleted, dmClosed = false) => pushHistory({ kind: 'clean', target: 'dm', dmClosed, id: n.id, name: null, username: n.user.username, global_name: n.user.global_name || null, avatarUrl: avatarUrl(n.user), at: Date.now(), dmDeleted: deleted });
  async function cleanOneNotFriend(id, btn) {
    if (busy) return; const n = notFriends.find(x => x.id === id); if (!n) return; const name = displayName(n.user); busy = true; if (btn) { btn.classList.add('loading'); btn.textContent = '…'; } statusEl.textContent = `🧹 Cleaning DM with ${name}…`;
    const progress = createProgressOverlay('clean'); let res = null; try { res = await cleanChannelMessages({ id: n.channelId }, progress, name); } catch {}
    if (res?.skipped) progress.remove(); else progress.finish(res?.deleted ?? 0, res?.total ?? 0, res?.errors ?? 0, res?.cancelled ?? false);
    if (!box.isConnected) { busy = false; return; }
    // Cancelled or incomplete: the DM stays open and listed, otherwise the remaining messages would be out of reach.
    if (!res || res.cancelled || res.errors > 0) { if (res?.deleted) logClean(n, res.deleted); busy = false; if (btn?.isConnected) { btn.classList.remove('loading'); btn.textContent = '🧹 Clean + close'; } updateNotFriendsFooter(`${res?.cancelled ? cancelWord() : `⚠️ ${name}: ${res ? cleanErrorText(res) : 'failed'}`} · DM kept open`); return; }
    statusEl.textContent = `👋 Closing DM…`; const closed = await closeDMChannel(n.channelId);
    if (!closed) { if (res.deleted) logClean(n, res.deleted); n.count = 0; busy = false; if (!box.isConnected) return; renderNotFriends(true); updateNotFriendsFooter(`⚠️ ${name}: cleaned, but the DM could not be closed`); return; }
    pushHistory({ kind: 'notfriend', id: n.id, username: n.user.username, global_name: n.user.global_name || null, avatarUrl: avatarUrl(n.user), removedAt: Date.now(), dmDeleted: res?.deleted || 0, dmClosed: closed });
    notFriends = notFriends.filter(x => x.id !== id); selectedNotFriends.delete(id); dmChannelByUserId.delete(id); busy = false; if (!box.isConnected) return; if (btn?.isConnected) { btn.classList.remove('loading'); btn.textContent = '🧹 Clean + close'; }
    const top = nListEl.scrollTop; renderNotFriends(); nListEl.scrollTop = top; updateNotFriendsFooter(`✅ Done${closed ? ' · Closed' : ''}.`);
  }

  nListEl.addEventListener('click', async e => {
    const row = e.target.closest('.dt-row'); if (!row) return; const id = row.dataset.id;
    if (e.target.closest('.dt-av-wrap, .dt-name')) { openProfile(id); return; }
    const bkBtn = e.target.closest('.dt-bk'); if (bkBtn) { e.stopPropagation(); const en = entryForUser(id); if (en) await singleAction(en, en.kind === 'blocked' ? 'unblock' : 'block', bkBtn); return; }
    const dmBtn = e.target.closest('.dt-dm'); if (dmBtn) { e.stopPropagation(); if (dmBtn.classList.contains('loading')) return; dmBtn.classList.add('loading'); const nf = notFriends.find(x => x.id === id); if (nf) navigateToChannel(nf.channelId); setTimeout(() => { if (dmBtn.isConnected) dmBtn.classList.remove('loading'); }, 400); return; }
    const clBtn = e.target.closest('.dt-cl'); if (clBtn) { e.stopPropagation(); if (clBtn.classList.contains('loading')) return; if (busy || !confirmTwice(clBtn)) return; await cleanOneNotFriend(id, clBtn); return; }
    const cb = row.querySelector('.dt-cb'); if (e.target !== cb) cb.checked = !cb.checked; cb.checked ? selectedNotFriends.add(id) : selectedNotFriends.delete(id); row.classList.toggle('sel', cb.checked); updateNotFriendsFooter();
  });

  let _nSearchTimer = null; $('dt-n-q').addEventListener('input', () => { clearTimeout(_nSearchTimer); _nSearchTimer = setTimeout(() => { saveCurrentPrefs(); renderNotFriends(); }, 180); });
  $('dt-n-sort').addEventListener('change', () => { updateNotFriendsDirLabel(); saveCurrentPrefs(); renderNotFriends(); }); $('dt-n-dir').onclick = () => { sortDirNotFriends = sortDirNotFriends === 'desc' ? 'asc' : 'desc'; updateNotFriendsDirLabel(); saveCurrentPrefs(); renderNotFriends(); };
   // 🔄 AJOUT : Faire fonctionner le bouton Rescan
  $('dt-n-rescan').onclick = () => {
    if (busy || _nScanRunning) return; // Si déjà en train de scanner, on ne fait rien
    notFriendsScanState = 'idle'; // Réinitialise l'état pour forcer le scan
    ensureNotFriendsScanned(); // Relance le scan de tous les messages
  };
  $('dt-n-selall').onchange = e => { if (e.target.checked) visibleNotFriends.forEach(n => selectedNotFriends.add(n.id)); else visibleNotFriends.forEach(n => selectedNotFriends.delete(n.id)); renderNotFriends(); };
  box.querySelectorAll('#dt-n-chips .dt-chip').forEach(chip => {
    chip.onclick = () => { if (notFriendsScanState === 'running' || _nScanRunning) return; const chipName = chip.dataset.chip; const alreadyOnThisChip = chip.classList.contains('active') && activeChipNotFriends === chipName;
      if (chipName === 'withmsg' && alreadyOnThisChip) { notFriendsMsgMode = notFriendsMsgMode === 'with' ? 'without' : 'with'; document.getElementById('dt-n-msg-label').textContent = notFriendsMsgMode === 'with' ? '💬 With my messages' : '🚫 Without my messages'; saveCurrentPrefs(); renderNotFriends(); return; }
      if (chipName === 'status' && alreadyOnThisChip) { const idx = STATUS_FILTER_CYCLE.indexOf(statusFilterNotFriends); const next = STATUS_FILTER_CYCLE[(idx + 1) % STATUS_FILTER_CYCLE.length]; statusFilterNotFriends = next; document.getElementById('dt-n-status-label').textContent = `${STATUS_FILTER_LABEL[next].icon} ${STATUS_FILTER_LABEL[next].label}`; saveCurrentPrefs(); renderNotFriends(); return; }
      box.querySelectorAll('#dt-n-chips .dt-chip').forEach(c => c.classList.remove('active')); chip.classList.add('active'); activeChipNotFriends = chipName; document.getElementById('dt-n-status-arrow').style.display = (chipName === 'status') ? '' : 'none'; document.getElementById('dt-n-msg-arrow').style.display = (chipName === 'withmsg') ? '' : 'none'; saveCurrentPrefs(); renderNotFriends(); };
  });

  // ════════════════════════════════════════════════════════
  //  SERVERS TAB
  // ════════════════════════════════════════════════════════
  const selectedServers = new Set();
  let _sSettingsLoading = false, _sSettingsDone = 0, _sSettingsTotal = 0, _sSettingsFill = null, _sSettingsText = null, _sSettingsErr = 0;
  
  function renderServersProgress() { _lastServersHash = null; const pct = _sSettingsTotal > 0 ? Math.round((_sSettingsDone / _sSettingsTotal) * 100) : 0; const errTxt = _sSettingsErr > 0 ? ` · ⚠️ ${_sSettingsErr} err` : ''; sListEl.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:60px 20px;gap:16px;color:#b5bac1;font-size:13px"><div style="font-size:15px;font-weight:600;color:#fff">Loading server settings…</div><div style="width:80%;max-width:420px;height:8px;background:#1e1f22;border-radius:99px;overflow:hidden"><div id="dt-s-progress-fill" style="height:100%;width:${pct}%;background:linear-gradient(90deg,#5865f2,#8891ff);border-radius:99px;transition:width .25s ease"></div></div><div id="dt-s-progress-text" style="font-size:12px;color:#949ba4">${_sSettingsDone} / ${_sSettingsTotal}${errTxt}</div></div>`; _sSettingsFill = document.getElementById('dt-s-progress-fill'); _sSettingsText = document.getElementById('dt-s-progress-text'); }

  const SERVER_FILTERS = { all: () => true, owned: s => s.owner, muted: s => s.muted, unmuted: s => !s.muted, recent: s => isNewServer(s), old: s => isOldServer(s) };
  const getVisibleServers = () => {
    const q = $('dt-s-q').value.trim().toLowerCase(); const filt = SERVER_FILTERS[activeChipServer] || SERVER_FILTERS.all;
    const l = servers.filter(s => { if (q && !(`${s.name} ${s.id}`.toLowerCase().includes(q))) return false; return filt(s); });
    const key = $('dt-s-sort').value, m = sortDirServer === 'asc' ? 1 : -1;
    l.sort((a, b) => { if (key === 'name') return m * a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }); if (key === 'default') return -m * (a.originalIndex - b.originalIndex); return m * (a.created.getTime() - b.created.getTime()); }); return l;
  };
  const serverRowHtml = s => {
    const av = s.icon
      ? `<img class="dt-av" loading="lazy" src="${esc(serverIconUrl(s))}" title="Open server">`
      : `<div class="dt-av dt-av-ph" title="Open server" style="background:linear-gradient(135deg,#5865f2,#4752c4)">${esc((s.name[0] || '?').toUpperCase())}</div>`;

    const muteClass = s.muted ? 'on' : '';
    const muteIcon = s.muted ? '🔕' : '🔔';
    const muteTitle = s.muted ? 'Unmute server' : 'Mute server (choose duration)';

    // ⚠️ Plus aucun badge ici, juste l'avatar, le nom, et les boutons d'action.
    return `<div class="dt-row ${selectedServers.has(s.id) ? 'sel' : ''}" data-id="${esc(s.id)}">
      <input type="checkbox" class="dt-cb" aria-label="Select ${esc(s.name)}" ${selectedServers.has(s.id) ? 'checked' : ''}>
      ${av}
      <div class="dt-info">
        <div class="dt-name" title="Open server">${esc(s.name)}</div>
        <div class="dt-sub">Created ${fmtDate(s.created)} (${fmtRelative(s.created)}) · ID ${s.id}</div>
      </div>
      <div class="dt-actions">
        <button class="dt-s-mute ${muteClass}" title="${muteTitle}">${muteIcon}</button>
        <button class="dt-s-settings" title="Server settings">⚙️</button>
        <button class="dt-open" title="Open server"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></button>
        <button class="dt-rm" title="Leave server (click twice)">🚪 Leave</button>
      </div>
    </div>`;
  };
  const updateServerFooter = (msg) => {
    const sa = $('dt-s-selall'); 
    if (sa) { 
      const n = visibleServers.filter(s => selectedServers.has(s.id)).length; 
      sa.checked = visibleServers.length > 0 && n === visibleServers.length; 
      sa.indeterminate = n > 0 && n < visibleServers.length; 
    } 
    $('dt-scount').textContent = servers.length; $('dt-acount').textContent = buildAllEntries().length;
    if (activeTab === 'servers') { 
      delBtn.disabled = busy || selectedServers.size === 0; 
      delBtn.textContent = `🚪 Leave selected (${selectedServers.size})`; 
      $('dt-s-bulk-settings').disabled = busy || selectedServers.size === 0;
      $('dt-s-mute-all').disabled = busy || selectedServers.size === 0; 
      $('dt-s-unmute-all').disabled = busy || selectedServers.size === 0; 
      const owned = servers.filter(s => s.owner).length; 
      if (!msg) statusEl.style.color = ''; // 👈 AJOUT ICI
      statusEl.textContent = msg ?? `${visibleServers.length} shown / ${servers.length} server(s)${owned ? ` (${owned} owned)` : ''} · ${selectedServers.size} selected`; 
      if (msg) { clearTimeout(window._dt_toast_timer); window._dt_toast_timer = setTimeout(() => { if (!busy && activeTab === 'servers') updateServerFooter(); }, 4000); }
    }
  };
  let _lastServersHash = null;
  const renderServers = (force = false) => { if (_sSettingsLoading) { renderServersProgress(); return; } visibleServers = getVisibleServers(); const hash = visibleServers.map(s => s.id + ':' + (s.muted ? '1' : '0') + ':' + (selectedServers.has(s.id) ? '1' : '0')).join(','); if (!force && hash === _lastServersHash) { updateServerFooter(); return; } _lastServersHash = hash; sListEl.innerHTML = visibleServers.length ? visibleServers.map(serverRowHtml).join('') : `<div class="dt-empty">${servers.length === 0 ? 'No servers 🎉' : 'No matches.'}</div>`; updateServerFooter(); };

  async function toggleMuteServer(server, duration = -1) {
    if (busy) return false; busy = true; const newMuted = !server.muted; statusEl.textContent = `${newMuted ? '🔕 Muting' : '🔔 Unmuting'} ${server.name}…`;
    const settings = { muted: newMuted, mute_config: newMuted ? { end_time: duration > 0 ? new Date(Date.now() + duration * 1000).toISOString() : null, selected_time_window: duration } : null };
    const ok = await updateGuildSettingsAPI(server.id, settings, ({ waitMs, attempt, max }) => statusEl.textContent = `🐢 Rate limited — retry ${attempt}/${max} in ${(waitMs/1000).toFixed(1)}s`); busy = false;
    if (ok) { applyGuildSettingsToServer(server, ok); renderServers(true); updateServerFooter(newMuted ? `🔕 Muted` : `🔔 Unmuted`); return true; }
    updateServerFooter(`⚠️ Failed`); return false;
  }
  const fmtDuration = sec => { if (sec >= 86400) return `${Math.round(sec / 86400)}d`; if (sec >= 3600) return `${Math.round(sec / 3600)}h`; if (sec >= 60) return `${Math.round(sec / 60)}min`; return `${sec}s`; };
  async function askMuteDuration(server) { return await choiceDialog({ title: `🔕 Mute ${server.name}`, message: `Choose duration:`, choices: [{ label: '15 min', value: 900 }, { label: '1 hour', value: 3600 }, { label: '8 hours', value: 28800 }, { label: '24 hours', value: 86400 }, { label: 'Forever', value: -1, danger: true }, { label: 'Cancel', value: null }] }); }
  async function handleMuteClick(server) { if (busy) return; if (server.muted) { await toggleMuteServer(server); return; } const duration = await askMuteDuration(server); if (duration === null) return; await toggleMuteServer(server, duration); }
  async function handleServerSettingsClick(server) {
    if (busy) return; const newState = await openServerSettingsModal(server); if (!newState || busy) return; busy = true; statusEl.textContent = `💾 Saving…`;
    const settings = { muted: newState.muted, mute_config: newState.muted ? { end_time: newState.muteDuration > 0 ? new Date(Date.now() + newState.muteDuration * 1000).toISOString() : null, selected_time_window: newState.muteDuration } : null, message_notifications: newState.notifications, suppress_everyone: newState.suppressEveryone, suppress_roles: newState.suppressRoles, mobile_push: newState.mobilePush };
    const ok = await updateGuildSettingsAPI(server.id, settings, ({ waitMs, attempt, max }) => statusEl.textContent = `🐢 Rate limited — retry ${attempt}/${max} in ${(waitMs/1000).toFixed(1)}s`); busy = false;
    if (ok) { applyGuildSettingsToServer(server, ok); renderServers(true); updateServerFooter(`✅ Saved`); } else updateServerFooter(`⚠️ Failed`);
  }
  async function leaveOneServer(id, btn, row) {
    if (busy) return; const s = servers.find(x => x.id === id); if (!s) return; busy = true; if (btn) { btn.classList.add('loading'); btn.textContent = '…'; }
    const v = await choiceDialog({ title: `Leave ${s.name}?`, message: `You're about to leave. ${s.owner ? "⚠️ You own this server: Discord won't let you leave it until you transfer ownership or delete it." : ''}<br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: '🚪 Leave', value: 'leave', danger: true }] });
    if (v !== 'leave') { busy = false; if (btn) { btn.classList.remove('loading'); btn.textContent = '🚪 Leave'; } if (box.isConnected) updateServerFooter(); return; }
    
    statusEl.textContent = `🚪 Leaving…`; 
    const res = await leaveGuildAPI(s.id); 
    busy = false; 
    if (!box.isConnected) return;

    if (res.success) { 
      pushHistory({ kind: 'server', id: s.id, name: s.name, iconUrl: serverIconUrl(s), owner: s.owner, wasMuted: s.muted, notifications: s.notifications, leftAt: Date.now(), createdTs: s.created.getTime() }); 
      servers = servers.filter(x => x.id !== id); 
      selectedServers.delete(id); 
      if (row) { 
        row.style.transition = 'opacity .25s, transform .25s, max-height .25s, padding .25s'; 
        row.style.opacity = '0'; 
        row.style.transform = 'translateX(24px)'; 
        row.style.maxHeight = row.offsetHeight + 'px'; 
        requestAnimationFrame(() => { row.style.maxHeight = '0'; row.style.paddingTop = '0'; row.style.paddingBottom = '0'; row.style.borderBottom = 'none'; }); 
        setTimeout(() => { const top = sListEl.scrollTop; renderServers(true); sListEl.scrollTop = top; updateServerFooter(`✅ Left.`); }, 260); 
      } else { 
        renderServers(true); updateServerFooter(`✅ Left.`); 
      }
    } else { 
      if (btn) { btn.classList.remove('loading'); btn.classList.add('err'); btn.textContent = '✕ Failed'; } 
      // Affiche l'erreur exacte (ex: 400 Last member, 403 Missing permission...)
      updateServerFooter(`⚠️ Failed: ${res.message} (${res.status})`); 
    }
  }

  sListEl.addEventListener('click', async e => {
    const row = e.target.closest('.dt-row'); if (!row) return; const id = row.dataset.id;
    if (e.target.closest('.dt-av, .dt-name, .dt-open')) { navigateToGuild(id); return; }
    const muteBtn = e.target.closest('.dt-s-mute'); if (muteBtn) { e.stopPropagation(); const s = servers.find(x => x.id === id); if (s) await handleMuteClick(s); return; }
    const setBtn = e.target.closest('.dt-s-settings'); if (setBtn) { e.stopPropagation(); const s = servers.find(x => x.id === id); if (s) await handleServerSettingsClick(s); return; }
    const rmBtn = e.target.closest('.dt-rm'); if (rmBtn) { e.stopPropagation(); if (rmBtn.classList.contains('loading') || rmBtn.classList.contains('err')) return; if (busy || !confirmTwice(rmBtn)) return; await leaveOneServer(id, rmBtn, row); return; }
    const cb = row.querySelector('.dt-cb'); if (e.target !== cb) cb.checked = !cb.checked; cb.checked ? selectedServers.add(id) : selectedServers.delete(id); row.classList.toggle('sel', cb.checked); updateServerFooter();
  });

  let _sSearchTimer = null; $('dt-s-q').addEventListener('input', () => { clearTimeout(_sSearchTimer); _sSearchTimer = setTimeout(() => { saveCurrentPrefs(); renderServers(); }, 180); });
  $('dt-s-sort').addEventListener('change', () => { updateServerDirLabel(); saveCurrentPrefs(); renderServers(); }); $('dt-s-dir').onclick = () => { sortDirServer = sortDirServer === 'desc' ? 'asc' : 'desc'; updateServerDirLabel(); saveCurrentPrefs(); renderServers(); };
  $('dt-s-selall').onchange = e => { if (e.target.checked) visibleServers.forEach(s => selectedServers.add(s.id)); else visibleServers.forEach(s => selectedServers.delete(s.id)); renderServers(); };
  box.querySelectorAll('#dt-s-chips .dt-chip').forEach(chip => { chip.onclick = () => { box.querySelectorAll('#dt-s-chips .dt-chip').forEach(c => c.classList.remove('active')); chip.classList.add('active'); activeChipServer = chip.dataset.chip; saveCurrentPrefs(); renderServers(); }; });
  // ⚙️ Settings en masse (modifie tous les serveurs sélectionnés)
  $('dt-s-bulk-settings').onclick = async () => {
    if (busy || selectedServers.size === 0) return;
    const targets = servers.filter(s => selectedServers.has(s.id));
    const n = targets.length;
    
    // On crée un faux serveur avec les valeurs par défaut pour ouvrir la modale
    const dummyServer = { 
      name: `${n} selected server${n > 1 ? 's' : ''}`, 
      created: new Date(), 
      muted: false, mutedUntil: null, 
      notifications: 0, 
      suppressEveryone: false, 
      suppressRoles: false, 
      mobilePush: true 
    };
    
    const newState = await openServerSettingsModal(dummyServer);
    if (!newState) return;
    
    busy = true;
    delBtn.disabled = true;
    $('dt-s-mute-all').disabled = true;
    $('dt-s-unmute-all').disabled = true;
    $('dt-s-bulk-settings').disabled = true;
    
    let ok = 0, err = 0;
    
    for (const s of targets) {
      if (isDead()) break;
      statusEl.textContent = `⚙️ Saving settings for ${s.name} (${ok + err + 1}/${n})…`;
      
      const settings = {
        muted: newState.muted,
        mute_config: newState.muted ? {
          end_time: newState.muteDuration > 0 ? new Date(Date.now() + newState.muteDuration * 1000).toISOString() : null,
          selected_time_window: newState.muteDuration,
        } : null,
        message_notifications: newState.notifications,
        suppress_everyone: newState.suppressEveryone,
        suppress_roles: newState.suppressRoles,
        mobile_push: newState.mobilePush,
      };
      
      const success = await updateGuildSettingsAPI(s.id, settings, ({ waitMs, attempt, max }) => {
        statusEl.textContent = `🐢 Rate limited on ${s.name} — retry ${attempt}/${max} in ${(waitMs/1000).toFixed(1)}s…`;
      });
      
      if (success) {
        applyGuildSettingsToServer(s, success);
        ok++;
      } else err++;
      
      await sleep(300);
    }
    
    busy = false;
    if (!box.isConnected) return;
    
    renderServers(true);
    updateServerFooter(`⚙️ Settings done — ${ok}/${n} ok${err ? ` · ⚠️ ${err} err` : ''}`);
  };

  $('dt-s-mute-all').onclick = () => bulkMuteServers(true); $('dt-s-unmute-all').onclick = () => bulkMuteServers(false);

  // 🔄 Rescan manuel des settings serveurs (invalide le cache et relance)
  $('dt-s-rescan').onclick = async () => {
    if (busy || _sSettingsLoading) return;
    busy = true;
    const btn = $('dt-s-rescan');
    btn.disabled = true;
    btn.textContent = '…';

    // Invalider le cache
    Object.keys(guildSettingsCache).forEach(k => delete guildSettingsCache[k]);
    saveGuildSettingsCache();

    _sSettingsLoading = true;
    _sSettingsDone = 0;
    _sSettingsErr = 0;
    _sSettingsTotal = servers.length;
    renderServersProgress();

    let _updateScheduled = false;
    const scheduleUI = () => {
      if (_updateScheduled) return;
      _updateScheduled = true;
      requestAnimationFrame(() => {
        _updateScheduled = false;
        if (_sSettingsFill) _sSettingsFill.style.width = `${Math.round((_sSettingsDone / _sSettingsTotal) * 100)}%`;
        if (_sSettingsText) {
          const errTxt = _sSettingsErr > 0 ? ` · ⚠️ ${_sSettingsErr} err` : '';
          _sSettingsText.textContent = `${_sSettingsDone} / ${_sSettingsTotal}${errTxt}`;
        }
      });
    };

    try {
      await pMap(servers, async (srv) => {
        if (isDead()) return;
        const data = await readGuildSettings(srv.id);
        if (data) applyGuildSettingsToServer(srv, data);
        else _sSettingsErr++;
        _sSettingsDone++;
        scheduleUI();
        await sleep(1000);
      }, 2);
    } finally {
      _sSettingsLoading = false;
      busy = false;
      btn.disabled = false;
      btn.textContent = '🔄 Rescan';
    }

    if (box.isConnected) {
      const top = sListEl.scrollTop;
      renderServers(true);
      sListEl.scrollTop = top;
    }
    const okCount = _sSettingsDone - _sSettingsErr;
    updateServerFooter(`✅ Rescan done — ${okCount}/${_sSettingsTotal} OK${_sSettingsErr ? ` · ⚠️ ${_sSettingsErr} err` : ''}`);
  };

  const serverTargets = targets => targetsHtml(targets.map(s => s.name), targets.length - visibleServers.filter(s => selectedServers.has(s.id)).length);
  async function bulkMuteServers(mute) {
    if (busy || selectedServers.size === 0) return;
    const targets = servers.filter(s => selectedServers.has(s.id));
    const n = targets.length;
    const v = await choiceDialog({ title: mute ? `🔕 Mute ${n} server${n > 1 ? 's' : ''}?` : `🔔 Unmute ${n} server${n > 1 ? 's' : ''}?`, message: (mute ? `Selected will be muted <b>forever</b>.` : `Selected will be unmuted.`) + serverTargets(targets), choices: [{ label: 'Cancel', value: null }, { label: mute ? '🔕 Mute' : '🔔 Unmute', value: 'go', danger: mute }] });
    if (v !== 'go') return;
    busy = true; delBtn.disabled = true; $('dt-s-mute-all').disabled = true; $('dt-s-unmute-all').disabled = true; $('dt-s-bulk-settings').disabled = true;
    let ok = 0, err = 0;
    
    try {
      for (const s of targets) {
        if (isDead()) break;
        statusEl.textContent = `${mute ? '🔕 Muting' : '🔔 Unmuting'} ${s.name} (${ok + err + 1}/${n})…`;
        const settings = mute ? { muted: true, mute_config: { end_time: null, selected_time_window: -1 } } : { muted: false };
        
        const success = await updateGuildSettingsAPI(s.id, settings, ({ waitMs, attempt, max }) => {
          statusEl.textContent = `🐢 Rate limited on ${s.name} — retry ${attempt}/${max} in ${(waitMs/1000).toFixed(1)}s…`;
        });
        
        if (success) { applyGuildSettingsToServer(s, success); ok++; } else err++;
        await sleep(300);
      }
    } finally {
      busy = false;
      if (!box.isConnected) return;
      renderServers(true);
      updateServerFooter(`${mute ? '🔕 Mute' : '🔔 Unmute'} done — ${ok}/${n} ok${err ? ` · ⚠️ ${err} err` : ''}`);
    }
  }

  async function bulkLeaveServers() {
    if (busy || selectedServers.size === 0) return;
    const targets = servers.filter(s => selectedServers.has(s.id));
    const n = targets.length;
    const ownedSel = targets.filter(s => s.owner).length;
    const v = await choiceDialog({ title: `Leave ${n} server${n > 1 ? 's' : ''}?`, message: `You're about to leave:${serverTargets(targets)}${ownedSel ? `<br><br>👑 ${ownedSel} owned server${ownedSel > 1 ? 's' : ''} will be skipped (Discord doesn't let owners leave).` : ''}<br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: '🚪 Leave all', value: 'go', danger: true }] });
    if (v !== 'go') return;
    busy = true; delBtn.disabled = true; $('dt-s-mute-all').disabled = true; $('dt-s-unmute-all').disabled = true;
    const progress = createProgressOverlay('server'); progress.setGlobal(0, n, '', 0);
    let left = 0, err = 0, cancelledMidway = false;
    for (const s of targets) {
      if (progress.isCancelled() || !box.isConnected) { cancelledMidway = true; break; }
      progress.setGlobal(left, n, s.name, err);
      
      const res = await leaveGuildAPI(s.id, ({ waitMs, attempt, max }) => progress.setRateLimit(waitMs, attempt, max), progress.isCancelled); progress.clearRateLimit();
      
      if (res.success) { 
        left++; 
        pushHistory({ kind: 'server', id: s.id, name: s.name, iconUrl: serverIconUrl(s), owner: s.owner, wasMuted: s.muted, notifications: s.notifications, leftAt: Date.now(), createdTs: s.created.getTime() }); 
        servers = servers.filter(x => x.id !== s.id); 
        selectedServers.delete(s.id); 
      } else if (!progress.isCancelled()) { 
        err++; 
        console.warn(`Could not leave ${s.name}:`, res.message);
      }
      progress.setGlobal(left, n, '', err); await sleep(600 + Math.random() * 200);
    }
    const wasCancelled = progress.isCancelled() || cancelledMidway; progress.finish(left, n, err, wasCancelled); busy = false; if (!box.isConnected) return;
    renderServers(true); updateServerFooter(`${wasCancelled ? cancelWord() : '✅ Done'} — ${left} left${err ? ` · ⚠️ ${err} err` : ''}`);
  }

  // ════════════════════════════════════════════════════════
  //  ACTION ENGINE (shared by the All tab and the block buttons)
  // ════════════════════════════════════════════════════════
  // Every person / conversation / server becomes an "entry" with a kind:
  // friend · dm (non-friend DM) · incoming · outgoing (requests) · blocked · group · server
  const ACTIONS = {
    clean:    { icon: '🧹', label: 'Clean + close DM', kinds: ['friend', 'dm', 'blocked', 'group'], need: e => e.kind !== 'blocked' || !!e.channelId, danger: true, arm: true, mode: 'clean', done: 'cleaned' },
    close:    { icon: '✕',  label: 'Close DM', kinds: ['dm', 'blocked'], need: e => !!e.channelId, arm: true, mode: 'action', done: 'closed' },
    accept:   { icon: '✓',  label: 'Accept request', kinds: ['incoming'], ok: true, mode: 'action', done: 'accepted' },
    ignore:   { icon: '✕',  label: 'Ignore request', kinds: ['incoming'], danger: true, arm: true, mode: 'action', done: 'ignored' },
    cancel:   { icon: '↩',  label: 'Cancel request', kinds: ['outgoing'], danger: true, arm: true, mode: 'action', done: 'cancelled' },
    unfriend: { icon: '👋', label: 'Unfriend', kinds: ['friend'], danger: true, cleanable: true, mode: 'remove', done: 'removed' },
    block:    { icon: '🚫', label: 'Block', kinds: ['friend', 'dm', 'incoming', 'outgoing'], danger: true, cleanable: true, mode: 'block', done: 'blocked' },
    unblock:  { icon: '🔓', label: 'Unblock', kinds: ['blocked'], arm: true, mode: 'action', done: 'unblocked' },
    leave:    { icon: '🚪', label: 'Leave', kinds: ['group', 'server'], danger: true, arm: true, mode: 'leaveAny', done: 'left' },
  };
  const ROW_ACTIONS = { friend: ['clean', 'unfriend', 'block'], dm: ['clean', 'close', 'block'], incoming: ['accept', 'ignore', 'block'], outgoing: ['cancel', 'block'], blocked: ['clean', 'close', 'unblock'], group: ['clean', 'leave'], server: ['leave'] };
  const supports = (e, act) => { const a = ACTIONS[act]; return !!a && a.kinds.includes(e.kind) && (!a.need || a.need(e)); };
  const KIND_META = {
    friend:   { icon: '👤', label: 'Friend',   color: '#23a55a' },
    dm:       { icon: '💬', label: 'DM',       color: '#5865f2' },
    incoming: { icon: '📥', label: 'Request',  color: '#faa61a' },
    outgoing: { icon: '📤', label: 'Sent',     color: '#faa61a' },
    blocked:  { icon: '🚫', label: 'Blocked',  color: '#da373c' },
    group:    { icon: '👥', label: 'Group',    color: '#8891ff' },
    server:   { icon: '🌐', label: 'Server',   color: '#00a8fc' },
  };
  const KIND_ORDER = { friend: 0, incoming: 1, outgoing: 2, dm: 3, blocked: 4, group: 5, server: 6 };

  function buildAllEntries() {
    const out = [], bIds = new Set(blocked.map(b => b.id)), pIds = new Set(pending.map(p => p.id));
    const userEntry = (kind, x, extra = {}) => ({ key: `${kind}:${x.id}`, kind, id: x.id, user: x.user, name: displayName(x.user), search: `${x.user.username} ${x.user.global_name ?? ''} ${x.id}`, created: x.created, ...extra });
    for (const f of friends) out.push(userEntry('friend', f, { since: f.since, last: dmLastByUserId.get(f.id) || null, channelId: dmChannelByUserId.get(f.id) || null, ref: f }));
    for (const p of pending) out.push(userEntry(p.incoming ? 'incoming' : 'outgoing', p, { since: p.since, last: p.since, channelId: dmChannelByUserId.get(p.id) || null, ref: p }));
    for (const b of blocked) out.push(userEntry('blocked', b, { since: b.since, last: dmLastByUserId.get(b.id) || b.since, channelId: dmChannelByUserId.get(b.id) || null, ref: b }));
    for (const n of notFriends) if (!bIds.has(n.id) && !pIds.has(n.id) && !friendIds.has(n.id)) out.push(userEntry('dm', n, { since: n.last, last: n.last, channelId: n.channelId, ref: n }));
    for (const g of groups) out.push({ key: `group:${g.id}`, kind: 'group', id: g.id, name: g.name, search: `${g.name} ${g.members} ${g.id}`, created: g.created, since: g.created, last: g.last, channelId: g.id, ref: g });
    for (const s of servers) out.push({ key: `server:${s.id}`, kind: 'server', id: s.id, name: s.name, search: `${s.name} ${s.id}`, created: s.created, since: s.created, last: null, ref: s });
    return out;
  }
  const entryForUser = id => { const all = buildAllEntries(); return all.find(e => e.id === id && e.kind === 'blocked') || all.find(e => e.id === id && e.user) || null; };
  const dropRel = id => { friends = friends.filter(x => x.id !== id); friendIds.delete(id); pending = pending.filter(x => x.id !== id); blocked = blocked.filter(x => x.id !== id); selectedFriends.delete(id); };
  const dropDM = id => { notFriends = notFriends.filter(x => x.id !== id); selectedNotFriends.delete(id); dmChannelByUserId.delete(id); tempChannels.delete(id); };
  const subProgress = (progress, name) => progress && ({ setMode: m => progress.setMode(m), update: (done, total, _n, err) => progress.setCleanProgress(done, total, name, err), setRateLimit: (w, a, m) => progress.setRateLimit(w, a, m), clearRateLimit: () => progress.clearRateLimit(), isCancelled: () => progress.isCancelled() });

  // Runs one action on one entry. Never touches the UI except through `progress`.
  async function execAction(e, act, { progress = null, clean = false } = {}) {
    const res = { ok: false, deleted: 0, cleanTotal: 0, cleanErrors: 0, cancelled: false, msg: '' };
    const onWait = progress ? ({ waitMs, attempt, max }) => progress.setRateLimit(waitMs, attempt, max) : ({ waitMs, attempt, max }) => { statusEl.textContent = `🐢 Rate limited, retry ${attempt}/${max} in ${(waitMs / 1000).toFixed(1)}s`; };
    const isStopped = progress ? () => progress.isCancelled() : undefined;
    const openCh = () => (e.kind === 'group' ? e.id : (dmChannelByUserId.get(e.id) || e.channelId || null));
    const hist = extra => pushHistory({ id: e.id, name: e.user ? null : e.name, username: e.user?.username || null, global_name: e.user?.global_name || null, avatarUrl: e.user ? avatarUrl(e.user) : (e.kind === 'group' ? iconUrl(e.ref) : null), at: Date.now(), dmDeleted: res.deleted, ...extra });

    // 1) Optional message wipe (always before the relationship change: once blocked / left you can't delete anymore)
    if (clean || act === 'clean') {
      let ch = openCh();
      if (!ch && e.user) ch = await resolveDMChannel(e.id, true);
      const r = ch ? await cleanChannelMessages({ id: ch }, progress, e.name, { blockedUserId: e.kind === 'blocked' ? e.id : null }) : { deleted: 0, total: 0, errors: 1, unread: true, messageErrors: 0, reactionErrors: 0, cancelled: isDead() };
      res.deleted = r.deleted || 0; res.cleanTotal = r.total || 0; res.cleanErrors = r.errors || 0; res.reactions = r.reactions || 0;
      if (r.keptReactions) res.msg = `${r.keptReactions} reaction${r.keptReactions > 1 ? 's' : ''} kept`;
      if (r.reblockFailed) { blocked = blocked.filter(b => b.id !== e.id); res.msg = 'could not block them again, do it manually'; res.cancelled = !!r.cancelled; await cleanupTempChannels(); return res; }
      if (r.cancelled || r.errors) {
        // Messages are left: stop here. Blocking, unfriending or leaving now would put them out of reach.
        res.cancelled = !!r.cancelled; if (!r.cancelled) res.msg = cleanErrorText(r) + (act === 'clean' ? '' : ', nothing else was changed');
        if (res.deleted) hist({ kind: 'clean', target: e.kind });
        await cleanupTempChannels(); return res;
      }
      if (e.kind === 'dm') { e.ref.count = 0; e.ref.scanError = false; }
      if (act === 'clean') {
        let dmClosed = false;
        if (ch && e.kind !== 'group') { dmClosed = await closeDMChannel(ch); if (dmClosed) dropDM(e.id); else res.msg = [res.msg, 'DM not closed'].filter(Boolean).join(', '); }
        await cleanupTempChannels(); res.ok = true; hist({ kind: 'clean', target: e.kind, dmClosed }); return res;
      }
    }

    // 2) The action itself
    switch (act) {
      case 'close': {
        res.ok = await closeDMChannel(openCh());
        if (res.ok) { hist({ kind: 'notfriend', removedAt: Date.now(), dmClosed: true }); dropDM(e.id); }
        break;
      }
      case 'unfriend': {
        res.ok = await removeFriendAPI(e.id, onWait, isStopped);
        if (res.ok) { const ch = openCh(); const closed = ch ? await closeDMChannel(ch) : false; if (closed) dropDM(e.id); hist({ kind: 'friend', removedAt: Date.now(), cleaned: res.deleted > 0, dmClosed: closed, friendSince: e.since ? e.since.getTime() : null }); dropRel(e.id); }
        break;
      }
      case 'block': {
        res.ok = await blockUserAPI(e.id, onWait, isStopped);
        if (res.ok) {
          const ch = openCh(); const closed = ch ? await closeDMChannel(ch) : false; if (closed) dropDM(e.id);
          hist({ kind: 'block', was: e.kind, dmClosed: closed });
          dropRel(e.id); blocked.unshift({ id: e.id, user: e.user, since: new Date(), created: createdAt(e.id) });
        }
        break;
      }
      case 'unblock': {
        res.ok = await removeFriendAPI(e.id, onWait, isStopped);
        if (res.ok) { hist({ kind: 'unblock' }); dropRel(e.id); }
        break;
      }
      case 'accept': {
        res.ok = await acceptRequestAPI(e.id, onWait, isStopped);
        if (res.ok) { hist({ kind: 'request', result: 'accepted' }); dropRel(e.id); friends.unshift({ id: e.id, user: e.user, since: new Date(), created: createdAt(e.id) }); friendIds.add(e.id); notFriends = notFriends.filter(n => n.id !== e.id); }
        break;
      }
      case 'ignore': case 'cancel': {
        res.ok = await removeFriendAPI(e.id, onWait, isStopped);
        if (res.ok) { hist({ kind: 'request', result: act === 'ignore' ? 'ignored' : 'cancelled', incoming: act === 'ignore' }); dropRel(e.id); }
        break;
      }
      case 'leave': {
        if (e.kind === 'group') {
          const silent = silentCb.checked; res.ok = await leaveGroupAPI(e.ref, silent, onWait, isStopped);
          if (res.ok) { logLeftGroup(e.ref, { deleted: res.deleted, silent }); groups = groups.filter(x => x.id !== e.id); selectedGroups.delete(e.id); }
        } else {
          const r = await leaveGuildAPI(e.id, onWait, isStopped); res.ok = r.success; if (!r.success) res.msg = `${r.message} (${r.status})`;
          if (res.ok) { const s = e.ref; pushHistory({ kind: 'server', id: s.id, name: s.name, iconUrl: serverIconUrl(s), owner: s.owner, wasMuted: s.muted, notifications: s.notifications, leftAt: Date.now(), createdTs: s.created.getTime() }); servers = servers.filter(x => x.id !== e.id); selectedServers.delete(e.id); }
        }
        break;
      }
    }
    if (!res.ok && !res.msg) res.msg = 'request failed';
    return res;
  }

  // Refresh every counter + the visible list after any change
  function refreshAfterChange(msg) {
    $('dt-fcount').textContent = friends.length; $('dt-gcount').textContent = groups.length; $('dt-ncount').textContent = notFriends.length; $('dt-scount').textContent = servers.length;
    $('dt-acount').textContent = buildAllEntries().length;
    const keep = el => { const t = el.scrollTop; return () => { el.scrollTop = t; }; };
    if (activeTab === 'all') { const r = keep(aListEl); renderAll(true); r(); updateAllFooter(msg); }
    else if (activeTab === 'friends') { const r = keep(fListEl); renderFriends(true); r(); updateFriendFooter(msg); }
    else if (activeTab === 'notfriends') { const r = keep(nListEl); renderNotFriends(true); r(); updateNotFriendsFooter(msg); }
    else if (activeTab === 'groups') { const r = keep(gListEl); renderGroups(); r(); updateGroupFooter(msg); }
    else if (activeTab === 'servers') { const r = keep(sListEl); renderServers(true); r(); updateServerFooter(msg); }
  }

  async function askCleanFirst({ act, title, n, channelId, targets = '' }) {
    let hint = '';
    if (channelId) { statusEl.textContent = '🔍 Checking messages…'; const c = await quickCountMyMessages(channelId); hint = c > 0 ? `<b style="color:#fff">${c}${c >= 100 ? '+' : ''}</b> recent message(s) from you in the DM.` : `No message from you in the latest 100.`; }
    else if (n === 1) hint = `No open DM (old messages may still exist, cleaning will check).`;
    const verb = ACTIONS[act].label;
    const extra = act === 'block' ? `<br><span style="color:#949ba4;font-size:12px">Blocking also removes the friendship / request, and they can't DM you anymore. You can unblock later from the All tab.</span>` : '';
    return await choiceDialog({ title, message: `${hint}${targets}${extra}<br><br>Delete <b style="color:#fff">your messages + your reactions</b> first? It has to be done <i>before</i>, after that the DM is closed.<br><br><span style="color:#faa61a">⚠️ Message deletion cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: `${ACTIONS[act].icon} ${verb} only`, value: 'plain', danger: act !== 'unblock' }, { label: `🧹 Clean DMs + ${verb.toLowerCase()}`, value: 'clean', danger: true }] });
  }

  // One entry, triggered from a row button
  async function singleAction(e, act, btn) {
    if (busy || !supports(e, act)) return;
    let clean = false;
    if (ACTIONS[act].cleanable) {
      busy = true; if (btn) btn.classList.add('loading');
      const v = await askCleanFirst({ act, title: `${ACTIONS[act].icon} ${ACTIONS[act].label} ${e.name}?`, n: 1, channelId: e.channelId || dmChannelByUserId.get(e.id) });
      busy = false; if (btn?.isConnected) btn.classList.remove('loading');
      if (!v) { refreshAfterChange(); return; } clean = v === 'clean';
    }
    busy = true; if (btn) { btn.classList.add('loading'); btn.textContent = '…'; }
    statusEl.textContent = `${ACTIONS[act].icon} ${ACTIONS[act].label}: ${e.name}…`;
    const progress = (clean || act === 'clean') ? createProgressOverlay('clean') : null;
    let res; try { res = await execAction(e, act, { progress, clean }); } catch (x) { res = { ok: false, msg: x.message, deleted: 0, cancelled: !!x.stopped }; }
    if (progress) { if (!res.cleanTotal && !res.cancelled) progress.remove(); else progress.finish(res.deleted, res.cleanTotal, res.cleanErrors, res.cancelled); }
    busy = false; if (res.ok) selectedAll.delete(e.key);
    if (!box.isConnected) return;
    refreshAfterChange(res.cancelled || authLost ? cancelWord() : res.ok ? `✅ ${e.name} ${ACTIONS[act].done}${res.deleted ? ` · 🧹 ${res.deleted} msg` : ''}${res.reactions ? ` · 💔 ${res.reactions} reactions` : ''}${res.msg ? ` · ⚠️ ${res.msg}` : ''}` : `⚠️ ${e.name}: ${res.msg}`);
  }

  // Many entries, same action
  async function runBulkAction(act, entries, { clean = false } = {}) {
    const n = entries.length; if (!n) return; const a = ACTIONS[act];
    busy = true; delBtn.disabled = true; blockSelBtn.disabled = true;
    const progress = createProgressOverlay(a.mode); progress.setGlobal(0, n, '', 0);
    let ok = 0, err = 0, msgs = 0, cancelled = false;
    for (const e of entries) {
      if (progress.isCancelled() || !box.isConnected) { cancelled = true; break; }
      progress.setMode(a.mode); progress.setGlobal(ok, n, e.name, err);
      let res; try { res = await execAction(e, act, { progress: subProgress(progress, e.name), clean }); } catch (x) { res = { ok: false, msg: x.message, cancelled: !!x.stopped }; }
      progress.setCleanProgress(0, 0, '', 0); progress.clearRateLimit();
      msgs += res.deleted || 0;
      if (res.cancelled || (!res.ok && isDead())) { cancelled = true; break; }
      if (res.ok) { ok++; selectedAll.delete(e.key); } else { err++; console.warn(`⚠️ ${a.label} failed for ${e.name}:`, res.msg); }
      progress.setMode(a.mode); progress.setGlobal(ok, n, '', err);
      await sleep((act === 'clean' ? 300 : 800) + Math.random() * 400);
    }
    await cleanupTempChannels();
    cancelled = cancelled || progress.isCancelled(); progress.setMode(a.mode); progress.finish(ok, n, err, cancelled); busy = false;
    if (!box.isConnected) return;
    refreshAfterChange(`${cancelled ? cancelWord() : '✅ Done'} · ${ok}/${n} ${a.done}${err ? ` · ⚠️ ${err} err` : ''}${msgs ? ` · 🧹 ${msgs} msg` : ''}`);
  }

  // Confirmation dialogs + bulk run
  async function bulkActionFlow(act, targets) {
    const a = ACTIONS[act], n = targets.length; if (!n || busy) return;
    const shown = new Set(activeTab === 'all' ? visibleAll.map(e => e.key) : (activeTab === 'friends' ? visibleFriends : visibleNotFriends).map(x => x.id));
    const list = targetsHtml(targets.map(t => t.name), targets.filter(t => !shown.has(activeTab === 'all' ? t.key : t.id)).length);
    let clean = false;
    if (a.cleanable) {
      const v = await askCleanFirst({ act, title: `${a.icon} ${a.label} ${n} user${n > 1 ? 's' : ''}?`, n: 0, targets: list });
      if (!v) return; clean = v === 'clean';
    } else {
      const v = await choiceDialog({ title: `${a.icon} ${a.label} · ${n} item${n > 1 ? 's' : ''}?`, message: `${list}${a.danger ? `<br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>` : ''}`, choices: [{ label: 'Cancel', value: null }, { label: `${a.icon} ${a.label}`, value: 'go', danger: !!a.danger }] });
      if (v !== 'go') return;
    }
    await runBulkAction(act, targets, { clean });
  }

  async function bulkAllMenu() {
    const entries = buildAllEntries().filter(e => selectedAll.has(e.key));
    if (!entries.length || busy) return;
    const byKind = {}; entries.forEach(e => { byKind[e.kind] = (byKind[e.kind] || 0) + 1; });
    const summary = Object.entries(byKind).map(([k, c]) => `${KIND_META[k].icon} ${c} ${KIND_META[k].label.toLowerCase()}${c > 1 ? 's' : ''}`).join(' · ');
    const choices = Object.entries(ACTIONS).map(([act, a]) => ({ act, a, c: entries.filter(e => supports(e, act)).length })).filter(x => x.c > 0).map(({ act, a, c }) => ({ label: `${a.icon} ${a.label} (${c})`, value: act, danger: !!a.danger }));
    choices.push({ label: 'Cancel', value: null });
    const act = await choiceDialog({ title: `⚡ ${entries.length} selected`, message: `${summary}<br><br><span style="color:#949ba4;font-size:12px">Pick an action. Only the selected items that support it are affected.</span>`, choices });
    if (!act) return;
    await bulkActionFlow(act, entries.filter(e => supports(e, act)));
  }

  function exportBackup() {
    const u = x => ({ id: x.id, username: x.user?.username, global_name: x.user?.global_name || null });
    const data = { exportedAt: new Date().toISOString(), account: { id: ME.id, username: ME.username },
      friends: friends.map(f => ({ ...u(f), since: f.since ? f.since.toISOString() : null })),
      requests: pending.map(p => ({ ...u(p), direction: p.incoming ? 'incoming' : 'outgoing' })),
      blocked: blocked.map(u), dms: notFriends.map(u),
      groups: groups.map(g => ({ id: g.id, name: g.name, members: g.members })),
      servers: servers.map(s => ({ id: s.id, name: s.name, owner: s.owner })), history };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `discord-backup-${ME.username}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    return data;
  }

  // ════════════════════════════════════════════════════════
  //  ALL TAB
  // ════════════════════════════════════════════════════════
  const selectedAll = new Set(); let visibleAll = [];
  const ALL_CHIPS = { all: () => true, friend: e => e.kind === 'friend', dm: e => e.kind === 'dm', group: e => e.kind === 'group', server: e => e.kind === 'server', pending: e => e.kind === 'incoming' || e.kind === 'outgoing', blocked: e => e.kind === 'blocked' };
  function getVisibleAll(all) {
    const q = $('dt-a-q').value.trim().toLowerCase(), chip = ALL_CHIPS[activeChipAll] || ALL_CHIPS.all;
    const l = all.filter(e => chip(e) && (!q || e.search.toLowerCase().includes(q)));
    const key = $('dt-a-sort').value, m = sortDirAll === 'asc' ? 1 : -1, emptyTs = m === 1 ? Infinity : -Infinity;
    const ts = d => d ? d.getTime() : emptyTs;
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    l.sort((a, b) => {
      if (key === 'name') return m * byName(a, b);
      if (key === 'type') return (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || byName(a, b);
      if (key === 'created') return m * (a.created.getTime() - b.created.getTime());
      return m * (ts(a.last || a.since) - ts(b.last || b.since));
    });
    return l;
  }
  function allSubLine(e) {
    const r = fmtRelative;
    switch (e.kind) {
      case 'friend': return `Friend since ${e.since ? fmtDate(e.since) : 'unknown'} · Last DM ${e.last ? r(e.last) : 'unknown'}`;
      case 'dm': { return `💬 ${countLabel(e.ref)} message(s) from you · Last DM ${e.last ? r(e.last) : 'unknown'}`; }
      case 'incoming': return `Sent you a friend request ${e.since ? r(e.since) : ''}`;
      case 'outgoing': return `You sent a friend request ${e.since ? r(e.since) : ''}`;
      case 'blocked': return `Blocked ${e.since ? r(e.since) : ''}${e.channelId ? ' · DM still open' : ''}`;
      case 'group': return `${e.ref.size} member${e.ref.size > 1 ? 's' : ''} · Last activity ${e.last ? r(e.last) : 'unknown'}`;
      case 'server': { const s = e.ref; return `Created ${fmtDate(s.created)}${s.owner ? ' · 👑 Owner' : ''}${s.muted ? ' · 🔕 Muted' : ''}`; }
    }
    return '';
  }
  const allRowHtml = e => {
    const km = KIND_META[e.kind], sel = selectedAll.has(e.key);
    let av;
    if (e.user) av = avatarWithStatus(e.user, 40);
    else if (e.kind === 'group') av = e.ref.icon ? `<img class="dt-av" loading="lazy" src="${esc(iconUrl(e.ref))}">` : `<div class="dt-av dt-av-ph ${e.ref.solo ? 'solo' : ''}">👥</div>`;
    else av = e.ref.icon ? `<img class="dt-av" loading="lazy" src="${esc(serverIconUrl(e.ref))}">` : `<div class="dt-av dt-av-ph" style="background:linear-gradient(135deg,#5865f2,#4752c4)">${esc((e.name[0] || '?').toUpperCase())}</div>`;
    const extra = e.user ? [isNewAccount(e) ? `<span class="dt-badge" title="New account" style="color:#5865f2;background:#5865f220;border:1px solid #5865f255">🆕</span>` : '', !e.user.avatar ? `<span class="dt-badge" title="No avatar" style="color:#b5bac1;background:#b5bac120;border:1px solid #b5bac155">👻</span>` : ''].join('') : '';
    const openBtn = (e.user || e.kind === 'group' || e.kind === 'server') ? `<button class="dt-ab" data-act="open" title="${e.user ? 'Open DM' : 'Open'}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></button>` : '';
    const btns = (ROW_ACTIONS[e.kind] || []).filter(act => supports(e, act)).map(act => { const a = ACTIONS[act]; return `<button class="dt-ab ${a.danger ? 'danger' : ''} ${a.ok ? 'ok' : ''}" data-act="${act}" title="${esc(act === 'clean' && e.kind === 'group' ? 'Clean my messages (group stays)' : a.label)}${a.arm ? ' (click twice)' : ''}">${a.icon}</button>`; }).join('');
    return `<div class="dt-row ${sel ? 'sel' : ''}" data-key="${esc(e.key)}"><input type="checkbox" class="dt-cb" aria-label="Select ${esc(e.name)}" ${sel ? 'checked' : ''}>${av}<div class="dt-info"><div class="dt-name" title="${e.user ? 'View profile' : 'Open'}">${esc(e.name)}${e.user ? `<span>@${esc(e.user.username)}</span>` : ''}</div><div class="dt-sub">${allSubLine(e)}</div></div><div class="dt-badges">${extra}<span class="dt-kind" style="color:${km.color};background:${km.color}1f;border-color:${km.color}55">${km.icon} ${km.label}</span></div><div class="dt-actions">${openBtn}${btns}</div></div>`;
  };
  function updateAllFooter(msg) {
    const sa = $('dt-a-selall');
    if (sa) { const k = visibleAll.filter(e => selectedAll.has(e.key)).length; sa.checked = visibleAll.length > 0 && k === visibleAll.length; sa.indeterminate = k > 0 && k < visibleAll.length; }
    if (activeTab !== 'all') return;
    delBtn.disabled = busy || selectedAll.size === 0; delBtn.textContent = `⚡ Actions (${selectedAll.size})`;
    if (!msg) statusEl.style.color = '';
    statusEl.textContent = msg ?? `${visibleAll.length} shown · ${selectedAll.size} selected`;
    if (msg) { clearTimeout(window._dt_toast_timer); window._dt_toast_timer = setTimeout(() => { if (!busy && activeTab === 'all') updateAllFooter(); }, 4000); }
  }
  let _lastAllHash = null;
  function renderAll(force = false) {
    const all = buildAllEntries(); const keys = new Set(all.map(e => e.key));
    for (const k of [...selectedAll]) if (!keys.has(k)) selectedAll.delete(k);
    const counts = {}; for (const [c, f] of Object.entries(ALL_CHIPS)) counts[c] = all.filter(f).length;
    box.querySelectorAll('#dt-a-chips .dt-cc').forEach(el => { el.textContent = counts[el.dataset.cc] ?? ''; });
    box.querySelectorAll('#dt-a-chips .dt-chip').forEach(c => c.classList.toggle('active', c.dataset.chip === activeChipAll));
    $('dt-acount').textContent = all.length;
    visibleAll = getVisibleAll(all);
    const hash = visibleAll.map(e => e.key + ':' + (selectedAll.has(e.key) ? 1 : 0)).join(',');
    if (!force && hash === _lastAllHash) { updateAllFooter(); refreshStatusDots(); return; }
    _lastAllHash = hash;
    aListEl.innerHTML = visibleAll.length ? visibleAll.map(allRowHtml).join('') : `<div class="dt-empty">${all.length === 0 ? 'Nothing here 🎉' : 'No matches for your filters.'}</div>`;
    updateAllFooter(); refreshStatusDots();
  }
  function updateAllDirLabel() { const btn = $('dt-a-dir'), key = $('dt-a-sort').value; btn.textContent = sortDirAll === 'asc' ? '↑' : '↓'; btn.style.visibility = key === 'type' ? 'hidden' : ''; btn.title = key === 'name' ? (sortDirAll === 'asc' ? 'A → Z' : 'Z → A') : (sortDirAll === 'asc' ? 'Oldest first' : 'Newest first'); }
  updateAllDirLabel();

  aListEl.addEventListener('click', async ev => {
    const row = ev.target.closest('.dt-row'); if (!row) return;
    const e = buildAllEntries().find(x => x.key === row.dataset.key); if (!e) return;
    const open = () => { if (e.kind === 'server') navigateToGuild(e.id); else if (e.kind === 'group') navigateToChannel(e.id); else if (e.channelId) navigateToChannel(e.channelId); else openDM(e.id); };
    if (ev.target.closest('.dt-av, .dt-av-wrap, .dt-name')) { if (e.user) openProfile(e.id); else open(); return; }
    const btn = ev.target.closest('.dt-ab[data-act]');
    if (btn) {
      ev.stopPropagation(); if (busy || btn.classList.contains('loading')) return;
      const act = btn.dataset.act; if (act === 'open') { open(); return; }
      if (ACTIONS[act].arm && !confirmTwice(btn, '⚠')) return;
      await singleAction(e, act, btn); return;
    }
    const cb = row.querySelector('.dt-cb'); if (ev.target !== cb) cb.checked = !cb.checked;
    cb.checked ? selectedAll.add(e.key) : selectedAll.delete(e.key); row.classList.toggle('sel', cb.checked); updateAllFooter();
  });
  let _aSearchTimer = null; $('dt-a-q').addEventListener('input', () => { clearTimeout(_aSearchTimer); _aSearchTimer = setTimeout(() => renderAll(), 180); });
  $('dt-a-sort').addEventListener('change', () => { updateAllDirLabel(); saveCurrentPrefs(); renderAll(true); });
  $('dt-a-dir').onclick = () => { sortDirAll = sortDirAll === 'desc' ? 'asc' : 'desc'; updateAllDirLabel(); saveCurrentPrefs(); renderAll(true); };
  $('dt-a-selall').onchange = ev => { visibleAll.forEach(e => ev.target.checked ? selectedAll.add(e.key) : selectedAll.delete(e.key)); renderAll(true); };
  $('dt-a-export').onclick = () => { const d = exportBackup(); updateAllFooter(`💾 Exported ${d.friends.length} friends, ${d.blocked.length} blocked, ${d.servers.length} servers`); };
  box.querySelectorAll('#dt-a-chips .dt-chip').forEach(chip => { chip.onclick = () => { activeChipAll = chip.dataset.chip; saveCurrentPrefs(); renderAll(true); }; });

  // ════════════════════════════════════════════════════════
  //  HISTORY TAB
  // ════════════════════════════════════════════════════════
  const NEW_HIST_KINDS = ['block', 'unblock', 'request', 'clean'];
  const newHistoryRowHtml = h => {
    const name = h.name || h.global_name || h.username || h.id, isUser = !!h.username;
    const tags = [];
    if (h.kind === 'block') { tags.push(`<span class="dt-hist-tag friend">🚫 Blocked</span>`); if (h.was === 'friend') tags.push(`<span class="dt-hist-tag orange">👤 was a friend</span>`); else if (h.was === 'incoming' || h.was === 'outgoing') tags.push(`<span class="dt-hist-tag orange">⏳ had a request</span>`); }
    else if (h.kind === 'unblock') tags.push(`<span class="dt-hist-tag green">🔓 Unblocked</span>`);
    else if (h.kind === 'request') tags.push(h.result === 'accepted' ? `<span class="dt-hist-tag green">✓ Request accepted</span>` : `<span class="dt-hist-tag grey">✕ Request ${esc(h.result)}</span>`);
    else if (h.kind === 'clean') tags.push(`<span class="dt-hist-tag">🧹 Messages cleaned</span>`);
    if (h.dmDeleted > 0) tags.push(`<span class="dt-hist-tag green">🧹 ${h.dmDeleted} msg</span>`);
    if (h.dmClosed) tags.push(`<span class="dt-hist-tag">👋 Closed</span>`);
    const av = h.avatarUrl ? `<img class="dt-av" src="${esc(h.avatarUrl)}" style="cursor:${isUser ? 'pointer' : 'default'}" loading="lazy" alt="" onerror="this.style.opacity=.4">` : `<div class="dt-av dt-av-ph" style="cursor:default">👥</div>`;
    const action = { block: 'Blocked', unblock: 'Unblocked', request: 'Request handled', clean: 'Cleaned' }[h.kind];
    const actions = isUser ? `<button class="dt-dm dt-h-view" title="Profile"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></button>` : '';
    return `<div class="dt-row dt-hrow" data-id="${esc(h.id)}" data-kind="${esc(h.kind)}" data-user="${isUser ? 1 : 0}">${av}<div class="dt-info"><div class="dt-name" style="cursor:default;text-decoration:none">${esc(name)}${isUser ? `<span>@${esc(h.username)}</span>` : ''}</div><div class="dt-hist-meta">${tags.join('')}</div><div class="dt-hist-date">${action} ${fmtTsRelative(h.at)} · ${fmtDateTime(h.at)}</div></div><div class="dt-actions">${actions}</div></div>`;
  };
  const historyRowHtml = h => {
    if (NEW_HIST_KINDS.includes(h.kind)) return newHistoryRowHtml(h);
    const isGroup = h.kind === 'group', isNotFriend = h.kind === 'notfriend', isServer = h.kind === 'server';
    const name = isGroup || isServer ? h.name : (h.global_name || h.username);
    const sub = (isGroup || isServer || isNotFriend) ? null : `@${h.username}`;
    const tags = [];
    if (isServer) { tags.push(`<span class="dt-hist-tag server">🌐 Server</span>`); if (h.owner) tags.push(`<span class="dt-hist-tag orange">👑 Owned</span>`); if (h.wasMuted) tags.push(`<span class="dt-hist-tag grey">🔕 Muted</span>`); if (h.notifications === 2) tags.push(`<span class="dt-hist-tag grey">🔕 Nothing</span>`); else if (h.notifications === 1) tags.push(`<span class="dt-hist-tag">📢 Mentions</span>`); }
    else if (isGroup) { tags.push(`<span class="dt-hist-tag group">👥 Group</span>`); if (h.msgDeleted > 0) tags.push(`<span class="dt-hist-tag green">🧹 ${h.msgDeleted} msg</span>`); else tags.push(`<span class="dt-hist-tag grey">Kept</span>`); tags.push(h.silent ? `<span class="dt-hist-tag">🔇 silent</span>` : `<span class="dt-hist-tag orange">🔔 notified</span>`); tags.push(`<span class="dt-hist-tag grey">👥 ${h.size} member${h.size > 1 ? 's' : ''}</span>`); }
    else if (isNotFriend) { if (h.dmDeleted > 0) { tags.push(`<span class="dt-hist-tag notfriend">💬 Not-friend</span>`); tags.push(`<span class="dt-hist-tag green">🧹 ${h.dmDeleted} msg</span>`); if (h.dmClosed) tags.push(`<span class="dt-hist-tag">👋 Closed</span>`); } else { if (h.dmClosed) tags.push(`<span class="dt-hist-tag">👋 Closed</span>`); else tags.push(`<span class="dt-hist-tag notfriend">💬 Not-friend</span>`); } }
    else { tags.push(`<span class="dt-hist-tag friend">👤 Friend</span>`); if (h.dmDeleted > 0) tags.push(`<span class="dt-hist-tag green">🧹 ${h.dmDeleted} msg</span>`); else if (h.cleaned) tags.push(`<span class="dt-hist-tag green">🧹 Cleaned</span>`); else tags.push(`<span class="dt-hist-tag grey">Kept</span>`); if (h.dmClosed) tags.push(`<span class="dt-hist-tag">👋 Closed</span>`); if (h.friendSince) tags.push(`<span class="dt-hist-tag orange" title="${fmtDateTime(h.friendSince)}">📅 ${fmtTsRelative(h.friendSince)}</span>`); }
    const av = (isGroup || isServer) 
      ? (h.iconUrl ? `<img class="dt-av" style="cursor:default" loading="lazy" src="${esc(h.iconUrl)}" onerror="this.style.opacity=.4">` : `<div class="dt-av dt-av-ph ${isGroup && h.solo ? 'solo' : ''}" style="cursor:default">${isServer ? esc(((h.name || '?')[0]).toUpperCase()) : '👥'}</div>`) 
      : `<img class="dt-av" src="${esc(h.avatarUrl)}" style="cursor:default" loading="lazy" alt="">`;
    const ts = h.removedAt || h.leftAt; const action = isServer ? 'Left' : isGroup ? 'Left' : (isNotFriend ? 'Cleaned' : 'Removed');
    const actions = (isGroup || isServer) ? '' : `<button class="dt-dm dt-h-view" title="Profile"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg></button>`;
    return `<div class="dt-row dt-hrow" data-id="${esc(h.id)}" data-kind="${esc(h.kind)}">${av}<div class="dt-info"><div class="dt-name" style="cursor:default;text-decoration:none">${esc(name)}${sub ? `<span>${esc(sub)}</span>` : ''}</div><div class="dt-hist-meta">${tags.join('')}</div><div class="dt-hist-date">${action} ${fmtTsRelative(ts)} · ${fmtDateTime(ts)}</div></div><div class="dt-actions">${actions}</div></div>`;
  };
  function renderHistory() {
    const hq = $('dt-hq').value.trim().toLowerCase(), hf = $('dt-hfilter').value;
    const list = history.filter(h => { if (hf !== 'all' && h.kind !== hf) return false; if (!hq) return true; const name = `${h.name || ''} ${h.username || ''} ${h.global_name || ''}`; return `${name} ${h.id}`.toLowerCase().includes(hq); });
    hListEl.innerHTML = list.length ? list.map(historyRowHtml).join('') : `<div class="dt-empty">${history.length === 0 ? 'No history.' : 'No matches.'}</div>`;
    $('dt-hcount').textContent = history.length;
    const totalMsg = history.reduce((s, h) => s + (h.dmDeleted || h.msgDeleted || 0), 0), friendCount = history.filter(h => h.kind === 'friend').length, groupCount = history.filter(h => h.kind === 'group').length, nfCount = history.filter(h => h.kind === 'notfriend').length, srvCount = history.filter(h => h.kind === 'server').length, blkCount = history.filter(h => h.kind === 'block').length;
    $('dt-hstats').textContent = history.length > 0 ? `${friendCount}👤 · ${groupCount}👥 · ${nfCount}💬 · ${srvCount}🌐 · ${blkCount}🚫 · 🧹 ${totalMsg}` : '';
  }
  hListEl.addEventListener('click', e => { const row = e.target.closest('.dt-row'); if (!row) return; const id = row.dataset.id, kind = row.dataset.kind; if ((kind === 'friend' || kind === 'notfriend' || row.dataset.user === '1') && e.target.closest('.dt-h-view, .dt-av, .dt-name')) openProfile(id); });
  $('dt-hq').addEventListener('input', renderHistory); $('dt-hfilter').addEventListener('change', renderHistory);
  $('dt-hclear').onclick = async () => { if (history.length === 0) return; const v = await choiceDialog({ title: 'Clear history?', message: `Clear <b>${history.length}</b> entries?<br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: '🗑 Clear', value: 'clear', danger: true }] }); if (v === 'clear') { clearHistory(); renderHistory(); } };

  // ════════════════════════════════════════════════════════
  //  BULK ACTIONS (FRIENDS, GROUPS, NOT FRIENDS)
  // ════════════════════════════════════════════════════════
  blockSelBtn.onclick = async () => { if (busy) return; const ids = activeTab === 'friends' ? [...selectedFriends] : activeTab === 'notfriends' ? [...selectedNotFriends] : []; const entries = ids.map(entryForUser).filter(e => e && supports(e, 'block')); if (!entries.length) { refreshAfterChange('ℹ️ Nothing to block (already blocked?)'); return; } await bulkActionFlow('block', entries); };
  delBtn.onclick = async () => { if (busy) return; if (activeTab === 'all') return bulkAllMenu(); if (activeTab === 'friends') return bulkRemoveFriends(); if (activeTab === 'groups') return bulkLeaveGroups(); if (activeTab === 'notfriends') return bulkCleanNotFriends(); if (activeTab === 'servers') return bulkLeaveServers(); };

  async function bulkRemoveFriends() {
    if (!selectedFriends.size) return; const targets = friends.filter(f => selectedFriends.has(f.id)), n = targets.length; const hidden = n - visibleFriends.filter(f => selectedFriends.has(f.id)).length; busy = true; delBtn.disabled = true; blockSelBtn.disabled = true; const checking = createProgressOverlay('action');
    const checkedTargets = []; let totalMsgCount = 0;
    for (const f of targets) { if (checking.isCancelled()) break; checking.setGlobal(checkedTargets.length, n, `🔍 ${displayName(f.user)}`, 0); let channelId = null; try { channelId = await resolveDMChannel(f.id, true); } catch {} let count = 0; if (channelId) count = await quickCountMyMessages(channelId); totalMsgCount += count; checkedTargets.push({ friend: f, msgCount: count, channelId }); }
    const stoppedChecking = checking.isCancelled(); checking.remove(); busy = false; if (!box.isConnected) return; if (stoppedChecking) { await cleanupTempChannels(); updateFriendFooter(cancelWord()); return; }
    const action = await askFriendChoice({ count: n, totalMsgCount, targets: targetsHtml(targets.map(f => displayName(f.user)), hidden) }); if (!action) { await cleanupTempChannels(); updateFriendFooter(); return; }
    const doClean = action === 'clean'; busy = true; delBtn.disabled = true; const progress = createProgressOverlay('remove'); progress.setGlobal(0, n, '', 0);
    let okCount = 0, errCount = 0, dmDeletedTotal = 0, closedCount = 0, skippedDueToCleanErrors = 0, cancelledMidway = false;
    for (const { friend: f, channelId } of checkedTargets) {
      if (progress.isCancelled() || !box.isConnected) { cancelledMidway = true; break; } const fname = displayName(f.user); let dmResult = null;
      if (doClean) { const cleanProgress = { setMode: (m) => progress.setMode(m), update: (done, total, name, err) => progress.setCleanProgress(done, total, fname, err), setRateLimit: (waitMs, attempt, max) => progress.setRateLimit(waitMs, attempt, max), clearRateLimit: () => progress.clearRateLimit(), isCancelled: () => progress.isCancelled() }; try { dmResult = await cleanDMWithFriend(f, cleanProgress); } catch {} progress.setCleanProgress(0, 0, '', 0); }
      if (dmResult?.cancelled) { skippedDueToCleanErrors++; dmDeletedTotal += dmResult.deleted; cancelledMidway = true; break; }
      if (dmResult && dmResult.errors > 0) { const choice = await choiceDialog({ title: `Messages left in the DM`, message: `${esc(fname)}: ${cleanErrorText(dmResult)}. Still remove?`, choices: [{ label: '⏭ Skip', value: 'skip' }, { label: '🗑 Remove anyway', value: 'remove', danger: true }] }); if (choice !== 'remove') { skippedDueToCleanErrors++; dmDeletedTotal += dmResult.deleted; continue; } }
      if (dmResult?.deleted) dmDeletedTotal += dmResult.deleted; progress.setMode('remove'); progress.setGlobal(okCount, n, fname, errCount);
      try { const ok = await removeFriendAPI(f.id, ({ waitMs, attempt, max }) => progress.setRateLimit(waitMs, attempt, max), progress.isCancelled); progress.clearRateLimit(); if (ok) { okCount++; let dmClosed = false; if (channelId) { dmClosed = await closeDMChannel(channelId); if (dmClosed) closedCount++; } pushHistory({ kind: 'friend', id: f.id, username: f.user.username, global_name: f.user.global_name || null, avatarUrl: avatarUrl(f.user), removedAt: Date.now(), cleaned: !!(dmResult?.deleted || dmResult?.total), dmDeleted: dmResult?.deleted || 0, dmClosed, friendSince: f.since ? f.since.getTime() : null }); friends = friends.filter(x => x.id !== f.id); friendIds.delete(f.id); selectedFriends.delete(f.id); dmChannelByUserId.delete(f.id); } else if (!authLost) errCount++; } catch (e) { if (!e.stopped) errCount++; }
      progress.setGlobal(okCount, n, '', errCount); await sleep((errCount > 0 ? 1400 : 900) + Math.random() * 400);
    }
    await cleanupTempChannels();
    progress.finish(okCount, n, errCount, progress.isCancelled() || cancelledMidway); busy = false; if (!box.isConnected) return;
    const top = fListEl.scrollTop; renderFriends(); fListEl.scrollTop = top;
    const bits = [`${okCount} removed`]; if (errCount) bits.push(`${errCount} err`); if (skippedDueToCleanErrors) bits.push(`${skippedDueToCleanErrors} skip`); if (doClean && dmDeletedTotal > 0) bits.push(`🧹 ${dmDeletedTotal} msg`); if (closedCount > 0) bits.push(`👋 ${closedCount} closed`);
    updateFriendFooter(`${progress.isCancelled() || cancelledMidway ? cancelWord() : '✅ Done'} — ${bits.join(', ')}.`);
  }

  async function bulkLeaveGroups() {
    if (!selectedGroups.size) return; const targets = groups.filter(g => selectedGroups.has(g.id)), n = targets.length; busy = true; delBtn.disabled = true;
    const hidden = n - visibleGroups.filter(g => selectedGroups.has(g.id)).length, checking = createProgressOverlay('action');
    let totalMsgCount = 0; for (let i = 0; i < n && !checking.isCancelled(); i++) { checking.setGlobal(i, n, `🔍 ${targets[i].name}`, 0); totalMsgCount += await quickCountMyMessages(targets[i].id); }
    const stoppedChecking = checking.isCancelled(); checking.remove(); busy = false; if (!box.isConnected) return; if (stoppedChecking) { updateGroupFooter(cancelWord()); return; }
    const action = await askGroupChoice({ count: n, totalMsgCount, targets: targetsHtml(targets.map(g => g.name), hidden) }); if (!action) { updateGroupFooter(); return; }
    const doClean = action === 'clean', silent = silentCb.checked; busy = true; delBtn.disabled = true; const progress = createProgressOverlay('leave', silent); progress.setGlobal(0, n, '', 0);
    let left = 0, errors = 0, skipped = 0, msgsDeleted = 0, cancelledMidway = false;
    for (const g of targets) {
      if (progress.isCancelled() || !box.isConnected) { cancelledMidway = true; break; } let res = null;
      if (doClean) { progress.setMode('clean'); progress.setGlobal(left, n, `🔍 ${g.name}`, errors); const cleanProgress = { setMode: (m) => progress.setMode(m), update: (done, total, name, err) => progress.setCleanProgress(done, total, g.name, err), setRateLimit: (waitMs, attempt, max) => progress.setRateLimit(waitMs, attempt, max), clearRateLimit: () => progress.clearRateLimit(), isCancelled: () => progress.isCancelled() }; try { res = await cleanGroupMessages(g, cleanProgress); } catch {} progress.setCleanProgress(0, 0, '', 0); progress.clearRateLimit(); if (res?.cancelled) { skipped++; msgsDeleted += res.deleted; cancelledMidway = true; break; } if (res && res.errors > 0) { const choice = await choiceDialog({ title: `Messages left in the group`, message: `${esc(g.name)}: ${cleanErrorText(res)}. Still leave?`, choices: [{ label: '⏭ Skip', value: 'skip' }, { label: '🚪 Leave anyway', value: 'leave', danger: true }] }); if (choice !== 'leave') { skipped++; msgsDeleted += res.deleted; continue; } } msgsDeleted += res?.deleted ?? 0; }
      progress.setMode('leave'); progress.setGlobal(left, n, g.name, errors); if (await leaveGroupAPI(g, silent, ({ waitMs, attempt, max }) => progress.setRateLimit(waitMs, attempt, max), progress.isCancelled)) { progress.clearRateLimit(); left++; logLeftGroup(g, { deleted: res?.deleted ?? 0, silent }); groups = groups.filter(x => x.id !== g.id); selectedGroups.delete(g.id); } else if (!progress.isCancelled()) errors++;
      progress.setGlobal(left, n, '', errors); await sleep(600 + Math.random() * 200);
    }
    const wasCancelled = progress.isCancelled() || cancelledMidway; progress.setMode('leave'); progress.finish(left, n, errors, wasCancelled); busy = false; if (!box.isConnected) return;
    const top = gListEl.scrollTop; renderGroups(); gListEl.scrollTop = top;
    const bits = [`${left} left`]; if (errors) bits.push(`${errors} err`); if (skipped) bits.push(`${skipped} skip`); if (doClean && msgsDeleted > 0) bits.push(`🧹 ${msgsDeleted} msg`);
    updateGroupFooter(`${wasCancelled ? cancelWord() : '✅ Done'} — ${bits.join(', ')}.`);
  }

  async function bulkCleanNotFriends() {
    if (!selectedNotFriends.size) return; const targets = notFriends.filter(n => selectedNotFriends.has(n.id)), n = targets.length;
    const v = await choiceDialog({ title: `Clean ${n} DM(s)?`, message: `Delete your messages + reactions and <b>close</b> them.${targetsHtml(targets.map(x => displayName(x.user)), n - visibleNotFriends.filter(x => selectedNotFriends.has(x.id)).length)}<br><br><span style="color:#faa61a">⚠️ Cannot be undone.</span>`, choices: [{ label: 'Cancel', value: null }, { label: '🧹 Clean + close', value: 'go', danger: true }] }); if (v !== 'go') return;
    busy = true; delBtn.disabled = true; const progress = createProgressOverlay('clean'); progress.setGlobal(0, n, '', 0);
    let ok = 0, errors = 0, msgsDeleted = 0, closedCount = 0, cancelledMidway = false;
    for (const nf of targets) {
      if (progress.isCancelled() || !box.isConnected) { cancelledMidway = true; break; } const name = displayName(nf.user);
      progress.setMode('clean'); progress.setGlobal(ok, n, `🔍 ${name}`, errors); let res = null;
      const cleanProgress = { setMode: (m) => progress.setMode(m), update: (done, total, n, err) => progress.setCleanProgress(done, total, name, err), setRateLimit: (waitMs, attempt, max) => progress.setRateLimit(waitMs, attempt, max), clearRateLimit: () => progress.clearRateLimit(), isCancelled: () => progress.isCancelled() };
      try { res = await cleanChannelMessages({ id: nf.channelId }, cleanProgress, name); } catch {} progress.setCleanProgress(0, 0, '', 0); progress.clearRateLimit(); msgsDeleted += res?.deleted ?? 0; if (res?.cancelled) { if (res.deleted) logClean(nf, res.deleted); cancelledMidway = true; break; }
      // Incomplete clean or DM that won't close: keep it listed and selected so it can be retried.
      const closed = res && !res.errors ? await closeDMChannel(nf.channelId) : false;
      if (!closed) { if (!progress.isCancelled()) errors++; if (res?.deleted) logClean(nf, res.deleted); console.warn(`${name}: ${res?.errors ? cleanErrorText(res) : 'DM not closed'}`); progress.setGlobal(ok, n, '', errors); await sleep(500 + Math.random() * 200); continue; }
      closedCount++; dmChannelByUserId.delete(nf.id);
      pushHistory({ kind: 'notfriend', id: nf.id, username: nf.user.username, global_name: nf.user.global_name || null, avatarUrl: avatarUrl(nf.user), removedAt: Date.now(), dmDeleted: res?.deleted || 0, dmClosed: closed }); notFriends = notFriends.filter(x => x.id !== nf.id); selectedNotFriends.delete(nf.id); ok++;
      progress.setGlobal(ok, n, '', errors); await sleep(500 + Math.random() * 200);
    }
    const wasCancelled = progress.isCancelled() || cancelledMidway; progress.setMode('clean'); progress.finish(ok, n, errors, wasCancelled); busy = false; if (!box.isConnected) return;
    const top = nListEl.scrollTop; renderNotFriends(); nListEl.scrollTop = top;
    const bits = [`${ok} cleaned`]; if (errors) bits.push(`${errors} err`); if (msgsDeleted) bits.push(`🧹 ${msgsDeleted} msg`); if (closedCount) bits.push(`👋 ${closedCount} closed`);
    updateNotFriendsFooter(`${wasCancelled ? cancelWord() : '✅ Done'} — ${bits.join(', ')}.`);
  }

  // ── Initial render ──────────────────────────────────────
  setLoadingStep('Building the interface', 95); await sleep(60); assertAlive();
  renderAll(true); renderFriends(); renderGroups(); renderServers(); notFriendsScanState = 'idle'; if (activeTab === 'notfriends') renderNotFriendsProgress(); else renderNotFriends(); renderHistory(); applyTab();
  setLoadingStep('Ready!', 100); setTimeout(() => hideLoadingModal(), 450); setTimeout(() => { if (box.isConnected) scanAllNotFriends(); }, 300);

  // 🔄 Background fetch — workers parallèles (4), progress comme Not Friends
  (async () => {
    const missing = servers.filter(s => !guildSettingsCache[s.id]).map(s => s.id);
    if (missing.length === 0) {
      console.log(`✅ Guild settings depuis cache (${servers.length} serveurs)`);
      return;
    }
    console.log(`🔄 Scan guild settings: ${missing.length}/${servers.length} serveurs…`);

    _sSettingsLoading = true;
    _sSettingsDone = 0;
    _sSettingsErr = 0;
    _sSettingsTotal = missing.length;
    if (activeTab === 'servers') renderServersProgress();

    let _updateScheduled = false;
    const scheduleUI = () => {
      if (_updateScheduled || activeTab !== 'servers') return;
      _updateScheduled = true;
      requestAnimationFrame(() => {
        _updateScheduled = false;
        if (_sSettingsFill) _sSettingsFill.style.width = `${Math.round((_sSettingsDone / _sSettingsTotal) * 100)}%`;
        if (_sSettingsText) {
          const errTxt = _sSettingsErr > 0 ? ` · ⚠️ ${_sSettingsErr} err` : '';
          _sSettingsText.textContent = `${_sSettingsDone} / ${_sSettingsTotal}${errTxt}`;
        }
      });
    };

    try {
      // 4 workers × 200ms = ~20 req/s max, apiFetch gère les 429
      await pMap(missing, async (gid) => {
        if (isDead()) return;
        const data = await readGuildSettings(gid);
        if (data) {
          const srv = servers.find(s => s.id === gid);
          if (srv) applyGuildSettingsToServer(srv, data);
        } else {
          _sSettingsErr++;
        }
        _sSettingsDone++;
        scheduleUI();
        await sleep(1000);
      }, 2);
    } finally {
      _sSettingsLoading = false;
    }

    const okCount = _sSettingsDone - _sSettingsErr;
    console.log(`✅ Guild settings: ${okCount}/${_sSettingsTotal} OK${_sSettingsErr ? ` · ${_sSettingsErr} KO` : ''}`);

    if (box.isConnected && activeTab === 'servers') {
      const top = sListEl.scrollTop;
      renderServers(true);
      sListEl.scrollTop = top;
    }
  })();

  console.log('%c✅ Discord Tools v1.6.1 ready · fast wipe + reactions + auto-close DMs', 'color:green;font-weight:bold;font-size:16px');
};

// Entry point: a failed start is reported and leaves nothing on the page.
window.__dt_start = () => {
  const run = window.__dt_run(), own = window.__dt_dispose;
  return run.catch(e => {
    if (window.__dt_dispose !== own) return; // closed or replaced by a newer paste while loading
    console.error('❌', e.message);
    const veil = document.getElementById('__dt_loading');
    own();
    if (!veil) return;
    veil.querySelector('#__dt_loading_status').textContent = `❌ ${e.message}. Click to close.`;
    veil.onclick = () => veil.remove();
    document.body.append(veil);
  });
};

// Auto-run on first load
window.__dt_start();
