'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hasTranscodeHeartbeat } = require('../../deploy/vps/vps.cjs');

// api/scripts/transcode-worker.js 的 run 事件在空队列时没有 state 字段。
const line = (event, fields) => JSON.stringify({ ts: '2026-12-29T01:02:03.000Z', event, ...fields });
const idle = line('run', { reason: '', skipped: false });
const skipped = line('run', { reason: '转码环境未配置', skipped: true });
const runError = line('run-error', { message: '轮询异常' });
const logs = (...lines) => ({ status: 0, stdout: lines.join('\r\n') });

test('VPS 转码心跳认可空队列和带 Compose 前缀的轮询，任务结果与进程心跳分开判断', () => {
  assert.equal(hasTranscodeHeartbeat(logs(idle)), true);
  for (const state of ['succeeded', 'failed', 'retrying', 'lost-lease']) {
    const run = line('run', { state, reason: '', skipped: false });
    assert.equal(hasTranscodeHeartbeat(logs('transcode-worker-1  | ' + run)), true, state);
  }
});

test('VPS 转码心跳拒绝轮询异常', () => {
  assert.equal(hasTranscodeHeartbeat(logs(runError)), false);
});

test('VPS 转码心跳拒绝跳过执行和不完整的 run 事件', () => {
  for (const text of [skipped, line('run'), line('run', { skipped: 'false' }), '{"event":"run",']) {
    assert.equal(hasTranscodeHeartbeat(logs(text)), false, text);
  }
});

test('VPS 转码心跳要求日志命令成功，忽略 stderr 和普通文本中的关键词', () => {
  for (const status of [1, null]) {
    assert.equal(hasTranscodeHeartbeat({ status, stdout: idle }), false);
  }
  assert.equal(hasTranscodeHeartbeat({ ...logs(), stderr: idle }), false);
  assert.equal(hasTranscodeHeartbeat(logs('configured=true', 'cannot run worker')), false);
});

test('VPS 转码心跳以最近一次轮询或进程状态为准，允许异常后恢复', () => {
  for (const last of [runError, skipped, line('start', { configured: true }), line('startup-failed'),
    line('shutdown'), line('exit'), line('fatal')]) {
    assert.equal(hasTranscodeHeartbeat(logs(idle, last)), false, last);
  }
  assert.equal(hasTranscodeHeartbeat(logs(runError, idle, 'info')), true);
});
