// S0 夹具的公共驱动层：用本机已安装的 Playwright（随 @iwsdk/vite-plugin-dev /
// @drawcall/uikitml 传递依赖，未新增任何 package.json 依赖）连接 Vite dev
// server，打开游戏页面，等 dev-only 夹具就绪后把控制权交给调用方。
//
// 用法：
//   import { withFixture } from './harness.mjs';
//   const result = await withFixture(async (page) => { ... page.evaluate ... });
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE_ROOT = path.resolve(HERE, '..', '..');
export const DEV_URL = 'https://localhost:8081/games/harbor-defender/';

function startDevServerIfNeeded() {
  // Spawn the CLI JS entry through `node` directly, never through `npx.cmd`:
  // Node 22 (CVE-2024-27980) refuses to spawn .cmd/.bat shims without
  // `shell: true` and fails with EINVAL (empty stdout/stderr). The relative
  // bin entry is resolved from the workspace so no shell is involved at all.
  const cliEntry = path.join(
    WORKSPACE_ROOT,
    'node_modules',
    '@iwsdk',
    'cli',
    'bin',
    'iwsdk.js',
  );
  const res = spawnSync(
    process.execPath,
    [cliEntry, 'dev', 'up', '--headless', '--no-open'],
    {
      cwd: WORKSPACE_ROOT,
      encoding: 'utf8',
      timeout: 120000,
      windowsHide: true,
    },
  );
  if (res.error) {
    console.error('[harness] iwsdk dev up spawn error:', res.error);
  }
  if (res.status !== 0) {
    console.error('[harness] iwsdk dev up failed');
    console.error(res.stdout?.slice(-2000));
    console.error(res.stderr?.slice(-2000));
    throw new Error('harness: failed to start dev server');
  }
}

async function openApp(page) {
  let lastError;
  let started = false;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      const res = await page.goto(DEV_URL, {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      });
      if (res && res.status() === 200) return;
      lastError = new Error(`HTTP ${res ? res.status() : 'no response'}`);
    } catch (err) {
      lastError = err;
      if (!started) {
        started = true;
        console.error('[harness] dev server unreachable, starting it via iwsdk dev up ...');
        startDevServerIfNeeded();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw lastError ?? new Error('harness: dev server unreachable');
}

export async function withFixture(fn, opts = {}) {
  const timeout = opts.timeout ?? 300000;
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--ignore-certificate-errors',
      '--enable-unsafe-swiftshader',
      '--use-gl=angle',
      '--use-angle=swiftshader',
    ],
  });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  const errors = [];
  page.on('pageerror', (err) => {
    errors.push(String(err));
    console.error('[pageerror]', String(err).slice(0, 300));
  });
  try {
    await openApp(page);
    await page.waitForFunction(() => window.__hdFixture?.ready === true, null, {
      timeout: 60000,
    });
    await page.waitForFunction(() => window.__hdFixture.booted(), null, {
      timeout: 90000,
    });
    return await fn(page);
  } finally {
    if (errors.length > 0) {
      console.error(`[harness] ${errors.length} page error(s) during run`);
    }
    await browser.close();
  }
}
