'use strict';

/**
 * L67 SSR 公开投影结构契约。
 *
 * 目标：getServerSideProps 的首屏预取不得把浏览器 Authorization 透传给服务端，
 * 私有状态由客户端登录后刷新；server-fetch 只在显式收到 req 时才转发 Authorization。
 * 这是「私有字段不进入公开 HTML」的结构性回归，与 API 侧 V67 集成测试互补。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

// L73：series / episodes 已改用带失败原因的 fetchServerJsonResult，两者同属服务端预取。
function fetchServerJsonCalls(source) {
  return [...source.matchAll(/fetchServerJson(?:Result)?\(([\s\S]*?)\n\s*\);/g)].map((m) => m[0]);
}

test('server-fetch：Authorization 仅来自显式传入的 req（buildServerHeaders 统一构造）', () => {
  const src = read('lib/server-fetch.js');
  assert.match(src, /function buildServerHeaders\(\{ locale, region, req \} = \{\}\) \{/);
  assert.match(src, /const auth = req && req\.headers \? req\.headers\.authorization : null;/);
  assert.match(src, /if \(auth\) headers\.Authorization = auth;/);
});

test('SSR 页面预取调用不得携带 req（避免透传会话）', () => {
  const files = ['pages/index.js', 'pages/series/[id].js', 'pages/episodes/[slug].js'];
  for (const file of files) {
    const calls = fetchServerJsonCalls(read(file));
    assert.ok(calls.length > 0, `${file} 应保留服务端预取`);
    for (const call of calls) {
      assert.ok(
        !/\breq\b/.test(call),
        `${file} 的 fetchServerJson 调用不得包含 req：\n${call}`
      );
    }
  }
});

test('详情 / 播放页仍保留客户端静默刷新，保证本人体验', () => {
  const series = read('pages/series/[id].js');
  assert.match(series, /const \[loading, setLoading\] = useState\(!initialSeries\)/);
  assert.match(series, /useEffect\(\(\) => \{\s*loadSeries\(\);/);
  assert.match(series, /await fetchVideosForSeries\(seriesId, user\?\._id\);\s*if \(seq !== request\.current\) return;/);
  assert.doesNotMatch(series, /setLoading\(true\)/);
  const episode = read('pages/episodes/[slug].js');
  assert.match(episode, /loadVideos\(\{ silent: !!initialSeries \}\)/);
});
