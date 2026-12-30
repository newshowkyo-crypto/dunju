'use strict';

/**
 * L49/G4 对象存储解析与真实 S3 兼容适配器（fail-closed + 批准驱动）。
 *
 * 支持 S3 / Cloudflare R2 / DigitalOcean Spaces 三类 S3 兼容对象存储：
 * - 自实现 AWS SigV4 签名（PUT/GET/HEAD/DELETE/预签名 GET），不依赖云厂商 SDK；
 * - 运行时必须同时满足「凭据齐全」与「后台批准字段=true」才 configured，否则一律失败关闭；
 * - 提供 CDN 公开地址、私有短时签名 URL、上传/下载/列举/发布清单/回滚清单等转码链路原语。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');

const DRIVERS = new Set(['s3', 'r2', 'spaces']);
const APPROVAL_ENV = {
  s3: 'OBJECT_STORAGE_S3_APPROVED',
  r2: 'OBJECT_STORAGE_S3_APPROVED',
  spaces: 'OBJECT_STORAGE_SPACES_APPROVED',
};
const DEFAULT_REGIONS = { s3: 'us-east-1', r2: 'auto', spaces: 'nyc3' };
const MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

function isTrue(value) {
  return String(value ?? '').trim().toLowerCase() === 'true';
}

/** 规范化对象 key：去首尾斜杠、逐段百分号编码，拒绝越界段。 */
function buildObjectKey(...segments) {
  const parts = segments
    .flatMap((segment) => String(segment || '').split('/'))
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..');
  return parts.map((part) => encodeURIComponent(part)).join('/');
}

/** RFC 3986 编码（S3 签名要求 ~ 不转义）。 */
function uriEncode(value, encodeSlash = true) {
  let out = '';
  const text = String(value == null ? '' : value);
  for (const ch of Buffer.from(text, 'utf8')) {
    if (
      (ch >= 0x41 && ch <= 0x5a) ||
      (ch >= 0x61 && ch <= 0x7a) ||
      (ch >= 0x30 && ch <= 0x39) ||
      ch === 0x2d || ch === 0x2e || ch === 0x5f || ch === 0x7e
    ) {
      out += String.fromCharCode(ch);
    } else if (ch === 0x2f && !encodeSlash) {
      out += '/';
    } else {
      out += `%${ch.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

/** CDN 缓存策略：私有资源绝不长缓存跨授权边界复用。 */
function cdnCachePolicy(visibility) {
  return visibility === 'private'
    ? 'private, max-age=0, must-revalidate'
    : 'public, max-age=31536000, immutable';
}

function mimeForPath(key) {
  const lower = String(key || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  return (dot >= 0 && MIME_BY_EXT[lower.slice(dot)]) || 'application/octet-stream';
}

// ===== SigV4 =====

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function signingKey(secret, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secret}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

function parseEndpoint(endpoint, driver, bucket, region, accountId, spaceName) {
  let base = String(endpoint || '').trim().replace(/\/+$/, '');
  let pathStyle = true;
  if (!base) {
    if (driver === 's3') {
      base = `https://s3.${region}.amazonaws.com`;
      pathStyle = true; // 统一路径风格，签名与公开地址主机一致（R2/Spaces/S3 均支持）
    } else if (driver === 'r2') {
      if (!accountId) return { error: 'R2 缺少 accountId' };
      base = `https://${accountId}.r2.cloudflarestorage.com`;
    } else if (driver === 'spaces') {
      if (!spaceName) return { error: 'Spaces 缺少 spaceName' };
      base = `https://${spaceName}.${region}.digitaloceanspaces.com`;
      pathStyle = false;
    } else {
      return { error: `不支持的对象存储驱动：${driver}` };
    }
  }
  const url = new URL(base);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { error: `对象存储 endpoint 协议无效：${url.protocol}` };
  }
  return { baseUrl: base, url, pathStyle };
}

function canonicalHeaders(host, amzDate, payloadHash, extra = {}) {
  const headers = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extra,
  };
  const names = Object.keys(headers)
    .map((name) => name.toLowerCase())
    .sort();
  return {
    canonical: names.map((name) => `${name}:${String(headers[name]).trim()}`).join('\n'),
    signed: names.join(';'),
  };
}

function buildSignedRequest({
  method,
  host,
  canonicalUri,
  canonicalQuery,
  payloadHash,
  amzDate,
  accessKey,
  secretKey,
  region,
  extraHeaders = {},
}) {
  const { canonical, signed } = canonicalHeaders(host, amzDate, payloadHash, extraHeaders);
  const canonicalRequest = [method, canonicalUri, canonicalQuery, canonical, '', signed, payloadHash].join('\n');
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(secretKey, dateStamp, region, 's3'))
    .update(stringToSign)
    .digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  return { authorization, signedHeaders: signed, canonicalRequest, stringToSign };
}

/** 解析错误响应为稳定的 S3 语义错误码。 */
async function errorFromResponse(res, bodyBuffer) {
  const text = bodyBuffer ? bodyBuffer.toString('utf8') : '';
  let code = '';
  let message = '';
  const codeMatch = /<Code>([^<]+)<\/Code>/.exec(text);
  const messageMatch = /<Message>([^<]*)<\/Message>/.exec(text);
  if (codeMatch) code = codeMatch[1];
  if (messageMatch) message = messageMatch[1];
  if (!code && res.status === 403) code = 'AccessDenied';
  if (!code && res.status === 404) code = 'NotFound';
  if (!code) code = `HTTP_${res.status}`;
  const err = new Error(`${code}${message ? `: ${message}` : ''}`);
  err.code = code;
  err.status = res.status;
  return err;
}

/**
 * 创建 S3 兼容适配器。
 * @param {object} options
 * @param {'s3'|'r2'|'spaces'} options.driver
 * @param {boolean} options.approved 批准门：调用方必须确认后台批准字段已为 true
 */
function createS3Adapter({
  driver,
  bucket,
  region,
  endpoint,
  accessKey,
  secretKey,
  accountId,
  spaceName,
  cdnBase = '',
  approved = false,
  forcePathStyle = null,
  timeoutMs = 15000,
} = {}) {
  const resolvedDriver = String(driver || '').trim().toLowerCase();
  if (!DRIVERS.has(resolvedDriver)) {
    return { configured: false, driver: resolvedDriver, reason: `不支持的对象存储驱动：${driver || '(空)'}` };
  }
  if (!approved) {
    return { configured: false, driver: resolvedDriver, reason: '未获批准：后台批准字段未启用（s3Approved/spacesApproved）' };
  }
  const targetBucket =
    resolvedDriver === 'spaces' ? String(spaceName || bucket || '').trim() : String(bucket || '').trim();
  if (!targetBucket) {
    return { configured: false, driver: resolvedDriver, reason: `缺少 Bucket/Space 名称` };
  }
  const targetRegion = String(region || DEFAULT_REGIONS[resolvedDriver] || 'us-east-1').trim();
  const keyId = String(accessKey || '').trim();
  const keySecret = String(secretKey || '').trim();
  if (!keyId || !keySecret) {
    return { configured: false, driver: resolvedDriver, reason: '缺少 Access Key / Secret Key' };
  }
  const parsed = parseEndpoint(endpoint, resolvedDriver, targetBucket, targetRegion, accountId, spaceName);
  if (parsed.error) return { configured: false, driver: resolvedDriver, reason: parsed.error };

  const pathStyle = forcePathStyle === null ? parsed.pathStyle : Boolean(forcePathStyle);
  const host = parsed.url.host;
  const baseOrigin = `${parsed.url.protocol}//${parsed.url.host}`;
  const bucketPrefix = pathStyle ? `/${uriEncode(targetBucket)}` : '';

  function requestTarget(key) {
    const encodedKey = String(key || '')
      .split('/')
      .filter((part) => part !== '' && part !== '.' && part !== '..')
      .map((part) => uriEncode(part, false))
      .join('/');
    const path = `${bucketPrefix}/${encodedKey}`;
    if (!pathStyle) {
      // 虚拟托管：bucket 已在 host，需把解析出的 host 换成 bucket.host
      const virtualHost = `${targetBucket}.${host}`;
      return { path: `/${encodedKey}`, host: virtualHost };
    }
    return { path: path === '/' ? '/' : path, host };
  }

  async function signedFetch(method, key, { body = null, query = {}, headers = {}, raw = false } = {}) {
    const target = requestTarget(key);
    const payload = body == null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    const payloadHash = sha256Hex(payload);
    // x-amz-date 必须是 YYYYMMDDTHHMMSSZ（16 位），秒不可被截断。
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const sortedQuery = Object.keys(query)
      .sort()
      .map((name) => ({ name: uriEncode(name), value: uriEncode(query[name]) }))
      .filter((item) => item.value !== undefined && item.value !== null);
    const canonicalQuery = sortedQuery.map((item) => `${item.name}=${item.value}`).join('&');
    const extraHeaders = { ...headers };
    if (payload.length > 0 && !extraHeaders['content-type']) extraHeaders['content-type'] = 'application/octet-stream';
    const { authorization } = buildSignedRequest({
      method,
      host: target.host,
      canonicalUri: uriEncode(target.path, false),
      canonicalQuery,
      payloadHash,
      amzDate,
      accessKey: keyId,
      secretKey: keySecret,
      region: targetRegion,
      extraHeaders,
    });
    const url = `${baseOrigin}${target.path}${canonicalQuery ? `?${canonicalQuery}` : ''}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 15000));
    let res;
    try {
      res = await fetch(url, {
        method,
        signal: controller.signal,
        headers: {
          ...extraHeaders,
          host: target.host,
          'x-amz-content-sha256': payloadHash,
          'x-amz-date': amzDate,
          authorization,
        },
        body: method === 'GET' || method === 'HEAD' || body == null ? undefined : payload,
      });
    } catch (err) {
      clearTimeout(timer);
      const code = String(err?.cause?.code || err?.code || '').toUpperCase();
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        const dnsErr = new Error(`对象存储 DNS 解析失败：${err.message}`);
        dnsErr.code = 'ENOTFOUND';
        throw dnsErr;
      }
      if (code === 'ABORT_ERR' || /aborted|timeout/i.test(String(err?.message))) {
        const timeoutErr = new Error(`对象存储请求超时：${err.message}`);
        timeoutErr.code = 'ETIMEDOUT';
        throw timeoutErr;
      }
      throw err;
    }
    clearTimeout(timer);
    const responseBody = Buffer.from(await res.arrayBuffer());
    if (!res.ok) throw await errorFromResponse(res, responseBody);
    return raw ? responseBody : { body: responseBody, contentType: res.headers.get('content-type') || '', etag: res.headers.get('etag') || '' };
  }

  /** 预签名 GET：私有对象经 CDN/源站换取短时地址，不含长期凭证。 */
  function presignedGetUrl(key, { expiresInSeconds = 900, responseContentDisposition = '', cdnBase: cdn } = {}) {
    const seconds = Math.max(60, Math.min(7 * 24 * 3600, Number(expiresInSeconds) || 900));
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const dateStamp = amzDate.slice(0, 8);
    const scope = `${dateStamp}/${targetRegion}/s3/aws4_request`;
    const query = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${keyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(seconds),
      'X-Amz-SignedHeaders': 'host',
    };
    if (responseContentDisposition) query['response-content-disposition'] = responseContentDisposition;
    const target = requestTarget(key);
    const canonicalQuery = Object.keys(query)
      .sort()
      .map((name) => `${uriEncode(name)}=${uriEncode(query[name])}`)
      .join('&');
    const { canonical, signed } = canonicalHeaders(target.host, amzDate, 'UNSIGNED-PAYLOAD');
    const canonicalRequest = ['GET', uriEncode(target.path, false), canonicalQuery, canonical, '', signed, 'UNSIGNED-PAYLOAD'].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = crypto
      .createHmac('sha256', signingKey(keySecret, dateStamp, targetRegion, 's3'))
      .update(stringToSign)
      .digest('hex');
    const base = cdn || cdnBase || baseOrigin;
    const origin = pathStyle || cdn || cdnBase ? base.replace(/\/+$/, '') : `${base}/${targetBucket}`;
    return `${origin}${target.path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  function publicUrl(key, { visibility = 'public', cdnBase: cdn } = {}) {
    const origin = String(cdn ?? cdnBase ?? '').trim().replace(/\/+$/, '');
    const rawKey = String(key || '').split('/').filter(Boolean).join('/');
    if (origin) return `${origin}/${rawKey}`;
    const target = requestTarget(key);
    return `${baseOrigin}${target.path}`;
  }

  const adapter = {
    driver: resolvedDriver,
    bucket: targetBucket,
    region: targetRegion,
    cdnBase: String(cdnBase || '').trim(),
    local: false,
    async putObject({ key, body, contentType = '', cacheControl = '' }) {
      const result = await signedFetch('PUT', key, {
        body,
        headers: {
          'content-type': contentType || mimeForPath(key),
          ...(cacheControl ? { 'cache-control': cacheControl } : {}),
        },
      });
      return { key, etag: result.etag, size: body == null ? 0 : Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body) };
    },
    async getObject({ key }) {
      const result = await signedFetch('GET', key, { raw: false });
      return {
        body: result.body,
        contentType: result.contentType,
        etag: result.etag,
        contentLength: result.body.length,
      };
    },
    async headObject({ key }) {
      const result = await signedFetch('HEAD', key);
      return { key, contentLength: 0, etag: result.etag, contentType: result.contentType || mimeForPath(key) };
    },
    async deleteObject({ key }) {
      await signedFetch('DELETE', key);
      return { key, deleted: true };
    },
    async listObjects({ prefix = '', maxKeys = 1000 } = {}) {
      const xml = await signedFetch('GET', '', {
        raw: true,
        query: { 'list-type': '2', prefix, 'max-keys': String(Math.max(1, Math.min(1000, Number(maxKeys) || 1000))) },
      });
      const text = xml.toString('utf8');
      const keys = [...text.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(text);
      return { keys, truncated };
    },
    presignedGetUrl,
    publicUrl,
    cdnCachePolicy,
    async downloadTo({ key, destination }) {
      const result = await adapter.getObject({ key });
      fs.mkdirSync(require('node:path').dirname(destination), { recursive: true });
      fs.writeFileSync(destination, result.body);
      return { key, destination, size: result.body.length };
    },
    async uploadFile({ key, filePath, contentType = '', cacheControl = '' }) {
      const body = fs.readFileSync(filePath);
      const result = await adapter.putObject({ key, body, contentType: contentType || mimeForPath(filePath), cacheControl });
      return { ...result, filePath };
    },
  };

  return {
    configured: true,
    driver: resolvedDriver,
    bucket: targetBucket,
    region: targetRegion,
    endpoint: baseOrigin,
    pathStyle,
    cdnBase: String(cdnBase || '').trim(),
    adapter,
  };
}

/** 转码发布清单键：按来源版本保存不可变发布，当前指针单独更新（可回滚）。 */
// 对象存储内部 key 统一为“原始段”，仅在 HTTP 边界由 requestTarget/publicUrl 编码，
// 避免 videoId 的冒号在签名与公开地址之间被二次编码。
function objectKey(...segments) {
  return segments
    .flatMap((segment) => String(segment || '').split('/'))
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..')
    .join('/');
}

function releaseManifestKey(videoId, sourceVersion) {
  return objectKey('transcoded', 'releases', String(videoId), `${String(sourceVersion || 'v')}.json`);
}

function currentManifestKey(videoId) {
  return objectKey('transcoded', String(videoId), 'current.json');
}

async function readJson(adapter, key, fallback) {
  try {
    const result = await adapter.getObject({ key });
    return JSON.parse(result.body.toString('utf8'));
  } catch (err) {
    if (err.code === 'NotFound' || err.code === 'NoSuchKey') return fallback;
    throw err;
  }
}

/** 先写来源版本清单，再更新 current 指针。同一来源重试会重写该版本清单。 */
async function publishVersion({ adapter, videoId, sourceVersion, outputs, visibility = 'private', canPublish }) {
  const releaseKey = releaseManifestKey(videoId, sourceVersion);
  const manifest = {
    version: String(sourceVersion || ''),
    videoId: String(videoId),
    visibility,
    outputs: Array.isArray(outputs) ? outputs : [],
    publishedAt: new Date().toISOString(),
  };
  const body = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  for (const key of [releaseKey, currentManifestKey(videoId)]) {
    if (canPublish && !(await canPublish())) throw new Error('转码任务已失去租约，停止发布清单');
    await adapter.putObject({
      key,
      body,
      contentType: 'application/json',
      cacheControl: 'private, max-age=0, must-revalidate',
    });
  }
  return manifest;
}

/** 回滚到指定历史版本：优先读 release 清单，缺失时用提供的输出重建指针。 */
async function rollbackVersion({ adapter, videoId, sourceVersion, outputs }) {
  const releaseKey = releaseManifestKey(videoId, sourceVersion);
  const manifest = await readJson(adapter, releaseKey, null);
  const next = manifest || {
    version: String(sourceVersion || ''),
    videoId: String(videoId),
    visibility: 'private',
    outputs: Array.isArray(outputs) ? outputs : [],
    rolledBackAt: new Date().toISOString(),
  };
  await adapter.putObject({
    key: currentManifestKey(videoId),
    body: Buffer.from(JSON.stringify(next, null, 2), 'utf8'),
    contentType: 'application/json',
    cacheControl: 'private, max-age=0, must-revalidate',
  });
  return next;
}

/**
 * 运行时解析（fail-closed）：driver + 凭据 + 后台批准字段全部就绪才返回 configured。
 */
function resolveObjectStorage(env = process.env) {
  const driver = String(env.OBJECT_STORAGE_DRIVER || '').trim().toLowerCase();
  if (!driver) {
    return { configured: false, driver: '', reason: 'OBJECT_STORAGE_DRIVER 未配置' };
  }
  if (!DRIVERS.has(driver)) {
    return {
      configured: false,
      driver,
      reason: `不支持的对象存储驱动：${driver}（仅支持 ${[...DRIVERS].join(' / ')}）`,
    };
  }
  const approvalFlag = APPROVAL_ENV[driver];
  if (!isTrue(env[approvalFlag])) {
    return {
      configured: false,
      driver,
      reason: `未获批准：${approvalFlag} 不为 true（后台 s3Approved/spacesApproved 未启用）`,
    };
  }
  const credential =
    driver === 'spaces'
      ? Boolean(env.DO_SPACES_KEY && env.DO_SPACES_SECRET)
      : Boolean(env.OBJECT_STORAGE_ACCESS_KEY && env.OBJECT_STORAGE_SECRET_KEY);
  if (!credential) {
    return { configured: false, driver, reason: `${driver} 驱动已批准但缺少凭据（OBJECT_STORAGE_ACCESS_KEY/SECRET_KEY 或 DO_SPACES_*）` };
  }
  const created = createS3Adapter({
    driver,
    bucket: env.OBJECT_STORAGE_BUCKET,
    region: env.OBJECT_STORAGE_REGION,
    endpoint: env.OBJECT_STORAGE_ENDPOINT,
    accessKey: driver === 'spaces' ? env.DO_SPACES_KEY : env.OBJECT_STORAGE_ACCESS_KEY,
    secretKey: driver === 'spaces' ? env.DO_SPACES_SECRET : env.OBJECT_STORAGE_SECRET_KEY,
    accountId: env.OBJECT_STORAGE_R2_ACCOUNT_ID,
    spaceName: env.OBJECT_STORAGE_SPACES_NAME || env.OBJECT_STORAGE_BUCKET,
    cdnBase: env.CDN_BASE_URL || '',
    approved: true,
  });
  if (!created.configured) return { configured: false, driver, reason: created.reason };
  return {
    configured: true,
    driver,
    bucket: created.bucket,
    region: created.region,
    endpoint: created.endpoint,
    pathStyle: created.pathStyle,
    cdnBase: created.cdnBase,
    adapter: created.adapter,
  };
}

/** 便捷入口：直接取可用适配器；未配置返回 null。 */
function createObjectStorageAdapter(env = process.env) {
  const resolved = resolveObjectStorage(env);
  return resolved.configured ? resolved.adapter : null;
}

const RENDITION_HEIGHTS = { '240p': 240, '480p': 480, '720p': 720, '1080p': 1080 };

/**
 * G4：把本地已转码档位文件发布到对象存储（私有可见性 + 版本清单 + current 指针）。
 * files 项：{ rendition:'720p', filePath:'/abs/....mp4'|'....m4v', bitrateKbps?:number }
 * 输出：可直接写入 TranscodeJob.publishedOutputs 的绝对地址列表与发布清单。
 */
async function publishRenditionFiles({ adapter, videoId, sourceVersion, files, visibility = 'private', cdnBase = '', canPublish }) {
  if (!adapter || typeof adapter.putObject !== 'function') throw new Error('缺少对象存储适配器');
  const list = Array.isArray(files) ? files.filter((item) => item && item.filePath) : [];
  if (list.length === 0) throw new Error('没有可发布的转码产物');

  // 每次发布（包括重试）独占一组对象，上传中断时旧清单仍能读取原来的字节。
  const uploadId = crypto.randomUUID();
  const outputs = [];
  for (const item of list) {
    const rendition = String(item.rendition || '');
    if (!RENDITION_HEIGHTS[rendition]) throw new Error(`未知档位: ${rendition}`);
    const ext = /\.(m4v|mp4)$/i.test(String(item.filePath)) && /\.m4v$/i.test(String(item.filePath)) ? '.m4v' : '.mp4';
    const key = objectKey('transcoded', String(videoId), uploadId, `${rendition}${ext}`);
    const uploaded = await adapter.uploadFile({
      key,
      filePath: item.filePath,
      cacheControl: visibility === 'private' ? 'private, max-age=0, must-revalidate' : 'public, max-age=31536000, immutable',
    });
    outputs.push({
      name: rendition,
      height: RENDITION_HEIGHTS[rendition],
      url: adapter.publicUrl(uploaded.key, { visibility, cdnBase }),
      bitrateKbps: Number(item.bitrateKbps) || 0,
    });
  }

  const manifest = await publishVersion({
    adapter,
    videoId,
    sourceVersion,
    outputs,
    visibility,
    canPublish,
  });
  return { outputs, manifest };
}

module.exports = {
  DRIVERS,
  resolveObjectStorage,
  createS3Adapter,
  createObjectStorageAdapter,
  buildObjectKey,
  uriEncode,
  cdnCachePolicy,
  mimeForPath,
  releaseManifestKey,
  currentManifestKey,
  publishVersion,
  rollbackVersion,
  publishRenditionFiles,
  RENDITION_HEIGHTS,
  APPROVAL_ENV,
};
