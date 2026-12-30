'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { register } = require('node:module');
const { pathToFileURL } = require('node:url');

register('./_l83_loader.mjs', pathToFileURL(__filename));

function browserStorage(t) {
  const data = new Map();
  const localStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  for (const [key, value] of Object.entries({ localStorage, window: { location: { search: '' } } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  return localStorage;
}

test('本机真实播放和完播刷新观看时间，点击云端续播只导入断点', async (t) => {
  browserStorage(t);
  const history = await import('../lib/watchHistory.js');
  const row = { movieSeriesId: 'series', videoId: 'video', name: '短剧' };
  history.addWatchHistory(row, 'viewer');
  history.addWatchHistory(row, 'other');
  const other = history.getWatchHistory('other');
  const updated = '2026-12-11T10:00:20.000Z';
  history.saveResumeTime('video', 'viewer', 20, updated);
  assert.equal(history.getWatchHistory('viewer')[0].watchedAt, updated);
  assert.equal(history.getResumeTime('video', 'viewer'), 20);
  history.saveResumeTime('video', 'viewer', 8);
  assert.equal(history.getResumeTime('video', 'viewer'), 8);
  assert.equal(history.getWatchHistory('viewer')[0].watchedAt, updated);
  const completed = '2026-12-11T10:01:00.000Z';
  history.saveResumeTime('video', 'viewer', 0, completed);
  assert.equal(history.getWatchHistory('viewer')[0].watchedAt, completed);
  assert.equal(history.getResumeTime('video', 'viewer'), 0);
  assert.deepEqual(history.getWatchHistory('other'), other);
});

test('换剧后再播放新剧其他集，不会恢复同视频旧归属，其他本地记录与断点不受影响', async (t) => {
  browserStorage(t);
  const history = await import('../lib/watchHistory.js');
  const play = (movieSeriesId, videoId) => history.addWatchHistory({ movieSeriesId, videoId }, 'viewer');
  play('legacy-a');
  play('legacy-b');
  play('offline', 'local-only');
  play('original', 'moved');
  history.saveResumeTime('moved', 'viewer', 18);
  play('new', 'moved');
  play('new', 'next');
  assert.deepEqual(history.getWatchHistory('viewer').map((row) => row._id), ['new', 'offline', 'legacy-b', 'legacy-a']);
  assert.equal(history.getResumeTime('moved', 'viewer'), 18);
});

test('同一视频的观看进度按顺序写入，保留回拖和完播归零', async (t) => {
  const storage = browserStorage(t);
  storage.setItem('user_token', 'session-a');
  const { reportWatchProgress } = await import('../lib/api.js');
  const writes = [];
  let release;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const params = new URL(url, 'http://127.0.0.1').searchParams;
    writes.push([params.get('videoId'), Number(params.get('currentWatchTime')), options.headers.Authorization]);
    if (writes.length === 1) await new Promise((resolve) => { release = resolve; });
    return { status: 200, json: async () => ({ status: true }) };
  });
  const post = (seconds) => reportWatchProgress('viewer', 'video', seconds);
  const first = post(12);
  const newer = post(22);
  const complete = post(0);
  await reportWatchProgress('viewer', 'other', 9);
  assert.deepEqual(writes.map(([, time]) => time), [12, 9], '同视频等待前次写入，其他视频独立上报');
  release();
  await Promise.all([first, newer, complete]);
  assert.deepEqual(writes.map(([, time]) => time), [12, 9, 0]);
  await post(30);
  await post(6);
  assert.equal(writes.at(-1)[1], 6);
  assert.ok(writes.every(([, , auth]) => auth === 'Bearer session-a'));
});

test('同剧换集按实际观看顺序写入，切回旧集时只保留该集最后的断点，其他剧不受阻', async (t) => {
  const storage = browserStorage(t);
  storage.setItem('user_token', 'session-a');
  const { reportWatchProgress } = await import('../lib/api.js');
  const writes = [];
  let release;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const params = new URL(url, 'http://127.0.0.1').searchParams;
    writes.push([params.get('videoId'), Number(params.get('currentWatchTime'))]);
    if (writes.length === 1) await new Promise((resolve) => { release = resolve; });
    return { status: 200, json: async () => ({ status: true }) };
  });
  const post = (id, seconds) => reportWatchProgress('viewer', id, seconds, 'series');
  const requests = [post('a', 12), post('a', 20), post('b', 9)];
  await reportWatchProgress('viewer', 'c', 4, 'other-series');
  release();
  await Promise.all(requests);
  assert.deepEqual(writes, [['a', 12], ['c', 4], ['a', 20], ['b', 9]]);
  writes.length = 0;
  const replay = [post('a', 12), post('a', 20), post('b', 9), post('a', 6)];
  release();
  await Promise.all(replay);
  assert.deepEqual(writes, [['a', 12], ['b', 9], ['a', 6]]);
});

test('进度上报失败仍提交最后一次更新，换登录会话时不再发送旧账号排队的进度', async (t) => {
  const storage = browserStorage(t);
  const { reportWatchProgress } = await import('../lib/api.js');
  for (const changed of [false, true]) {
    storage.setItem('user_token', 'session-a');
    const writes = [];
    let fail;
    const mock = t.mock.method(globalThis, 'fetch', async (url) => {
      writes.push(new URL(url, 'http://127.0.0.1').searchParams.get('currentWatchTime'));
      if (writes.length === 1) await new Promise((resolve, reject) => { fail = reject; });
      return { status: 200, json: async () => ({ status: true }) };
    });
    const first = reportWatchProgress('viewer', 'video', 12);
    const paused = reportWatchProgress('viewer', 'video', 20);
    if (changed) storage.setItem('user_token', 'session-b');
    fail(new Error('offline'));
    await Promise.allSettled([first, paused]);
    assert.deepEqual(writes, changed ? ['12'] : ['12', '20']);
    mock.mock.restore();
  }
});
