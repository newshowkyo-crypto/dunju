'use strict';

/**
 * G4 对象存储批准驱动与真实 S3 兼容协议回归。
 *
 * 本地合成 S3 端点校验：SigV4 授权头、x-amz-content-sha256、PUT/GET/HEAD/DELETE
 * 往返、预签名 GET、CDN 公开地址、错误语义（403/404）、发布清单与回滚。
 * 不使用任何真实云账户；真实桶验收仍登记 blocked。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  resolveObjectStorage,
  createS3Adapter,
  buildObjectKey,
  cdnCachePolicy,
  publishVersion,
  rollbackVersion,
  publishRenditionFiles,
  mimeForPath,
  releaseManifestKey,
  currentManifestKey,
} = require('../services/object-storage');

let server;
let port;
let objects;
let lastRequests;
let failureMode;

function startStub() {
  return new Promise((resolve) => {
    const instance = http.createServer((req, res) => {
      let body = Buffer.alloc(0);
      req.on('data', (chunk) => {
        body = Buffer.concat([body, chunk]);
      });
      req.on('end', () => {
        lastRequests.push({ method: req.method, url: req.url, headers: req.headers, body });
        if (failureMode === 'forbidden') {
          res.writeHead(403, { 'content-type': 'application/xml' });
          res.end('<Error><Code>AccessDenied</Code><Message>denied</Message></Error>');
          return;
        }
        if (failureMode === 'unauthorized') {
          res.writeHead(403, { 'content-type': 'application/xml' });
          res.end('<Error><Code>SignatureDoesNotMatch</Code><Message>bad signature</Message></Error>');
          return;
        }
        if (failureMode === 'missing-bucket') {
          res.writeHead(404, { 'content-type': 'application/xml' });
          res.end('<Error><Code>NoSuchBucket</Code><Message>no bucket</Message></Error>');
          return;
        }
        const key = decodeURIComponent(req.url.split('?')[0].replace(/^\/bucket\//, ''));
        if (req.method === 'PUT') {
          objects.set(key, body);
          res.writeHead(200, { etag: '"etag-1"' });
          res.end();
          return;
        }
        if (req.method === 'GET') {
          if (!objects.has(key)) {
            res.writeHead(404, { 'content-type': 'application/xml' });
            res.end('<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>');
            return;
          }
          res.writeHead(200, { 'content-type': 'application/octet-stream', etag: '"etag-1"' });
          res.end(objects.get(key));
          return;
        }
        if (req.method === 'HEAD') {
          if (!objects.has(key)) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { 'content-length': String(objects.get(key).length), etag: '"etag-1"' });
          res.end();
          return;
        }
        if (req.method === 'DELETE') {
          objects.delete(key);
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(405);
        res.end();
      });
    });
    instance.listen(0, '127.0.0.1', () => {
      port = instance.address().port;
      server = instance;
      resolve(instance);
    });
  });
}

before(async () => {
  objects = new Map();
  lastRequests = [];
  failureMode = '';
  await startStub();
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

function env(extra = {}) {
  return {
    OBJECT_STORAGE_DRIVER: 's3',
    OBJECT_STORAGE_BUCKET: 'media-test',
    OBJECT_STORAGE_REGION: 'us-east-1',
    OBJECT_STORAGE_ENDPOINT: `http://127.0.0.1:${port}`,
    OBJECT_STORAGE_ACCESS_KEY: 'AKIA_TEST_KEY',
    OBJECT_STORAGE_SECRET_KEY: 'secret-test-key-0123456789',
    ...extra,
  };
}

function adapter(envOverrides = {}, adapterOverrides = {}) {
  return createS3Adapter({
    driver: 's3',
    bucket: 'bucket',
    region: 'us-east-1',
    endpoint: `http://127.0.0.1:${port}`,
    accessKey: 'AKIA_TEST_KEY',
    secretKey: 'secret-test-key-0123456789',
    approved: true,
    ...adapterOverrides,
  });
}

test('批准门失败关闭：凭据齐全但批准字段非 true 时不得配置', () => {
  const withoutApproval = resolveObjectStorage(env());
  assert.equal(withoutApproval.configured, false);
  assert.match(withoutApproval.reason, /未获批准/);

  const spacesUnapproved = resolveObjectStorage(
    env({
      OBJECT_STORAGE_DRIVER: 'spaces',
      DO_SPACES_KEY: 'key',
      DO_SPACES_SECRET: 'secret',
      OBJECT_STORAGE_SPACES_NAME: 'space-test',
      OBJECT_STORAGE_S3_APPROVED: 'true',
    })
  );
  assert.equal(spacesUnapproved.configured, false);
  assert.match(spacesUnapproved.reason, /OBJECT_STORAGE_SPACES_APPROVED/);

  const approved = resolveObjectStorage(env({ OBJECT_STORAGE_S3_APPROVED: 'true' }));
  assert.equal(approved.configured, true);
  assert.equal(approved.driver, 's3');
  assert.equal(approved.bucket, 'media-test');
});

test('createS3Adapter 参数校验：驱动/批准/凭据缺失全部拒绝', () => {
  assert.equal(createS3Adapter({ driver: 'gcs', approved: true }).configured, false);
  assert.equal(createS3Adapter({ driver: 's3', bucket: 'b', approved: false }).configured, false);
  assert.equal(
    createS3Adapter({ driver: 's3', bucket: 'b', approved: true, accessKey: '', secretKey: '' }).configured,
    false
  );
});

test('真实 SigV4 PUT/GET/HEAD/DELETE 往返与公开/CDN 地址', async () => {
  objects.clear();
  const created = adapter();
  const put = await created.adapter.putObject({ key: 'a/b/hello.txt', body: Buffer.from('hello'), contentType: 'text/plain' });
  assert.equal(put.key, 'a/b/hello.txt');
  assert.ok(put.etag.length > 0);

  const request = lastRequests.find((item) => item.method === 'PUT' && item.url.startsWith('/bucket/a/b/hello.txt'));
  assert.ok(request, '应发出路径风格 PUT');
  assert.match(request.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\//);
  assert.equal(request.headers['x-amz-content-sha256'], crypto.createHash('sha256').update(Buffer.from('hello')).digest('hex'));
  assert.equal(request.headers['x-amz-date'].length, 16);

  const got = await created.adapter.getObject({ key: 'a/b/hello.txt' });
  assert.equal(got.body.toString('utf8'), 'hello');
  const head = await created.adapter.headObject({ key: 'a/b/hello.txt' });
  assert.equal(head.etag, '"etag-1"');

  const signed = created.adapter.presignedGetUrl('a/b/hello.txt', { expiresInSeconds: 300 });
  assert.match(signed, /X-Amz-Algorithm=AWS4-HMAC-SHA256/);
  assert.match(signed, /X-Amz-Signature=[0-9a-f]{64}/);
  assert.match(signed, /X-Amz-Expires=300/);

  assert.equal(created.adapter.publicUrl('a/b/hello.txt'), `http://127.0.0.1:${port}/bucket/a/b/hello.txt`);
  const cdn = adapter({}, { cdnBase: 'https://cdn.example.com/base/' });
  assert.equal(cdn.adapter.publicUrl('a/b/hello.txt'), 'https://cdn.example.com/base/a/b/hello.txt');
  assert.equal(cdn.adapter.cdnCachePolicy('private'), 'private, max-age=0, must-revalidate');
  assert.equal(cdn.adapter.cdnCachePolicy('public'), 'public, max-age=31536000, immutable');

  await created.adapter.deleteObject({ key: 'a/b/hello.txt' });
  assert.equal(await created.adapter.getObject({ key: 'a/b/hello.txt' }).then(() => false, (err) => err.code), 'NoSuchKey');
});

test('错误语义映射：403 AccessDenied / SignatureDoesNotMatch / 404 NoSuchBucket', async () => {
  for (const [mode, expected] of [
    ['forbidden', 'AccessDenied'],
    ['unauthorized', 'SignatureDoesNotMatch'],
    ['missing-bucket', 'NoSuchBucket'],
  ]) {
    failureMode = mode;
    const created = adapter();
    await assert.rejects(created.adapter.putObject({ key: 'probe.txt', body: Buffer.from('x') }), (err) => {
      assert.equal(err.code, expected);
      assert.equal(err.status, mode === 'missing-bucket' ? 404 : 403);
      return true;
    });
  }
  failureMode = '';
});

test('发布版本写 release + current 指针，回滚可恢复历史固定地址', async () => {
  objects.clear();
  const created = adapter();
  const videoId = 'sv:abc';
  const outputsV1 = [{ name: '720p', url: 'https://cdn.example.com/transcoded/sv:abc/720p.mp4', height: 720 }];
  const outputsV2 = [{ name: '720p', url: 'https://cdn.example.com/transcoded/releases/sv%3Aabc/v2.json', height: 720 }];

  const publishedV1 = await publishVersion({ adapter: created.adapter, videoId, sourceVersion: 'v1', outputs: outputsV1, visibility: 'private' });
  assert.equal(publishedV1.version, 'v1');
  assert.equal(releaseManifestKey(videoId, 'v1'), 'transcoded/releases/sv:abc/v1.json');
  const currentV1 = await created.adapter.getObject({ key: currentManifestKey(videoId) });
  assert.equal(JSON.parse(currentV1.body.toString('utf8')).version, 'v1');

  await publishVersion({ adapter: created.adapter, videoId, sourceVersion: 'v2', outputs: outputsV2, visibility: 'private' });
  const currentV2 = JSON.parse((await created.adapter.getObject({ key: currentManifestKey(videoId) })).body.toString('utf8'));
  assert.equal(currentV2.version, 'v2');

  const rolled = await rollbackVersion({ adapter: created.adapter, videoId, sourceVersion: 'v1' });
  assert.equal(rolled.version, 'v1');
  const currentRollback = JSON.parse((await created.adapter.getObject({ key: currentManifestKey(videoId) })).body.toString('utf8'));
  assert.equal(currentRollback.version, 'v1');
  assert.deepEqual(currentRollback.outputs, outputsV1);
});

test('publishRenditionFiles：逐档上传、保留 m4v 扩展、写版本清单与 CDN 地址', async () => {
  objects.clear();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g4-renditions-'));
  const mp4Path = path.join(tmp, '720p.mp4');
  const m4vPath = path.join(tmp, '480p.m4v');
  fs.writeFileSync(mp4Path, Buffer.from('fake-mp4-frames'));
  fs.writeFileSync(m4vPath, Buffer.from('fake-m4v-frames'));
  try {
    const created = adapter({}, { cdnBase: 'https://cdn.example.com' });
    const result = await publishRenditionFiles({
      adapter: created.adapter,
      videoId: 'sv:g4',
      sourceVersion: 'v7',
      files: [
        { rendition: '720p', filePath: mp4Path, bitrateKbps: 2500 },
        { rendition: '480p', filePath: m4vPath, bitrateKbps: 1000 },
      ],
      visibility: 'private',
      cdnBase: created.cdnBase,
    });
    assert.deepEqual(
      result.outputs.map((item) => item.name),
      ['720p', '480p']
    );
    const directory = new URL(result.outputs[0].url).pathname.split('/')[3];
    assert.match(directory, /^[a-f0-9-]{36}$/);
    const prefix = `transcoded/sv:g4/${directory}`;
    assert.equal(result.outputs[0].url, `https://cdn.example.com/${prefix}/720p.mp4`);
    assert.equal(result.outputs[1].url, `https://cdn.example.com/${prefix}/480p.m4v`);
    assert.ok(objects.has(`${prefix}/720p.mp4`));
    assert.ok(objects.has(`${prefix}/480p.m4v`));

    const manifest = JSON.parse(objects.get(currentManifestKey('sv:g4')).toString('utf8'));
    assert.equal(manifest.version, 'v7');
    assert.equal(manifest.visibility, 'private');
    assert.equal(manifest.outputs.length, 2);
    assert.equal(mimeForPath('a.m4v'), 'video/x-m4v');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('换源上传中断、重试和清单回滚均保留旧版实际媒体字节', async (t) => {
  objects.clear();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g4-rollback-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const videoId = 'sv:rollback';
  const created = adapter({}, { cdnBase: 'https://cdn.example.com' });
  const files = ['720p', '480p'].map((rendition) => ({
    rendition, filePath: path.join(tmp, `${rendition}.mp4`),
  }));
  const publish = (sourceVersion, target = created.adapter) => {
    for (const file of files) fs.writeFileSync(file.filePath, `${sourceVersion}-${file.rendition}`);
    return publishRenditionFiles({ adapter: target, videoId, sourceVersion, files, cdnBase: created.cdnBase });
  };
  const current = () => JSON.parse(objects.get(currentManifestKey(videoId)).toString());
  const frames = (outputs) => outputs.map(({ url }) => objects.get(new URL(url).pathname.slice(1)).toString());
  const first = await publish('v1');
  await assert.rejects(publish('v2', {
    ...created.adapter,
    async uploadFile(request) {
      if (request.key.endsWith('/480p.mp4')) throw new Error('injected upload failure');
      return created.adapter.uploadFile(request);
    },
  }), /injected upload failure/);
  assert.deepEqual(current(), first.manifest);
  assert.equal(objects.has(releaseManifestKey(videoId, 'v2')), false);
  assert.deepEqual(frames(current().outputs), ['v1-720p', 'v1-480p']);

  const second = await publish('v2');
  assert.deepEqual(frames(current().outputs), ['v2-720p', 'v2-480p']);
  assert.notEqual(first.outputs[0].url, second.outputs[0].url);
  await rollbackVersion({ adapter: created.adapter, videoId, sourceVersion: 'v1' });
  assert.deepEqual(current(), first.manifest);
  assert.deepEqual(frames(current().outputs), ['v1-720p', 'v1-480p']);
  assert.deepEqual(frames(second.outputs), ['v2-720p', 'v2-480p']);
});

test('buildObjectKey 丢弃越界段并规范化编码（保留同级合法段）', () => {
  assert.equal(buildObjectKey('a/', '/b/../c', 'd m', '..', 'e.f'), 'a/b/c/d%20m/e.f');
  assert.equal(buildObjectKey('sv:abc'), 'sv%3Aabc');
});
