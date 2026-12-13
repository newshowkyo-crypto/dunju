'use strict';

/**
 * L50 运维探针（业务信号）：/api/ops/status。
 *
 * 鉴权：独立 OPS_TOKEN（请求头 x-ops-token），与后台 JWT 解耦，便于监控/CI 使用；
 * 未配置 OPS_TOKEN 时端点 fail-closed（503），错误/缺失令牌 401。
 *
 * 信号：数据库就绪、迁移版本与待应用迁移、近 24h 支付失败、退款失败、
 * 未决拒付、引用缺失的本地媒体。告警码与阈值集中在本文件，供监控手册引用。
 */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { checkDbReady } = require('../config/db');
const { migrations, MIGRATION_VERSION, readMigrationState } = require('../scripts/migrate');
// G1：OPS 令牌读取运行时投影（凭证中心 active 值优先，环境注入兜底）。
const { runtimeValue } = require('../lib/runtime-credentials');
const { parseUploadsPath, resolveUploadsFile } = require('../services/media-storage');

const router = express.Router();

const FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;
const UPLOADS_ROOT = path.join(__dirname, '..', 'uploads');

const ALERTS = {
  DB_NOT_READY: { level: 'critical', message: '数据库未就绪' },
  PAYMENT_FAILED: { level: 'warning', message: '近 24 小时存在失败支付流水' },
  REFUND_FAILED: { level: 'warning', message: '存在失败的退款记录' },
  DISPUTE_OPEN: { level: 'warning', message: '存在未处理的拒付' },
  MEDIA_MISSING: { level: 'warning', message: '存在引用缺失的本地媒体文件' },
  MIGRATION_PENDING: { level: 'warning', message: '存在未应用的迁移版本' },
  TRANSCODE_FAILED: { level: 'warning', message: '存在超过重试上限的转码任务' },
};

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

// 持有证明门禁：未配置即关闭，不做匿名降级。
// G1：令牌可来自「运维 · OPS Token」或「运维 · 监控令牌」任一生效投影。
router.use((req, res, next) => {
  const expected = [
    runtimeValue('ops', 'opsToken', 'OPS_TOKEN'),
    runtimeValue('ops', 'monitoringToken', 'MONITORING_TOKEN'),
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (expected.length === 0) {
    return res.status(503).json({ status: false, message: 'ops token not configured' });
  }
  const provided = req.headers['x-ops-token'];
  if (!provided || !expected.some((token) => safeEqual(provided, token))) {
    return res.status(401).json({ status: false, message: 'invalid ops token' });
  }
  return next();
});

function isLocalUploadRef(value) {
  return typeof value === 'string' && value.startsWith('/uploads/');
}

async function collectMediaRefs(db) {
  const refs = new Set();
  const videos = await db.collection('shortvideos').find({}, { projection: { videoImage: 1, videoUrl: 1 } }).limit(500).toArray();
  const series = await db.collection('movieseries').find({}, { projection: { banner: 1, thumbnail: 1 } }).limit(500).toArray();
  const harvest = (doc, fields) => {
    for (const field of fields) {
      const value = doc?.[field];
      if (isLocalUploadRef(value)) refs.add(value);
    }
  };
  videos.forEach((doc) => harvest(doc, ['videoImage', 'videoUrl']));
  series.forEach((doc) => harvest(doc, ['banner', 'thumbnail']));
  return refs;
}

router.get('/status', async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const conn = mongoose.connection;
    const database = conn?.db;
    if (!database) {
      return res.status(503).json({ status: false, message: 'database connection unavailable' });
    }

    const dbReady = await checkDbReady();
    const since = new Date(Date.now() - FAILURE_WINDOW_MS);

    const [failedPayments, totalPayments, failedRefunds, openDisputes, migrationState, mediaRefs] =
      await Promise.all([
        database.collection('paymenthistories').countDocuments({ status: 'failed', createdAt: { $gte: since } }),
        database.collection('paymenthistories').countDocuments({ createdAt: { $gte: since } }),
        database.collection('refundrecords').countDocuments({ status: 'failed' }),
        database.collection('disputerecords').countDocuments({ status: 'open' }),
        readMigrationState(database),
        collectMediaRefs(database),
      ]);

    // L49：转码队列摘要（复用同一告警通道）
    const { transcodeStatus } = require('../workers/transcode');
    const transcode = await transcodeStatus();

    let missingMedia = 0;
    for (const ref of mediaRefs) {
      const rel = ref.replace(/^\/uploads\//, '');
      const abs = path.join(UPLOADS_ROOT, rel);
      if (!abs.startsWith(UPLOADS_ROOT + path.sep)) continue;
      try {
        if (!fs.statSync(abs).isFile()) missingMedia += 1;
      } catch {
        missingMedia += 1;
      }
    }

    const alerts = [];
    if (!dbReady) alerts.push({ code: 'DB_NOT_READY', ...ALERTS.DB_NOT_READY });
    if (failedPayments > 0) alerts.push({ code: 'PAYMENT_FAILED', ...ALERTS.PAYMENT_FAILED });
    if (failedRefunds > 0) alerts.push({ code: 'REFUND_FAILED', ...ALERTS.REFUND_FAILED });
    if (openDisputes > 0) alerts.push({ code: 'DISPUTE_OPEN', ...ALERTS.DISPUTE_OPEN });
    if (missingMedia > 0) alerts.push({ code: 'MEDIA_MISSING', ...ALERTS.MEDIA_MISSING });
    if (migrationState.applied.length < migrations.length) {
      alerts.push({ code: 'MIGRATION_PENDING', ...ALERTS.MIGRATION_PENDING });
    }
    if (transcode.failed > 0) {
      alerts.push({ code: 'TRANSCODE_FAILED', ...ALERTS.TRANSCODE_FAILED });
    }

    res.json({
      status: true,
      data: {
        generatedAt: new Date().toISOString(),
        dbReady,
        migration: {
          version: MIGRATION_VERSION,
          applied: migrationState.applied.length,
          pending: Math.max(migrations.length - migrationState.applied.length, 0),
        },
        payments: { failed24h: failedPayments, total24h: totalPayments },
        refunds: { failed: failedRefunds },
        disputes: { open: openDisputes },
        media: { checked: mediaRefs.size, missing: missingMedia },
        transcode: {
          configured: transcode.configured,
          pending: transcode.pending,
          processing: transcode.processing,
          staleProcessing: transcode.staleProcessing,
          failed: transcode.failed,
        },
        alerts,
      },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L49：转码队列与环境状态（未配置对象存储/ffmpeg 时给出阻塞原因，不静默假装成功）
router.get('/transcode', async (req, res) => {
  try {
    const { transcodeStatus } = require('../workers/transcode');
    res.json({ status: true, data: await transcodeStatus() });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L85：任务明细入口——按状态过滤、限制条数，供排障定位单条卡住的任务
router.get('/transcode/jobs', async (req, res) => {
  try {
    const TranscodeJob = require('../models/TranscodeJob');
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const [jobs, total] = await Promise.all([
      TranscodeJob.find(filter)
        .sort({ updatedAt: -1 })
        .limit(limit)
        .select('videoId status attempts maxAttempts sourceVersion lastError createdAt updatedAt leaseExpiresAt')
        .lean(),
      TranscodeJob.countDocuments(filter),
    ]);
    res.json({ status: true, data: { jobs, total } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L101：缺失/失败入队的恢复入口——只重试已有台账身份，幂等且不会复制文件。
router.post('/transcode/enqueue', async (req, res) => {
  try {
    const { uploadUrl, videoId, inputKey, sourceVersion } = req.body || {};
    let vid = typeof videoId === 'string' ? videoId.trim() : '';
    let key = typeof inputKey === 'string' ? inputKey.trim() : '';
    let ver = typeof sourceVersion === 'string' ? sourceVersion.trim() : '';

    if (!vid && typeof uploadUrl === 'string' && uploadUrl.trim()) {
      const rel = parseUploadsPath(uploadUrl.trim());
      const abs = rel == null ? null : resolveUploadsFile(rel);
      if (!abs || !fs.existsSync(abs)) {
        return res.status(400).json({ status: false, message: 'invalid uploadUrl' });
      }
      vid = `media:/uploads/${rel}`;
      key = `/uploads/${rel}`;
      try {
        const stat = fs.statSync(abs);
        ver = `${stat.size}:${stat.mtimeMs}`;
      } catch {
        ver = key;
      }
    }

    if (!/^((sv|media):).{1,128}$/.test(vid) || !key || key.length > 512) {
      return res.status(400).json({ status: false, message: 'videoId/inputKey invalid' });
    }
    if (!ver) ver = key;

    const worker = require('../workers/transcode');
    const result = await worker.enqueueTranscode({ videoId: vid, inputKey: key, sourceVersion: ver });
    res.json({
      status: true,
      data: {
        videoId: result.job.videoId,
        status: result.job.status,
        duplicate: result.duplicate === true,
        reason: result.reason || '',
      },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
module.exports.ALERTS = ALERTS;
module.exports.FAILURE_WINDOW_MS = FAILURE_WINDOW_MS;
