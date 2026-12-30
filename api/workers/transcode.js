'use strict';

/**
 * L49 转码队列 worker（独立工程部分）。
 *
 * - 任务台账用 TranscodeJob：入队按 videoId 幂等，FIFO 认领，重试有上限；
 * - 显式选择云存储时，未获批准或配置不完整会跳过任务并给出原因；
 * - 本地转码需要 ffmpeg + ffprobe；
 * - pickRendition 为低带宽切换清晰度提供纯函数口径（按码率选最高可用档）。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const TranscodeJob = require('../models/TranscodeJob');
const {
  resolveObjectStorage,
  createObjectStorageAdapter,
  publishRenditionFiles,
} = require('../services/object-storage');
const {
  UPLOADS_ROOT,
  resolveFfmpegBin,
  resolveFfprobeBin,
  transcodeToRenditions,
  stagingDirFor,
  commitRenditions,
  cleanupStagedRenditions,
} = require('../services/local-transcode');

// L85：认领租约有效期（过期即视为崩溃，可被回收），可由环境覆盖
const LEASE_MS = Math.max(1000, Number(process.env.TRANSCODE_LEASE_MS) || 60_000);
// L100：无租约存量 processing 的回收宽限（无租约字段时给足迁移观察期，默认两倍租约）
const RECOVER_GRACE_MS = Math.max(
  LEASE_MS * 2,
  Number(process.env.TRANSCODE_RECOVER_GRACE_MS) || 0
);

/** 发布前的输出验证：非空、档位在登记内、高度有效、地址为 http(s)。不合规一律拒绝发布。 */
function validateOutputs(outputs) {
  if (!Array.isArray(outputs) || outputs.length === 0) {
    throw new Error('转码输出为空，禁止标记成功');
  }
  for (const item of outputs) {
    const name = String(item?.name || '');
    if (!RENDITION_NAMES.has(name)) throw new Error(`未知输出档位: ${name}`);
    const height = Number(item.height);
    if (!Number.isFinite(height) || height <= 0) throw new Error(`输出高度无效: ${name}`);
    const url = String(item.url || '').trim();
    // 云通道为绝对 http(s)；L86 本地通道为受管分档地址（仍受私有媒体授权约束）
    const managedLocal = /^\/uploads\/transcoded\/[^/]+\/[^/]+$/.test(url);
    if (!/^https?:\/\//i.test(url) && !managedLocal) throw new Error(`输出 url 无效: ${name}`);
  }
}

function normalizeOutputs(outputs) {
  return outputs.map((item) => ({
    name: String(item.name || ''),
    height: Number(item.height) || 0,
    url: String(item.url || ''),
    bitrateKbps: Number(item.bitrateKbps) || 0,
  }));
}

function mergePrevious(previousOutputs, currentOutputs) {
  const seen = new Set();
  const merged = [];
  for (const item of [...(previousOutputs || []), ...(currentOutputs || [])]) {
    const url = String(item?.url || '');
    const key = `${item?.name || ''}|${url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      name: String(item.name || ''),
      height: Number(item.height) || 0,
      url,
      bitrateKbps: Number(item.bitrateKbps) || 0,
    });
  }
  return merged;
}

const RENDITIONS = [
  { name: '240p', height: 240, videoBitrateKbps: 400, audioBitrateKbps: 64 },
  { name: '480p', height: 480, videoBitrateKbps: 1000, audioBitrateKbps: 96 },
  { name: '720p', height: 720, videoBitrateKbps: 2500, audioBitrateKbps: 128 },
];

const RENDITION_NAMES = new Set(RENDITIONS.map((r) => r.name));

/**
 * 运行环境是否具备真实转码条件。
 * 仅在默认或显式本地模式使用本地通道，云驱动拼写错误或配置受阻时保留任务。
 * 任一条件缺失都给出可观测的 blockedReason，绝不静默假装成功。
 */
function environmentStatus(env = process.env) {
  const storage = resolveObjectStorage(env);
  const ffmpeg = resolveFfmpegBin(env);
  const ffprobe = resolveFfprobeBin(env);
  if (!['', 'default', 'local'].includes(storage.driver)) {
    const reasons = [];
    if (!storage.configured) reasons.push(storage.reason);
    if (!ffmpeg) reasons.push('ffmpeg 不可用（设置 FFMPEG_BIN 或安装到标准路径）');
    if (!ffprobe) reasons.push('ffprobe 不可用（设置 FFPROBE_BIN 或安装到标准路径）');
    return {
      configured: Boolean(storage.configured && ffmpeg && ffprobe),
      driver: storage.driver,
      local: false,
      ffmpeg: Boolean(ffmpeg),
      ffprobe: Boolean(ffprobe),
      blockedReason: reasons.join('；'),
    };
  }
  if (ffmpeg && ffprobe) {
    return { configured: true, driver: 'local', local: true, ffmpeg: true, ffprobe: true, blockedReason: '' };
  }
  const reasons = [];
  if (!ffmpeg) reasons.push('ffmpeg 不可用（设置 FFMPEG_BIN 或安装到标准路径）');
  if (!ffprobe) reasons.push('ffprobe 不可用（设置 FFPROBE_BIN 或安装到标准路径）');
  return { configured: false, driver: '', local: false, ffmpeg: Boolean(ffmpeg), ffprobe: Boolean(ffprobe), blockedReason: reasons.join('；') };
}

/**
 * G4 云转码装配：从对象存储取源（或受管本地路径）→ 真实 FFmpeg 分档 →
 * 逐档上传到批准的对象存储并写不可变 release/current 清单。
 * 失败一律抛错，由 failJob 计入重试/失败，绝不伪造发布。
 */
async function transcodeViaObjectStorage({ job, adapter, ffmpegBin, ffprobeBin, canPublish }) {
  const key = String(job.inputKey || '').trim();
  // 云通道仅把显式 /uploads/ 地址作为本地来源，其余相对地址是存储桶内的 key。
  const local = key.startsWith('/uploads/');
  const inputPath = local ? resolveLocalInputPath(key) : null;
  if (!key || key.includes('\\') || key.split('/').includes('..') ||
      (local ? !inputPath : /^(?:\/|[a-z][a-z\d+.-]*:)/i.test(key))) {
    throw new Error('云转码输入必须是受管对象 key 或 /uploads 路径');
  }
  const downloaded = local ? '' : path.join(os.tmpdir(), `lumedrama-cloud-${crypto.randomUUID()}`);
  // 云端发布仅从本次任务的暂存目录取文件，不触碰同一视频已发布的本地档。
  const stageKey = crypto.randomUUID();
  const stageDir = stagingDirFor(job.videoId, stageKey);
  try {
    if (downloaded) await adapter.downloadTo({ key, destination: downloaded });
    const staged = await transcodeToRenditions({
      inputPath: inputPath || downloaded,
      videoId: job.videoId,
      renditions: RENDITIONS,
      ffmpegBin,
      ffprobeBin,
      stage: true,
      stageKey,
    });
    const files = staged.map((item) => ({
      rendition: item.name,
      filePath: path.join(stageDir, `${item.name}.mp4`),
      bitrateKbps: item.bitrateKbps,
    }));
    const published = await publishRenditionFiles({
      adapter,
      videoId: job.videoId,
      sourceVersion: String(job.sourceVersion || ''),
      files,
      visibility: 'private',
      cdnBase: adapter.cdnBase || '',
      canPublish,
    });
    return published.outputs;
  } finally {
    await cleanupStagedRenditions(job.videoId, stageKey);
    if (downloaded) fs.rmSync(downloaded, { force: true });
  }
}

/** 本地输入解析：仅接受 uploads 目录内的相对路径；外部/云输入留给 L49。 */
function resolveLocalInputPath(inputKey) {
  const raw = String(inputKey || '').trim().split('?')[0].split('#')[0];
  if (!raw || /^https?:\/\//i.test(raw)) return null;
  const rel = raw.startsWith('/uploads/') ? raw.slice('/uploads/'.length) : raw.replace(/^\/+/, '');
  const abs = path.resolve(UPLOADS_ROOT, rel.replace(/\\/g, '/'));
  if (abs !== UPLOADS_ROOT && !abs.startsWith(UPLOADS_ROOT + path.sep)) return null;
  return abs;
}

/** 本地通道适配器标记：defaultTranscode 据此走真实 FFmpeg 装配。 */
function createLocalAdapter() {
  return {
    local: true,
    downloadTo: async () => {},
    uploadFrom: async () => {},
  };
}

/** 来源变化则重排：attempts 归零、旧输出转入保留区，返回新任务。 */
async function requeueJob(existing, key, version) {
  const job = await TranscodeJob.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        status: 'pending',
        attempts: 0,
        sourceVersion: version,
        inputKey: key,
        outputs: [],
        previousOutputs: mergePrevious(existing.previousOutputs, existing.outputs),
        leaseOwner: '',
        leaseExpiresAt: null,
        lastError: '',
        startedAt: null,
        completedAt: null,
      },
    },
    { returnDocument: 'after' }
  ).lean();
  return { job, duplicate: false, reason: 'source-changed' };
}

/** 不同文件可能有相同的大小和修改时间，来源路径与版本均需匹配。 */
async function reconcileExistingJob(existing, key, version) {
  if (existing.inputKey !== key || (version && existing.sourceVersion !== version)) {
    return requeueJob(existing, key, version);
  }
  return { job: existing, duplicate: true };
}

/**
 * 入队（同视频幂等）。来源路径或传入的 sourceVersion 变化则重排任务
 * （attempts 归零、旧输出移入 previousOutputs 保留至切换完成）。
 * L101：首次并发写同一 videoId 时唯一索引只允许一条，竞争方回读既有任务，
 * 不再冒出重复键错误；版本不同仍按最新来源重排。
 */
async function enqueueTranscode({ videoId, inputKey, sourceVersion = '' }) {
  const id = String(videoId || '').trim();
  const key = String(inputKey || '').trim();
  if (!id || !key) throw new Error('videoId 与 inputKey 必填');
  const version = sourceVersion == null ? '' : String(sourceVersion).slice(0, 128);
  const existing = await TranscodeJob.findOne({ videoId: id }).lean();
  if (existing) return reconcileExistingJob(existing, key, version);
  try {
    const job = await TranscodeJob.create({ videoId: id, inputKey: key, sourceVersion: version });
    return { job, duplicate: false };
  } catch (err) {
    if (!err || (err.code !== 11000 && err.code !== 11001)) throw err;
    const raced = await TranscodeJob.findOne({ videoId: id }).lean();
    if (!raced) throw err;
    return reconcileExistingJob(raced, key, version);
  }
}

/**
 * FIFO 原子认领一个 pending 任务：带租约持有者与有效期；并发下只有一个赢家。
 * 返回的任务含 leaseOwner/leaseExpiresAt，写回时必须匹配且未过期。
 */
async function claimNextJob() {
  const owner = crypto.randomUUID();
  const now = new Date();
  const expires = new Date(now.getTime() + LEASE_MS);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = await TranscodeJob.findOne({ status: 'pending' }).sort({ createdAt: 1 }).lean();
    if (!candidate) return null;
    const updated = await TranscodeJob.findOneAndUpdate(
      { _id: candidate._id, status: 'pending' },
      {
        $set: { status: 'processing', startedAt: now, lastError: '', leaseOwner: owner, leaseExpiresAt: expires },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' }
    ).lean();
    if (updated) return updated;
    // 并发认领已抢先，继续取下一个候选
  }
  return null;
}

/**
 * L85：回收租约过期的 processing 任务。attempts 未达上限回到 pending（可再认领），
 * 否则落 failed。更新带原租约过期条件，避免与新认领竞争时误改。
 */
async function recoverStaleJobs({ limit = 200 } = {}) {
  const now = new Date();
  const graceCut = new Date(now.getTime() - RECOVER_GRACE_MS);
  const rows = await TranscodeJob.find(staleProcessingFilter(now, graceCut))
    .limit(limit)
    .lean();
  let recovered = 0;
  let dead = 0;
  for (const row of rows) {
    const max = Number(row.maxAttempts) || 3;
    const exhausted = Number(row.attempts) >= max;
    const result = await TranscodeJob.findOneAndUpdate(
      { _id: row._id, ...staleProcessingFilter(now, graceCut) },
      {
        $set: exhausted
          ? { status: 'failed', completedAt: new Date(), lastError: 'lease-expired' }
          : { status: 'pending', leaseOwner: '', leaseExpiresAt: null, lastError: 'lease-expired' },
      },
      { returnDocument: 'after' }
    ).lean();
    if (!result) continue;
    if (exhausted) dead += 1;
    else recovered += 1;
  }
  return { scanned: rows.length, recovered, dead };
}

/** 长任务续租：仅现任持有者可以延长自己的租约；已被回收/换源则不再续。 */
async function renewLease(jobId, owner) {
  if (!jobId || !owner) return false;
  const now = new Date();
  const updated = await TranscodeJob.findOneAndUpdate(
    { _id: jobId, status: 'processing', leaseOwner: owner },
    { $set: { leaseExpiresAt: new Date(now.getTime() + LEASE_MS) } },
    { returnDocument: 'after' }
  ).lean();
  return Boolean(updated);
}

/**
 * L85/L100：过期回收过滤条件。两类待回收：
 *  - 有租约但已过期（崩溃/换源中断后重领前）；
 *  - 无租约存量（未迁移的旧格式）且开始时间超过回收宽限。
 */
function staleProcessingFilter(now, graceCut) {
  return {
    status: 'processing',
    $or: [
      { leaseExpiresAt: { $lt: now } },
      {
        leaseOwner: { $in: ['', null] },
        $expr: { $lt: [{ $ifNull: ['$startedAt', '$createdAt'] }, graceCut] },
      },
    ],
  };
}

/** 租约是否仍属于指定持有者（用于拒绝旧 worker 的迟到写回）。 */
function leaseHeldBy(current, owner) {
  if (!current.leaseOwner) return !owner; // 兼容无租约存量任务，拒绝已经被清空的旧租约
  // L100：显式传入的持有者令牌必须与现任一致；缺少令牌不得回退为“现任有效”
  if (!owner || owner !== current.leaseOwner) return false;
  return !current.leaseExpiresAt || new Date(current.leaseExpiresAt).getTime() > Date.now();
}

async function completeJob(job, { outputs = [], owner = null } = {}) {
  const current = await TranscodeJob.findById(job._id).lean();
  if (!current) throw new Error('任务不存在');
  if (current.status !== 'processing') return null;
  if (!leaseHeldBy(current, owner)) return null; // 旧 worker/过期租约写回直接丢弃
  validateOutputs(outputs); // 未验证输出不得发布
  const updated = await TranscodeJob.findOneAndUpdate(
    {
      _id: job._id,
      status: 'processing',
      ...(owner
        ? { leaseOwner: owner }
        : current.leaseOwner
          ? { leaseOwner: current.leaseOwner }
          : {}),
    },
    {
      $set: {
        status: 'succeeded',
        outputs: normalizeOutputs(outputs),
        // L102：发布指针只在这里推进——旧版并入保留区，发布版本更新为本次来源
        previousOutputs: mergePrevious(current.previousOutputs, current.publishedOutputs),
        publishedOutputs: normalizeOutputs(outputs),
        publishedSourceVersion: String(current.sourceVersion || ''),
        completedAt: new Date(),
        lastError: '',
        leaseOwner: '',
        leaseExpiresAt: null,
      },
    },
    { returnDocument: 'after' }
  ).lean();
  return updated || null;
}

async function failJob(job, error, owner = null) {
  const message = error && error.message ? error.message : String(error);
  const current = await TranscodeJob.findById(job._id).lean();
  if (!current || current.status !== 'processing') return null;
  if (!leaseHeldBy(current, owner)) return null;
  const max = Number(current.maxAttempts) || 3;
  const exhausted = Number(current.attempts) >= max;
  return TranscodeJob.findOneAndUpdate(
    {
      _id: job._id,
      status: 'processing',
      ...(owner
        ? { leaseOwner: owner }
        : current.leaseOwner
          ? { leaseOwner: current.leaseOwner }
          : {}),
    },
    {
      $set: {
        status: exhausted ? 'failed' : 'pending',
        lastError: message.slice(0, 500),
        leaseOwner: '',
        leaseExpiresAt: null,
        ...(exhausted ? { completedAt: new Date() } : {}),
      },
    },
    { returnDocument: 'after' }
  ).lean();
}

/**
 * 默认转码实现。
 * - adapter.local（L86 本地通道）：真实 FFmpeg/FFprobe 装配 + 产物检查后返回多档地址；
 * - 对象存储通道：从受管上传路径或存储桶取源，转码成功后发布清单。
 */
async function defaultTranscode({ job, adapter, ffmpegBin, ffprobeBin, renditions = RENDITIONS, stageKey = '', canPublish }) {
  if (!adapter) throw new Error('转码命令装配缺少适配器');
  if (!adapter.local) {
    return transcodeViaObjectStorage({ job, adapter, ffmpegBin, ffprobeBin, canPublish });
  }
  const inputPath = resolveLocalInputPath(job.inputKey);
  if (!inputPath) throw new Error('本地转码输入不是受管的 uploads 路径');
  return transcodeToRenditions({
    inputPath,
    videoId: job.videoId,
    renditions,
    ffmpegBin,
    ffprobeBin,
    // L102：真实本地通道先写暂存目录，验证通过后才允许提交发布
    stage: Boolean(stageKey),
    stageKey,
  });
}

/** 输出是否为受管本地分档地址（只有这类产物才走本地暂存提交）。 */
function isManagedLocalOutput(url) {
  return /^\/uploads\/transcoded\/[^/]+\/[^/]+$/.test(String(url || ''));
}

/**
 * 处理一个任务。deps 仅用于测试注入；生产不传，走真实环境探测。
 * @returns {Promise<{skipped?:boolean, reason?:string, empty?:boolean, state?:string, outputs?:Array, error?:string}>}
 */
async function runOnce(deps = {}) {
  const env = deps.env || process.env;
  const status = environmentStatus(env);
  const adapter =
    deps.adapter === undefined
      ? status.local
        ? createLocalAdapter()
        : createObjectStorageAdapter(env)
      : deps.adapter;
  const ffmpegBin = deps.ffmpegBin === undefined ? resolveFfmpegBin(env) : deps.ffmpegBin;
  const ffprobeBin = deps.ffprobeBin === undefined ? resolveFfprobeBin(env) : deps.ffprobeBin;
  const transcodeFn = typeof deps.transcodeFn === 'function' ? deps.transcodeFn : defaultTranscode;
  // 默认云端和本地转码都要探测媒体，只有测试注入的云转码函数可以省略 FFprobe。
  const needsProbe = transcodeFn === defaultTranscode || adapter?.local;
  if (!adapter || !ffmpegBin || (needsProbe && !ffprobeBin)) {
    return { skipped: true, reason: status.blockedReason || '缺少对象存储适配器或 ffmpeg/ffprobe，任务保留待重试' };
  }

  // L85：先回收过期租约，再 FIFO 认领
  await recoverStaleJobs();

  const job = await claimNextJob();
  if (!job) return { empty: true };

  // L100：写回必须携带认领时的持有者令牌；长任务期间按短于租约的周期自动续租。
  const owner = job.leaseOwner || null;
  const canPublish = async () => {
    const current = await TranscodeJob.findById(job._id).select('status leaseOwner leaseExpiresAt').lean();
    return current?.status === 'processing' && leaseHeldBy(current, owner);
  };
  // L102：本地通道真实产物先写「来源版本+租约」对应的暂存目录，提交时才发布
  const stageKey =
    adapter.local && owner
      ? `${String(job.sourceVersion || 'v').slice(0, 40)}-${owner}`
      : '';
  // autoRenew=false 用于复现续租未能运行（进程卡死/被阻塞）的场景；
  // 默认开启，长任务靠续租不被过期回收打断。
  const autoRenew = deps.autoRenew !== false && Boolean(owner);
  const renewTimer = autoRenew
    ? setInterval(() => {
        renewLease(job._id, owner).catch(() => {});
      }, Math.max(50, Math.floor(LEASE_MS / 4)))
    : null;
  if (renewTimer && typeof renewTimer.unref === 'function') renewTimer.unref();
  try {
    const outputs = await transcodeFn({ job, adapter, ffmpegBin, ffprobeBin, renditions: RENDITIONS, stageKey, canPublish });
    // L102：本地分档产物须先归档旧版、把暂存文件逐档改名为正式发布；
    // 提交前再次校验租约，迟到写回不得覆盖当前线上版本。
    if (stageKey && Array.isArray(outputs) && outputs.every((o) => isManagedLocalOutput(o.url))) {
      validateOutputs(outputs);
      const committed = (await canPublish()) && await commitRenditions({
        videoId: job.videoId, stageKey, outputs, previousOutputs: job.publishedOutputs, canPublish,
      });
      if (!committed) {
        await cleanupStagedRenditions(job.videoId, stageKey);
        return { state: 'lost-lease', jobId: String(job._id), reason: 'lease-lost-before-commit' };
      }
    } else if (stageKey) {
      await cleanupStagedRenditions(job.videoId, stageKey);
    }
    const done = await completeJob(job, { outputs, owner });
    if (!done) return { state: 'lost-lease', jobId: String(job._id), reason: 'lease-lost' };
    return { state: 'succeeded', jobId: String(job._id), outputs: done.outputs };
  } catch (err) {
    if (stageKey) await cleanupStagedRenditions(job.videoId, stageKey);
    const failed = await failJob(job, err, owner);
    if (!failed) {
      return { state: 'lost-lease', jobId: String(job._id), error: err.message };
    }
    return {
      state: failed.status === 'failed' ? 'failed' : 'retrying',
      jobId: String(job._id),
      error: err.message,
    };
  } finally {
    if (renewTimer) clearInterval(renewTimer);
  }
}

/** 低带宽清晰度选择：不超过带宽的最高档；都超带宽时取最低档。 */
function pickRendition(outputs, bandwidthKbps) {
  if (!Array.isArray(outputs) || !outputs.length) return null;
  const sorted = [...outputs].sort((a, b) => Number(a.height) - Number(b.height));
  const budget = Number(bandwidthKbps);
  let chosen = sorted[0];
  for (const item of sorted) {
    const bitrate = Number(item.bitrateKbps) || 0;
    if (bitrate <= budget) chosen = item;
  }
  return chosen;
}

/** 队列与环境状态（供 ops 探针使用）。 */
async function transcodeStatus(env = process.env) {
  const status = environmentStatus(env);
  const now = new Date();
  const graceCut = new Date(now.getTime() - RECOVER_GRACE_MS);
  const [pending, processing, succeeded, failed, staleProcessing] = await Promise.all([
    TranscodeJob.countDocuments({ status: 'pending' }),
    TranscodeJob.countDocuments({ status: 'processing' }),
    TranscodeJob.countDocuments({ status: 'succeeded' }),
    TranscodeJob.countDocuments({ status: 'failed' }),
    TranscodeJob.countDocuments(staleProcessingFilter(now, graceCut)),
  ]);
  return {
    configured: status.configured,
    driver: status.driver,
    local: !!status.local,
    ffmpeg: status.ffmpeg,
    ffprobe: status.ffprobe,
    blockedReason: status.blockedReason || '',
    pending,
    processing,
    staleProcessing,
    succeeded,
    failed,
    renditions: RENDITIONS.map((r) => r.name),
  };
}

module.exports = {
  RENDITIONS,
  LEASE_MS,
  RECOVER_GRACE_MS,
  enqueueTranscode,
  claimNextJob,
  recoverStaleJobs,
  renewLease,
  completeJob,
  failJob,
  runOnce,
  pickRendition,
  validateOutputs,
  environmentStatus,
  transcodeStatus,
  defaultTranscode,
};
