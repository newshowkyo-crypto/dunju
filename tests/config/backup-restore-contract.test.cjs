'use strict';

/**
 * L51 交付契约：备份恢复与素材交接演练手册必须存在，并包含可复跑演练所需的
 * 命令、核对口径、指标定义、责任分工与签收位。纯文本契约，不触库。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RUNBOOK = path.resolve(__dirname, '..', '..', 'docs', 'runbooks', 'backup-restore.md');
const DRILL = path.resolve(__dirname, '..', '..', 'api', 'scripts', 'restore-drill.js');

test('L51：手册与演练脚本均已落盘且脚本声明格式版本', () => {
  assert.ok(fs.existsSync(RUNBOOK), '缺少 docs/runbooks/backup-restore.md');
  assert.ok(fs.existsSync(DRILL), '缺少 api/scripts/restore-drill.js');
  const source = fs.readFileSync(DRILL, 'utf8');
  assert.match(source, /lumedrama-restore-drill@1/);
});

test('L51：手册给出可复跑的演练命令与手工等价步骤', () => {
  const md = fs.readFileSync(RUNBOOK, 'utf8');
  assert.match(md, /restore-drill\.js/);
  assert.match(md, /--fixture/);
  assert.match(md, /migrate\.js backup/);
  assert.match(md, /migrate\.js restore/);
  assert.match(md, /import-assets\.js/);
  assert.match(md, /lumedrama-db-backup@1/);
});

test('L51：手册写明核对口径（订单/余额/剧集/素材）与一致性公式', () => {
  const md = fs.readFileSync(RUNBOOK, 'utf8');
  for (const token of ['订单', '余额', '剧集', '字幕', '素材', '指纹']) {
    assert.ok(md.includes(token), `手册缺少核对口径关键词：${token}`);
  }
  assert.match(md, /coins\s*==|余额.*流水|流水.*余额/);
});

test('L51：手册定义 RTO/RPO/恢复窗口指标与退出码', () => {
  const md = fs.readFileSync(RUNBOOK, 'utf8');
  for (const token of ['RTO', 'RPO', '恢复窗口', '退出码']) {
    assert.ok(md.includes(token), `手册缺少指标关键词：${token}`);
  }
});

test('L51：手册明确运营负责人与签收位（不得代填真人）', () => {
  const md = fs.readFileSync(RUNBOOK, 'utf8');
  assert.match(md, /运营负责人/);
  assert.match(md, /待指定|签收|BLOCKED/i);
});
