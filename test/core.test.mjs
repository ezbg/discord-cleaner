// Run with: node --test
// Loads the "network core" region straight from discord-tools.js and runs it against a fake API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../discord-tools.js', import.meta.url), 'utf8');
const core = source.match(/\/\/ #region network core[^\n]*\n([\s\S]*?)\/\/ #endregion network core/)[1];
const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

// Virtual clock: long waits cost nothing, parallel waits overlap as they should.
function virtualClock() {
  const clock = { now: 1e6, timers: [] }; let ticking = false;
  const tick = () => {
    if (!clock.timers.length) { ticking = false; return; }
    clock.timers.sort((a, b) => a.at - b.at); const t = clock.timers.shift(); clock.now = Math.max(clock.now, t.at); t.done(); setImmediate(tick);
  };
  clock.sleep = ms => new Promise(done => { clock.timers.push({ at: clock.now + ms, done }); if (!ticking) { ticking = true; setImmediate(tick); } });
  return clock;
}
function load(api, { choice = null } = {}) {
  const clock = virtualClock(), log = [], asked = [];
  const fetch = async (url, o = {}) => {
    const e = { method: o.method || 'GET', path: url.replace('https://discord.com/api/v10', ''), t: clock.now }; log.push(e);
    await clock.sleep(20); if (o.signal?.aborted) throw new DOMException('x', 'AbortError');
    return api(e, log);
  };
  const lib = new Function('fetch', 'sleep', 'Date', 'choiceDialog', 'esc', 'console', `
    let disposed = false, authLost = false; const abort = new AbortController();
    const isDead = () => disposed || authLost, stopError = () => Object.assign(new Error('Stopped'), { stopped: true });
    const BASE = 'https://discord.com/api/v10', HEADS = {}, TOKEN = 't', ME = { id: 'me' };
    const removeFriendAPI = async (id, w, s) => (await apiFetch(BASE + '/rel/' + id, { method: 'DELETE' }, w, s)).ok;
    const blockUserAPI = async (id, w, s, force) => (await apiFetch(BASE + '/rel/' + id, { method: 'PUT', force }, w, s)).ok;
    ${core}
    return { apiFetch, cleanChannelMessages, cleanErrorText, retryAfterMs, close: () => { disposed = true; abort.abort(); }, authLost: () => authLost };`)(
    fetch, clock.sleep, { now: () => clock.now }, async d => { asked.push(d); return choice; }, String, { warn() {} });
  return { clock, log, asked, ...lib, clean: (progress = null, opts) => lib.cleanChannelMessages({ id: 'c' }, progress, 'x', opts), deletes: () => log.filter(e => e.method === 'DELETE' && e.path.includes('/messages/')) };
}
const res = (status, body = {}, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(headers), json: async () => body });
const messages = (n, author = 'me') => Array.from({ length: n }, (_, i) => ({ id: String(100000 - i), type: 0, author: { id: author } }));
// Newest first, pages of 100. `extra` answers first when it returns something.
const channel = (list, extra = () => null) => (e, log) => {
  const special = extra(e, log); if (special) return special;
  if (e.method !== 'GET') return res(204);
  const before = new URL('http://x' + e.path).searchParams.get('before');
  return res(200, list.filter(m => !before || BigInt(m.id) < BigInt(before)).slice(0, 100));
};
const isDel = e => e.method === 'DELETE' && e.path.includes('/messages/');
const progress = (cancelled = () => false) => ({ isCancelled: cancelled, setMode() {}, update() {}, setRateLimit() {}, clearRateLimit() {} });

test('waits at least the longest delay the server asked for', () => {
  const { retryAfterMs } = load();
  assert.equal(retryAfterMs(res(429), { retry_after: 12.5 }), 12500);
  assert.equal(retryAfterMs(res(429, {}, { 'retry-after': '30' }), {}), 30000);
  assert.equal(retryAfterMs(res(429, {}, { 'retry-after': '30' }), { retry_after: 2 }), 30000);
  assert.equal(retryAfterMs(res(429), null), 1000);
});

test('reads every page and only deletes my own messages', async () => {
  const list = messages(250); list.forEach((m, i) => { if (i % 5) m.author.id = 'other'; });
  const c = load(channel(list)), r = await c.clean();
  assert.equal(r.deleted, 50); assert.equal(r.errors, 0);
  assert.deepEqual(c.deletes().map(e => e.path.split('/').at(-1)).sort(), list.filter(m => m.author.id === 'me').map(m => m.id).sort());
});

test('never sends more than the rate-limit headers allow, 3 at most in flight', async () => {
  // Bucket of 5 every 4 s, enforced by the fake server.
  let start = -Infinity, used = 0, refused = 0, active = 0, peak = 0;
  const c = load(channel(messages(43), e => {
    if (!isDel(e)) return null;
    if (c.clock.now >= start + 4000) { start = c.clock.now; used = 0; }
    const after = (start + 4000 - c.clock.now) / 1000;
    if (++used > 5) { refused++; return res(429, { retry_after: after }); }
    return res(204, {}, { 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': String(5 - used), 'x-ratelimit-reset-after': String(after) });
  }));
  const r = await c.clean();
  const times = c.deletes().map(e => e.t); for (const t of times) { active = times.filter(x => x <= t && x + 20 > t).length; peak = Math.max(peak, active); }
  assert.equal(r.deleted, 43); assert.equal(refused, 0); assert.ok(peak > 1 && peak <= 3, `peak ${peak}`);
});

test('without rate-limit headers, deletes go one at a time at the old slow pace', async () => {
  const c = load(channel(messages(5))); await c.clean(); const t = c.deletes().map(e => e.t);
  for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] >= 800);
});

test('one 429 pauses every parallel request, history included, for the full delay', async () => {
  const list = messages(600); list.forEach((m, i) => { if (i % 2) { m.author.id = 'other'; m.reactions = [{ me: true, emoji: { name: '👍' } }]; } });
  let hitAt = 0;
  const c = load(channel(list, e => {
    if (!isDel(e)) return null;
    if (!hitAt) { hitAt = c.clock.now; return res(429, { retry_after: 60 }); }
    return res(204, {}, { 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '4', 'x-ratelimit-reset-after': '1' });
  }));
  const r = await c.clean();
  assert.equal(c.log.filter(e => e.t > hitAt && e.t < hitAt + 60000).length, 0);
  assert.equal(r.deleted, 300); assert.equal(r.reactions, 300);
});

test('a global 429 holds back every other request of the tool', async () => {
  const c = load(e => e.path === '/a' && c.log.length === 1 ? res(429, { retry_after: 30, global: true }) : res(200));
  const a = c.apiFetch('https://discord.com/api/v10/a'); await c.clock.sleep(100); await c.apiFetch('https://discord.com/api/v10/b'); await a;
  assert.ok(c.log.slice(1).every(e => e.t >= c.log[0].t + 30000));
});

test('an unreadable page is an error, never an empty or finished conversation', async () => {
  for (const status of [403, 500]) {
    const r = await load(channel(messages(250), e => e.path.includes('before=') ? res(status) : null)).clean();
    assert.equal(r.unread, true); assert.equal(r.skipped, false); assert.equal(r.errors, 1);
    const first = await load(channel(messages(5), e => e.method === 'GET' ? res(status) : null)).clean();
    assert.equal(first.unread, true); assert.equal(first.skipped, false); assert.equal(first.deleted, 0);
  }
  assert.equal((await load(channel([])).clean()).skipped, true);
});

test('cancelling sends nothing more, even during a rate limit', async () => {
  let cancelled = false, at = 0;
  const c = load(channel(messages(30), (e, log) => { if (!isDel(e) || c.deletes().length < 3) return null; cancelled = true; at ||= log.length; return res(429, { retry_after: 3600 }); }));
  const r = await c.clean(progress(() => cancelled));
  assert.equal(r.cancelled, true); assert.equal(c.log.length, at); assert.ok(c.clock.now < 1e6 + 60000);
});

test('closing the panel stops the deletion', async () => {
  let at = 0; const c = load(channel(messages(30), (e, log) => { if (isDel(e) && c.deletes().length === 2) { at = log.length; c.close(); } return null; }));
  const r = await c.clean(); assert.equal(c.log.length, at); assert.equal(r.cancelled, true);
  await assert.rejects(c.apiFetch('https://discord.com/x'), { stopped: true });
});

test('an expired session (401) stops everything', async () => {
  const c = load(channel(messages(50), e => isDel(e) ? res(401) : null)), r = await c.clean();
  assert.equal(c.deletes().length, 1); assert.equal(c.authLost(), true); assert.equal(r.cancelled, true); assert.equal(r.deleted, 0);
});

test('a lost connection gives up and counts the rest as not deleted', async () => {
  const c = load(channel(messages(80), e => { if (isDel(e)) throw new TypeError('offline'); return null; })), r = await c.clean();
  assert.ok(c.deletes().length <= 8); assert.equal(r.deleted, 0); assert.equal(r.messageErrors, 80); assert.match(c.cleanErrorText(r), /80 messages could not be deleted, connection lost/);
});

const blockedChat = () => { const m = messages(1, 'them')[0]; m.reactions = [{ me: true, emoji: { name: 'a', id: '7' } }]; return [m]; };
test('blocked user: reactions are kept unless the user agrees to a short unblock', async () => {
  const c = load(channel(blockedChat(), e => e.path.includes('/reactions/') ? res(403) : null)), r = await c.clean(null, { blockedUserId: '9' });
  assert.equal(c.asked.length, 1); assert.equal(r.keptReactions, 1); assert.equal(r.errors, 0); assert.ok(!c.log.some(e => e.path === '/rel/9'));
});

test('blocked user: the block always comes back, even if the panel is closed meanwhile', async () => {
  for (const closing of [false, true]) {
    let isBlocked = true;
    const c = load(channel(blockedChat(), e => {
      if (e.path === '/rel/9') { isBlocked = e.method === 'PUT'; if (closing && !isBlocked) c.close(); return res(204); }
      return e.path.includes('/reactions/') && isBlocked ? res(403) : null;
    }), { choice: 'go' });
    const r = await c.clean(null, { blockedUserId: '9' });
    assert.equal(isBlocked, true); assert.equal(r.reactions, closing ? 0 : 1); assert.ok(!r.reblockFailed);
  }
});

test('history entries coming from window.name are validated', () => {
  const normalize = new Function(`${between('  const HIST_KINDS', '  const HISTORY_MAX')} return normalizeHistory;`)();
  assert.deepEqual(normalize('nope'), []);
  assert.deepEqual(normalize([null, { kind: 'x', id: '1' }, { kind: 'friend', id: '"><img>' }]), []);
  const [h] = normalize([{ kind: 'friend', id: '1', dmDeleted: '<b>', avatarUrl: '"><img onerror=1>', username: 5 }]);
  assert.deepEqual(h, { kind: 'friend', id: '1', dmDeleted: 0, avatarUrl: null, username: '5' });
  const url = 'https://cdn.discordapp.com/avatars/1/a_b.webp?size=64';
  assert.equal(normalize([{ kind: 'friend', id: '1', avatarUrl: url }])[0].avatarUrl, url);
});
