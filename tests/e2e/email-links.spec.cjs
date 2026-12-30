'use strict';

/**
 * L81 邮件落地与恢复流程端到端（隔离矩阵 profile=email：api 18191 / admin 18192 / web 18193）。
 *
 * 覆盖：
 * - H5 公开入口页面（/verify-email、/reset-password）可从测试邮件链接打开且不回显令牌；
 * - 客户端验证改为显式 POST：GET 预览不消费，POST 一次性生效；
 * - 后台找回只走请求体，凭一次性 reset 令牌完成重置并撤销旧会话；
 * - 浏览器点击流（可选）：真实 Chromium 完成 H5 注册→登录→找回→重置→再登录，
 *   以及后台找回→重置→登录；未提供 Playwright 时该用例 skip，其余 HTTP/SSR 断言仍执行。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const harness = require('./harness.cjs');
const { boot, KEYS, ROOT, createTestConnection } = harness;

const PASSWORD = 'E2ePassw0rd!42';
const NEW_PASSWORD = 'E2eNewPassw0rd!43';

let stack;
let conn;

async function outboxRows() {
  const rows = await conn.collection('emailoutboxes').find({}).sort({ createdAt: 1 }).toArray();
  assert.ok(rows.every((row) => row.channel === 'test' && row.delivered === false), '邮件必须仅写入隔离收件箱');
  return rows.map((row) => ({
    to: row.to,
    purpose: row.purpose,
    text: String(row.text || ''),
    // L94：保留完整邮件地址，浏览器用例直接打开原始 URL，不再重拼。
    url: (String(row.text || '').match(/https?:\/\/[^\s]+/) || [])[0] || '',
    token: (String(row.text || '').match(/token=([^&\s]+)/) || [])[1] || '',
  }));
}

function loadPlaywright() {
  const candidates = [
    process.env.E2E_PLAYWRIGHT_PATH,
    path.join(ROOT, '_tmp_pw', 'node_modules', 'playwright'),
  ].filter(Boolean);
  for (const base of candidates) {
    try {
      return require(base);
    } catch {
      /* try next */
    }
  }
  try {
    return require('playwright');
  } catch {
    // L88：发布 CI 显式安装 Chromium；缺失浏览器视为未验收而非静默跳过。
    if (process.env.E2E_REQUIRE_BROWSER === '1') {
      throw new Error('CI 要求真实浏览器：未提供 Playwright（E2E_PLAYWRIGHT_PATH / tests/e2e/node_modules）');
    }
    return null;
  }
}

before(async () => {
  stack = await boot('email');
  conn = await createTestConnection(stack.mongoUri);
});

after(async () => {
  if (conn) await conn.close().catch(() => {});
  if (stack) await stack.stop();
});

test('L81 H5 验证页/重置页可公开打开且不回显令牌', async () => {
  const probeToken = 'probe_token_should_not_leak';
  const verifyRes = await fetch(`${stack.bases.frontend}/verify-email?token=${encodeURIComponent(probeToken)}`);
  assert.equal(verifyRes.status, 200);
  const verifyHtml = await verifyRes.text();
  assert.match(verifyHtml, /验证你的邮箱|Verify your email/i);
  assert.ok(!verifyHtml.includes(probeToken), '验证页不得回显令牌');

  const resetRes = await fetch(`${stack.bases.frontend}/reset-password?token=${encodeURIComponent(probeToken)}`);
  assert.equal(resetRes.status, 200);
  const resetHtml = await resetRes.text();
  assert.match(resetHtml, /重置密码|Reset password/i);
  assert.ok(!resetHtml.includes(probeToken), '重置页不得回显令牌');
});

test('L81 客户端验证 GET 不消费、POST 显式确认且一次性', async () => {
  const email = `l81_e2e_${Date.now()}@example.test`;
  const reg = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'L81 E2E', email, password: PASSWORD },
  });
  assert.equal(reg.json.status, true, JSON.stringify(reg.json));
  const userToken = reg.json.data.token;

  const resend = await stack.client('POST', '/user/resendVerificationEmail', { token: userToken, body: {} });
  assert.equal(resend.json.status, true);
  const record = (await outboxRows()).filter((r) => r.to === email && r.purpose === 'verify').slice(-1)[0];
  assert.ok(record && record.token, '测试收件箱应有 verify 链接');
  assert.ok(
    record.url.startsWith(`${stack.bases.frontend}/verify-email?token=`),
    'verify 链接必须完整来自配置的 H5 站点源'
  );

  // GET 仅提示，不得改变状态
  const preview = await stack.client('GET', `/user/verifyEmail?token=${encodeURIComponent(record.token)}`, { token: userToken });
  assert.equal(preview.json.status, false);
  let profile = await stack.client('GET', '/user/fetchProfile', { token: userToken });
  assert.equal(profile.json.data.emailVerified, false);

  const confirm = await stack.client('POST', '/user/verifyEmail', {
    token: userToken,
    body: { token: record.token, confirm: true },
  });
  assert.equal(confirm.json.status, true, JSON.stringify(confirm.json));
  profile = await stack.client('GET', '/user/fetchProfile', { token: userToken });
  assert.equal(profile.json.data.emailVerified, true);

  const reuse = await stack.client('POST', '/user/verifyEmail', {
    token: userToken,
    body: { token: record.token, confirm: true },
  });
  assert.equal(reuse.json.status, false, '验证令牌必须一次性');
});

test('L81 后台找回只认请求体，重置一次性且撤销旧会话', async () => {
  const email = `l81_admin_${Date.now()}@example.test`;
  // 直接用集合插入经 bcrypt 哈希的密码（模型绑定默认连接，隔离库由本进程连接管理）
  const bcrypt = harness.requireFromApi('bcryptjs');
  const hashed = await bcrypt.hash(PASSWORD, 10);
  const inserted = await conn.collection('admins').insertOne({
    name: 'L81 Admin',
    email,
    password: hashed,
    purchaseCode: '',
    sessionVersion: 0,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  assert.ok(inserted.insertedId);

  const login = await stack.admin('POST', '/admin/login', { body: { email, password: PASSWORD } });
  assert.equal(login.json.status, true, JSON.stringify(login.json));
  const oldSession = login.json.token;

  const before = (await outboxRows()).length;
  // query 携带邮箱不得触发任何投递/记录（服务端只认请求体）
  const viaQuery = await stack.admin('POST', `/admin/forgotPassword?email=${encodeURIComponent(email)}`, { body: {} });
  assert.equal(viaQuery.json.status, true);
  assert.equal((await outboxRows()).length, before, 'URL query 不得作为邮箱来源');

  const viaBody = await stack.admin('POST', '/admin/forgotPassword', { body: { email } });
  assert.equal(viaBody.json.status, true);
  const record = (await outboxRows()).filter((r) => r.to === email && r.purpose === 'reset').slice(-1)[0];
  assert.ok(record && record.token, '后台应签发 reset 令牌');
  assert.ok(
    record.url.startsWith(`${stack.bases.admin}/reset-password?token=`),
    '后台 reset 链接必须完整来自配置的 ADMIN_URL'
  );

  const reset = await stack.admin('POST', '/admin/resetPassword', {
    body: { token: record.token, newPassword: NEW_PASSWORD },
  });
  assert.equal(reset.json.status, true, JSON.stringify(reset.json));

  const oldStillValid = await stack.admin('GET', '/admin/getProfile', { token: oldSession });
  assert.notEqual(oldStillValid.json.status, true, '重置后旧后台会话必须失效');

  const reuse = await stack.admin('POST', '/admin/resetPassword', {
    body: { token: record.token, newPassword: 'AnotherE2e!44' },
  });
  assert.equal(reuse.json.status, false, '后台 reset 令牌必须一次性');

  const relogin = await stack.admin('POST', '/admin/login', { body: { email, password: NEW_PASSWORD } });
  assert.equal(relogin.json.status, true, '新密码必须可登录');
});

test('L94 三种邮件完整 URL 归属各自站点源，长 TLD 后台邮箱可提交', async () => {
  const email = `l94_url_${Date.now()}@example.test`;
  const reg = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'L94 Url', email, password: PASSWORD },
  });
  assert.equal(reg.json.status, true, JSON.stringify(reg.json));
  const userToken = reg.json.data.token;
  await stack.client('POST', '/user/resendVerificationEmail', { token: userToken, body: {} });
  await stack.client('POST', '/user/forgotPassword', { body: { email } });

  const bcrypt = harness.requireFromApi('bcryptjs');
  const adminEmail = `l94_url_admin_${Date.now()}@example.technology`;
  await conn.collection('admins').insertOne({
    name: 'L94 Long Tld Admin',
    email: adminEmail,
    password: await bcrypt.hash(PASSWORD, 10),
    purchaseCode: '',
    sessionVersion: 0,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const adminForgot = await stack.admin('POST', '/admin/forgotPassword', { body: { email: adminEmail } });
  assert.equal(adminForgot.json.status, true, '长 TLD 后台邮箱必须可经请求体提交');

  const rows = await outboxRows();
  const cases = [
    ['verify', email, 'verify', new URL(stack.bases.frontend).origin, '/verify-email'],
    ['client-reset', email, 'reset', new URL(stack.bases.frontend).origin, '/reset-password'],
    ['admin-reset', adminEmail, 'reset', new URL(stack.bases.admin).origin, '/reset-password'],
  ];
  for (const [label, to, purpose, origin, pathname] of cases) {
    const rec = rows.filter((r) => r.to === to && r.purpose === purpose).slice(-1)[0];
    assert.ok(rec && rec.url, `${label} 应在隔离收件箱留下完整链接`);
    const parsed = new URL(rec.url);
    assert.equal(parsed.origin, origin, `${label} 链接 origin 必须为配置站点源`);
    assert.equal(parsed.pathname, pathname, `${label} 链接路径必须正确`);
    assert.ok(parsed.searchParams.get('token'), `${label} 链接必须携带一次性令牌`);
  }
});

test('L81 浏览器点击流：H5 注册/登录/找回/重置与后台找回/重置', async (t) => {
  const playwright = loadPlaywright();
  if (!playwright) {
    t.skip('未提供 Playwright（E2E_PLAYWRIGHT_PATH 或 tests/e2e/_tmp_pw），跳过真机点击流');
    return;
  }

  const artifactDir = path.join(__dirname, '.artifacts');
  fs.mkdirSync(artifactDir, { recursive: true });
  // L94：允许指定本机已缓存的 Chromium 可执行文件，避免重复下载 headless shell。
  const launchOptions = { headless: true };
  if (process.env.E2E_CHROMIUM_EXECUTABLE) launchOptions.executablePath = process.env.E2E_CHROMIUM_EXECUTABLE;
  const browser = await playwright.chromium.launch(launchOptions);
  try {
    // ===== H5：注册 → 退出 → 找回 → 重置 → 新密码登录 =====
    const h5 = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await h5.newPage();
    const email = `l81_browser_${Date.now()}@example.test`;

    await page.goto('/login?redirect=/');
    await page.waitForSelector('#login-modal-overlay', { timeout: 15000 });
    const login = page.getByRole('dialog');
    await login.getByRole('button', { name: /^Register$|^注册$/ }).click();
    await login.locator('input[name=name]').fill('L81 Browser');
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', PASSWORD);
    await login.getByRole('button', { name: /^Register$|^注册$/ }).click();
    await page.waitForFunction(() => localStorage.getItem('user_token'), null, { timeout: 20000 });
    await page.screenshot({ path: path.join(artifactDir, 'l81-h5-logged-in.png'), fullPage: false });

    // L94：从测试收件箱取出完整 verify 地址，浏览器直接打开并显式确认（不重拼地址）。
    const storedToken = await page.evaluate(() => localStorage.getItem('user_token'));
    const resend = await stack.client('POST', '/user/resendVerificationEmail', { token: storedToken, body: {} });
    assert.equal(resend.json.status, true, JSON.stringify(resend.json));
    const verifyRecord = (await outboxRows()).filter((r) => r.to === email && r.purpose === 'verify').slice(-1)[0];
    assert.ok(verifyRecord && verifyRecord.url, 'H5 verify 完整链接应存在');
    assert.equal(new URL(verifyRecord.url).origin, new URL(stack.bases.frontend).origin);
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto(verifyRecord.url);
    await page.waitForSelector('button:has-text("确认验证"), button:has-text("Confirm verification")', {
      timeout: 15000,
    });
    await page.click('button:has-text("确认验证"), button:has-text("Confirm verification")');
    await page.waitForSelector('text=/邮箱已验证|Email verified/', { timeout: 15000 });
    await page.screenshot({ path: path.join(artifactDir, 'l94-h5-verify-done.png') });

    // 退出以便从公开入口走找回
    await page.evaluate(() => {
      localStorage.removeItem('user_token');
      localStorage.removeItem('user');
      localStorage.removeItem('isAuth');
    });
    await page.reload();
    await page.goto('/login?redirect=/');
    await page.waitForSelector('#login-modal-overlay');
    await page.click('button:has-text("Forgot password?"), button:has-text("忘记密码？")');
    await page.fill('input[type="email"]', email);
    await page.click('button:has-text("Send reset link"), button:has-text("发送重置链接")');
    await page.waitForSelector('text=/If that email exists|如果该邮箱存在|我们已发送重置指引/', { timeout: 10000 });
    await page.screenshot({ path: path.join(artifactDir, 'l81-h5-forgot-neutral.png') });

    const record = (await outboxRows()).filter((r) => r.to === email && r.purpose === 'reset').slice(-1)[0];
    assert.ok(record && record.token, 'H5 找回应产生 reset 链接');
    assert.equal(new URL(record.url).origin, new URL(stack.bases.frontend).origin, 'H5 reset 链接须来自 FRONTEND_URL');

    await page.goto(record.url);
    await page.fill('input[type="password"] >> nth=0', NEW_PASSWORD);
    await page.fill('input[type="password"] >> nth=1', NEW_PASSWORD);
    await page.click('button:has-text("Reset password"), button:has-text("重置密码")');
    await page.waitForSelector('text=/Password reset successfully|密码已重置/', { timeout: 15000 });
    await page.screenshot({ path: path.join(artifactDir, 'l81-h5-reset-done.png') });

    // 已用链接重放应拒绝，用户可以直接回到找回表单，首次重置的密码保持有效。
    await page.goto(record.url);
    await page.fill('input[name="password"]', PASSWORD);
    await page.fill('input[name="confirm"]', PASSWORD);
    const [replay] = await Promise.all([
      page.waitForResponse((res) => res.request().method() === 'POST' &&
        res.url().endsWith('/api/client/user/resetPassword')),
      page.click('button:has-text("Reset password"), button:has-text("重置密码")'),
    ]);
    assert.equal(replay.status(), 400);
    assert.equal((await replay.json()).code, 'INVALID_TOKEN');
    await page.getByRole('alert').filter({ hasText: /invalid or has expired|无效或已过期/ }).waitFor();
    await page.locator('a[href*="/login?mode=forgot"]').click();
    await page.locator('#login-modal-overlay input[type="email"]').waitFor();
    await page.getByRole('button', { name: /Send reset link|发送重置链接/ }).waitFor();
    assert.equal(await page.locator('#login-modal-overlay input[type="password"]').count(), 0);

    const former = await stack.client('POST', '/user/loginOrSignUp', {
      body: { intent: 'login', email, password: PASSWORD },
    });
    assert.equal(former.json.code, 'INVALID_CREDENTIALS', '重置完成后旧密码必须失效');
    const revoked = await stack.client('GET', '/user/fetchProfile', { token: storedToken });
    assert.equal(revoked.status, 401, '重置完成后旧会话必须失效');

    // 新密码登录
    await page.goto('/login?redirect=/');
    await page.waitForSelector('#login-modal-overlay');
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', NEW_PASSWORD);
    await page.click('button:has-text("Sign in"), button:has-text("登录")');
    await page.waitForFunction(() => Boolean(localStorage.getItem('user_token')), null, { timeout: 20000 });
    assert.ok(true, 'H5 重置后可用新密码登录');

    // ===== 后台：找回（请求体）→ 重置 → 登录 =====
    const admin = await browser.newContext({ baseURL: stack.bases.admin });
    const adminPage = await admin.newPage();
    const adminEmail = `l81_browser_admin_${Date.now()}@example.technology`;
    const bcrypt = harness.requireFromApi('bcryptjs');
    const adminHash = await bcrypt.hash(PASSWORD, 10);
    await conn.collection('admins').insertOne({
      name: 'L81 Browser Admin',
      email: adminEmail,
      password: adminHash,
      purchaseCode: '',
      sessionVersion: 0,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await adminPage.goto('/forgotPassword');
    await adminPage.fill('#loginEmail', adminEmail);
    await adminPage.click('button:has-text("发送邮件")');
    await adminPage.waitForSelector('text=/If that email exists|如果该邮箱存在|我们已发送重置指引/', { timeout: 10000 });
    await adminPage.screenshot({ path: path.join(artifactDir, 'l81-admin-forgot-body.png') });

    const adminRecord = (await outboxRows()).filter((r) => r.to === adminEmail && r.purpose === 'reset').slice(-1)[0];
    assert.ok(adminRecord && adminRecord.token, '后台找回应产生 reset 链接');
    assert.equal(
      new URL(adminRecord.url).origin,
      new URL(stack.bases.admin).origin,
      '后台 reset 链接须来自 ADMIN_URL'
    );

    await adminPage.goto(adminRecord.url);
    await adminPage.fill('#resetPassword', NEW_PASSWORD);
    await adminPage.fill('#resetConfirmPassword', NEW_PASSWORD);
    await adminPage.click('button:has-text("Reset password"), button:has-text("重置密码")');
    await adminPage.waitForURL('**/reset-password**', { timeout: 5000 }).catch(() => {});
    await adminPage.waitForSelector('text=/Password has been reset|密码已重置/', { timeout: 15000 });
    await adminPage.screenshot({ path: path.join(artifactDir, 'l81-admin-reset-done.png') });

    // 后台新密码登录
    await adminPage.goto('/');
    await adminPage.waitForSelector('#loginEmail', { timeout: 15000 });
    await adminPage.fill('#loginEmail', adminEmail);
    await adminPage.fill('input[type="password"]', NEW_PASSWORD);
    await adminPage.click('button:has-text("Sign in"), button:has-text("登录")');
    await adminPage.waitForFunction(
      () => sessionStorage.getItem('isAuth') === 'true',
      null,
      { timeout: 20000 }
    );
    await adminPage.screenshot({ path: path.join(artifactDir, 'l81-admin-logged-in.png') });

    await h5.close();
    await admin.close();
  } finally {
    await browser.close();
  }
});

test('L95 凭证页响应头：默认语言、地区语言、后台与代理入口一致', async () => {
  const probe = 'hdr_probe_should_not_leak';
  const expectSecurityHeaders = async (res, label) => {
    assert.equal(res.status, 200, `${label} 应可访问`);
    const cacheControl = res.headers.get('cache-control') || '';
    const referrerPolicy = res.headers.get('referrer-policy') || '';
    const robots = res.headers.get('x-robots-tag') || '';
    assert.match(cacheControl, /no-store/, `${label} Cache-Control 必须 no-store，实际 ${cacheControl}`);
    assert.equal(referrerPolicy, 'no-referrer', `${label} Referrer-Policy 必须为 no-referrer`);
    assert.match(robots, /noindex/, `${label} X-Robots-Tag 必须 noindex，实际 ${robots}`);
    return res.text();
  };

  // H5 默认语言与已启用地区语言（含旧别名前缀）
  for (const path of ['/verify-email', '/de-DE/reset-password', '/zh-Hant/verify-email', '/zht/reset-password']) {
    const html = await expectSecurityHeaders(
      await fetch(`${stack.bases.frontend}${path}?token=${encodeURIComponent(probe)}`),
      `H5 ${path}`
    );
    assert.ok(!html.includes(probe), `${path} 不得回显令牌`);
  }

  // 代理入口：带 X-Forwarded-* 的同一地址仍须输出安全头
  const proxied = await fetch(`${stack.bases.frontend}/verify-email?token=${encodeURIComponent(probe)}`, {
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'app.example.test' },
  });
  await expectSecurityHeaders(proxied, '代理后的 H5 verify');

  // 后台重置页
  const adminHtml = await expectSecurityHeaders(
    await fetch(`${stack.bases.admin}/reset-password?token=${encodeURIComponent(probe)}`),
    'admin reset'
  );
  assert.ok(!adminHtml.includes(probe), '后台重置页不得回显令牌');
});

test('L95 各语言凭证页无归因请求，正常页归因行为不受影响', async (t) => {
  const playwright = loadPlaywright();
  if (!playwright) {
    t.skip('未提供 Playwright，跳过真机归因停用验收');
    return;
  }
  const launchOptions = { headless: true };
  if (process.env.E2E_CHROMIUM_EXECUTABLE) launchOptions.executablePath = process.env.E2E_CHROMIUM_EXECUTABLE;
  const browser = await playwright.chromium.launch(launchOptions);
  try {
    const context = await browser.newContext({ baseURL: stack.bases.frontend });
    const page = await context.newPage();
    let attributionCount = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/client/attribution/event')) attributionCount += 1;
    });

    // 预先写入「分析已授权」记录：凭证页即便在授权态也必须零归因
    await page.goto('/login?redirect=/');
    await page.evaluate((raw) => localStorage.setItem('LumeDrama_consent_v1', raw), JSON.stringify({
      version: '2026-12-10.1',
      policyVersion: '',
      purposes: { necessary: true, analytics: true, ads: false },
      updatedAt: new Date().toISOString(),
      events: [],
    }));
    // 授权态下普通页必须先产生归因请求，证明构建与采集链路有效
    await page.goto('/?region=us');
    await page.waitForTimeout(1500);
    assert.ok(attributionCount >= 1, '正常页在授权态应产生归因请求（否则后续零请求断言无意义）');

    for (const path of [
      '/verify-email?token=probe',
      '/de-DE/reset-password?token=probe',
      '/zh-Hant/verify-email?token=probe',
      '/zht/reset-password?token=probe',
    ]) {
      const before = attributionCount;
      await page.goto(path);
      await page.waitForTimeout(800);
      assert.equal(attributionCount, before, `${path} 不得产生任何归因请求`);
    }
  } finally {
    await browser.close();
  }
});
