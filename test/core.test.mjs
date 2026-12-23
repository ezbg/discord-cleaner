// Run with: node --test
// Loads the "network core" region straight from discord-tools.js and runs it against a fake API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../discord-tools.js', import.meta.url), 'utf8');
const core = source.match(/\/\/ #region network core[^\n]*\n([\s\S]*?)\/\/ #endregion network core/)[1];
const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

// Virtual clock: waits cost nothing and can be measured.
function load(fetch) {
  const clock = { now: 0 };
  const build = new Function('fetch', 'sleep', 'Date', `
    let disposed = false, authLost = false; const abort = new AbortController();
    const isDead = () => disposed || authLost, stopError = () => Object.assign(new Error('Stopped'), { stopped: true });
    const BASE = 'https://discord.com/api/v10', HEADS = {}, ME = { id: 'me' };
    ${core}
    return { apiFetch, fetchAllMyMessages, deleteMyMessages, cleanChannelMessages, retryAfterMs, close: () => { disposed = true; abort.abort(); }, authLost: () => authLost };`);
  return { clock, ...build(fetch, async ms => { clock.now += ms; }, { now: () => clock.now }) };
}
const res = (status, body = {}, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(headers), json: async () => body });
const messages = (n, author = 'me') => Array.from({ length: n }, (_, i) => ({ id: String(10000 - i), type: 0, author: { id: author } }));

// Minimal message API: pages of 100, newest first.
function fakeChannel(list, onDelete = () => null) {
  const log = [];
  const fetch = async (url, { method = 'GET' } = {}) => {
    if (method === 'DELETE') { const id = url.split('/').at(-1); log.push(id); return onDelete(id, log) ?? res(204); }
    const before = new URL(url).searchParams.get('before'), i = before ? list.findIndex(m => m.id === before) + 1 : 0;
    return res(200, list.slice(i, i + 100));
  };
  return { fetch, log };
}

test('waits at least the longest delay the server asked for', () => {
  const { retryAfterMs } = load();
  assert.equal(retryAfterMs(res(429), { retry_after: 12.5 }), 12500);
  assert.equal(retryAfterMs(res(429, {}, { 'retry-after': '30' }), {}), 30000);
  assert.equal(retryAfterMs(res(429, {}, { 'retry-after': '30' }), { retry_after: 2 }), 30000);
  assert.equal(retryAfterMs(res(429), null), 1000);
});

test('a long rate limit is fully respected before the next delete', async () => {
  const ch = fakeChannel(messages(2), (id, log) => log.length === 1 ? res(429, { retry_after: 60 }) : null);
  const c = load(ch.fetch), r = await c.cleanChannelMessages({ id: 'c' }, null, 'x');
  assert.ok(c.clock.now >= 60000); assert.equal(r.deleted, 2); assert.equal(r.errors, 0);
});

test('reads every page and only deletes my own messages', async () => {
  const list = messages(250); list.forEach((m, i) => { if (i % 5) m.author.id = 'other'; });
  const ch = fakeChannel(list), r = await load(ch.fetch).cleanChannelMessages({ id: 'c' }, null, 'x');
  assert.equal(r.deleted, 50);
  assert.deepEqual(ch.log, list.filter(m => m.author.id === 'me').map(m => m.id));
});

test('an unreadable page deletes nothing and is reported as an error', async () => {
  const ch = fakeChannel(messages(250));
  const c = load(async (url, o) => url.includes('before=') ? res(500) : ch.fetch(url, o));
  const r = await c.cleanChannelMessages({ id: 'c' }, null, 'x');
  assert.equal(r.unread, true); assert.equal(r.errors, 1); assert.equal(ch.log.length, 0);
});

test('cancelling stops before the next delete, even during a rate limit', async () => {
  let cancelled = false;
  const ch = fakeChannel(messages(10), (id, log) => { if (log.length === 3) { cancelled = true; return res(429, { retry_after: 3600 }); } return null; });
  const c = load(ch.fetch);
  const r = await c.deleteMyMessages('c', messages(10), { isCancelled: () => cancelled });
  assert.equal(r.cancelled, true); assert.equal(r.deleted, 2); assert.equal(ch.log.length, 3); assert.ok(c.clock.now < 60000);
});

test('closing the panel stops the deletion', async () => {
  let c; const ch = fakeChannel([], (id, log) => { if (log.length === 2) c.close(); return null; });
  c = load(ch.fetch); const r = await c.deleteMyMessages('c', messages(10));
  assert.equal(ch.log.length, 2); assert.equal(r.cancelled, true);
  await assert.rejects(c.apiFetch('https://discord.com/x'), { stopped: true });
});

test('an expired session (401) stops everything at the first refusal', async () => {
  const ch = fakeChannel([], () => res(401)), c = load(ch.fetch);
  const r = await c.deleteMyMessages('c', messages(10));
  assert.equal(ch.log.length, 1); assert.equal(c.authLost(), true); assert.equal(r.cancelled, true);
});

test('a lost connection gives up and counts the rest as not deleted', async () => {
  let calls = 0; const r = await load(async () => { calls++; throw new TypeError('offline'); }).deleteMyMessages('c', messages(100));
  assert.equal(calls, 6); assert.equal(r.deleted, 0); assert.equal(r.errors, 100);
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
