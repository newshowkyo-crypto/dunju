'use strict';

const fs = require('node:fs');
const path = require('node:path');

const here = __dirname;
const root = path.resolve(here, '../../..');
const allowedStatus = new Set(['todo', 'in_progress', 'blocked', 'done', 'not_applicable']);
const closedStatus = new Set(['done', 'not_applicable']);
const h5Gates = ['publicH5', 'paidH5', 'overseasCampaign'];

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(here, name), 'utf8').replace(/^\uFEFF/, ''));
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasEvidence(entry) {
  return Array.isArray(entry.evidence) && entry.evidence.length > 0 && entry.evidence.every(hasText);
}

function underRoot(file) {
  const relative = path.relative(root, path.resolve(root, file));
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function conditions(task) {
  return Object.entries(task.dependsOnIf ?? {});
}

function activeDependencies(task, features) {
  const conditional = conditions(task).flatMap(([flag, items]) => features[flag] === true ? items : []);
  return [...new Set([...task.dependsOn, ...conditional])];
}

function validate(queue, progress, inputs) {
  requireCondition(queue.schemaVersion === 1 && progress.schemaVersion === 1 && inputs.schemaVersion === 1, '文件版本不匹配');
  requireCondition(queue.baseline === progress.baseline, '进度表基线与队列不一致');
  requireCondition(fs.existsSync(path.resolve(here, queue.sourceAudit)), '缺少来源审计报告');
  requireCondition(Array.isArray(queue.tasks) && queue.tasks.length > 0, '任务队列为空');

  const features = progress.features;
  requireCondition(features && typeof features === 'object', '缺少共享功能决定');
  requireCondition(progress.targetGate === null || progress.targetGate === 'preproduction' || h5Gates.includes(progress.targetGate), '目标 H5 关卡无效');
  for (const flag of queue.features) {
    requireCondition(Object.hasOwn(features, flag), flag + ' 缺少功能决策字段');
    requireCondition([null, true, false].includes(features[flag]), flag + ' 应为 true、false 或 null');
  }
  const taskMap = new Map(queue.tasks.map(task => [task.id, task]));
  requireCondition(taskMap.size === queue.tasks.length, '存在重复任务 ID');
  const evidenceIds = new Set();
  const planned = new Set(queue.tasks.flatMap(task => task.plannedFiles));

  for (const task of queue.tasks) {
    requireCondition(/^L(?:\d{2}|[1-9]\d{2,})$/.test(task.id), '无效任务 ID ' + task.id);
    requireCondition(['P0', 'P1'].includes(task.priority), task.id + ' 优先级无效');
    requireCondition(['工程', '联合', '负责人'].includes(task.owner), task.id + ' 负责人类型无效');
    requireCondition(hasText(task.title) && hasText(task.phase) && hasText(task.acceptance), task.id + ' 缺少目标或验收');
    requireCondition(/^V(?:\d{2}|[1-9]\d{2,})$/.test(task.evidenceId) && !evidenceIds.has(task.evidenceId), task.id + ' 证据 ID 无效或重复');
    evidenceIds.add(task.evidenceId);
    requireCondition(Array.isArray(task.steps) && task.steps.length >= 2 && task.steps.every(hasText), task.id + ' 缺少实施步骤');
    requireCondition(Array.isArray(task.references) && task.references.length > 0, task.id + ' 缺少当前源码或计划产物引用');
    requireCondition(!task.feature || queue.features.includes(task.feature), task.id + ' 功能开关未登记');
    for (const [flag, deps] of conditions(task)) {
      requireCondition(queue.features.includes(flag) && Array.isArray(deps) && deps.length > 0, task.id + ' 条件依赖配置无效');
      requireCondition(deps.every(id => taskMap.get(id)?.feature === flag), task.id + ' 的条件依赖必须对应相同功能');
    }
    for (const file of [...task.references, ...task.plannedFiles]) {
      requireCondition(hasText(file) && underRoot(file), task.id + ' 文件路径越界 ' + file);
      requireCondition(planned.has(file) || fs.existsSync(path.resolve(root, file)), task.id + ' 找不到文件且未列为计划产物 ' + file);
    }

    const entry = progress.tasks[task.id];
    requireCondition(entry && allowedStatus.has(entry.status), task.id + ' 进度状态无效');
    if (entry.status === 'done') {
      requireCondition(hasText(entry.summary) && hasText(entry.environment) && hasEvidence(entry) && hasText(entry.testReview), task.id + ' 缺少验收结果、环境、证据或复盘');
      requireCondition(!task.feature || features[task.feature] === true, task.id + ' 未启用对应功能');
      if (task.gate) requireCondition(hasText(entry.approvalRef), task.id + ' 缺少负责人放行证据');
      if (h5Gates.includes(task.gate)) {
        requireCondition(h5Gates.indexOf(task.gate) <= h5Gates.indexOf(progress.targetGate), task.id + ' 超出批准的 H5 关卡');
      }
      if (task.id === 'L54') requireCondition(progress.targetGate !== null, 'L54 缺少已确认的目标关卡');
    }
    if (entry.status === 'blocked') {
      requireCondition(hasText(entry.reason) && hasText(entry.next), task.id + ' 缺少阻塞原因或解锁动作');
    }
    if (entry.status === 'not_applicable') {
      requireCondition(task.feature && features[task.feature] === false, task.id + ' 只有明确关闭的可选功能可登记为不适用');
      requireCondition(hasText(entry.reason) && hasEvidence(entry), task.id + ' 缺少关闭原因或证据');
    }
  }

  for (const id of Object.keys(progress.tasks)) {
    requireCondition(taskMap.has(id), '进度表有未登记任务 ' + id);
  }

  const visiting = new Set();
  const visited = new Set();
  function walk(id) {
    if (visited.has(id)) return;
    requireCondition(!visiting.has(id), '任务依赖成环 ' + id);
    const task = taskMap.get(id);
    requireCondition(task, '找不到依赖任务 ' + id);
    visiting.add(id);
    for (const dep of [...task.dependsOn, ...conditions(task).flatMap(([, items]) => items)]) walk(dep);
    visiting.delete(id);
    visited.add(id);
  }

  for (const task of queue.tasks) {
    walk(task.id);
    if (progress.tasks[task.id].status === 'done') {
      const unresolved = activeDependencies(task, features).filter(id => progress.tasks[id].status !== 'done');
      requireCondition(unresolved.length === 0, task.id + ' 依赖尚未完成 ' + unresolved.join(', '));
      const undecided = conditions(task).filter(([flag]) => features[flag] === null).map(([flag]) => flag);
      requireCondition(undecided.length === 0, task.id + ' 存在未确认的功能 ' + undecided.join(', '));
    }
  }
  const covered = new Set();
  for (const [auditItem, items] of Object.entries(queue.coverage)) {
    requireCondition(Array.isArray(items) && items.length > 0, auditItem + ' 缺少对应任务');
    for (const id of items) {
      requireCondition(taskMap.has(id), auditItem + ' 引用不存在的 ' + id);
      covered.add(id);
    }
  }
  requireCondition(covered.size === queue.tasks.length, '部分任务未关联审计项');
}

function summary(queue, progress) {
  const state = task => progress.tasks[task.id].status;
  const features = progress.features;
  const target = h5Gates.indexOf(progress.targetGate);
  const waiting = new Map();
  const ready = [];
  for (const task of queue.tasks) {
    if (!['todo', 'in_progress'].includes(state(task))) continue;
    const reasons = [];
    if (task.feature && features[task.feature] !== true) {
      reasons.push(features[task.feature] === false ? '功能已关闭，待登记不适用' : '待确认功能 ' + task.feature);
    }
    for (const [flag] of conditions(task)) {
      if (features[flag] === null) reasons.push('待确认功能 ' + flag);
    }
    if (h5Gates.indexOf(task.gate) > target) {
      reasons.push(progress.targetGate === null ? '待负责人确认目标 H5 关卡' : '超出当前批准的 H5 关卡');
    }
    const dependencies = activeDependencies(task, features).filter(id => progress.tasks[id].status !== 'done');
    if (dependencies.length) reasons.push('等待 ' + dependencies.join('、'));
    if (reasons.length) waiting.set(task.id, reasons);
    else ready.push(task);
  }
  const engineering = ready.filter(task => task.owner !== '负责人').sort((a, b) =>
    Number(state(b) === 'in_progress') - Number(state(a) === 'in_progress') ||
    a.priority.localeCompare(b.priority) ||
    a.id.localeCompare(b.id, undefined, { numeric: true })
  );
  const counts = Object.fromEntries([...allowedStatus].map(status => [status, 0]));
  for (const task of queue.tasks) counts[state(task)] += 1;
  return {
    nextEngineering: engineering[0] ?? null,
    readyForOwners: ready.filter(task => task.owner === '负责人').map(({ id, title }) => ({ id, title })),
    blocked: queue.tasks.filter(task => state(task) === 'blocked').map(({ id, title }) => ({ id, title, reason: progress.tasks[id].reason })),
    closedFeaturesToRecord: queue.tasks.filter(task => task.feature && features[task.feature] === false && !closedStatus.has(state(task))).map(task => task.id),
    awaitingFeatureDecisions: queue.features.filter(flag => features[flag] === null),
    targetGate: progress.targetGate,
    waiting: [...waiting.entries()].map(([id, reasons]) => ({ id, reasons })),
    gates: queue.tasks.filter(task => task.gate).map(task => ({ id: task.id, gate: task.gate, status: state(task) })),
    counts
  };
}

try {
  const args = process.argv.slice(2);
  requireCondition(args.length <= 1 && (args.length === 0 || ['--next', '--status'].includes(args[0])),
    '用法: node validate.cjs [--next|--status]');
  const queue = readJson('tasks.json');
  const progress = readJson('progress.json');
  const inputFile = fs.existsSync(path.join(here, 'inputs.local.json')) ? 'inputs.local.json' : 'inputs.example.json';
  const inputs = readJson(inputFile);
  validate(queue, progress, inputs);
  if (args[0]) {
    const current = summary(queue, progress);
    if (args[0] === '--next') {
      if (current.nextEngineering) console.log(JSON.stringify(current.nextEngineering, null, 2));
      else console.log(JSON.stringify({ message: '暂无可直接领取的任务，检查受阻项和关卡', ...current }, null, 2));
    } else {
      console.log(JSON.stringify({ ...current, nextEngineering: current.nextEngineering?.id ?? null }, null, 2));
    }
  } else {
    console.log('校验通过。任务 ' + queue.tasks.length + ' 项，审计覆盖 ' + Object.keys(queue.coverage).length + ' 项，含依赖与进度检查。');
  }
} catch (error) {
  console.error('Loop 校验失败。' + error.message);
  process.exitCode = 1;
}
