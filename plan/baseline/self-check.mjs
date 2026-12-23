// 基线确定性自检：用独立子进程（新浏览器、新页面加载）重跑同一脚本，
// 逐文件比较 sha256；任何文件不一致或子进程失败 → 主脚本 exit 非 0。
//
// 背景：S1 验收期间出现过一次单次 sha256 异常（de3cf1bc…，后续复跑全部
// 回到 3ae85c62…，根因未定位）。一次性跑出的哈希不能作为验收证据，
// 必须「连续两次独立运行字节一致」才算落盘成功。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function verifyDeterminism({ scriptUrl, outDir, fileNames }) {
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'hd-baseline-'));
  const scriptPath = fileURLToPath(scriptUrl);
  const res = spawnSync(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      HD_BASELINE_CHILD: '1',
      HD_BASELINE_DIR: tmpDir,
    },
    stdio: 'inherit',
    timeout: 900000,
  });
  let allOk = res.status === 0;
  if (res.status !== 0) {
    console.error(
      `[self-check] second run failed: status=${res.status} signal=${res.signal} error=${res.error ?? ''}`,
    );
  }
  for (const name of fileNames) {
    let first = '(missing)';
    let second = '(missing)';
    try {
      first = sha256File(path.join(outDir, name));
    } catch {}
    try {
      second = sha256File(path.join(tmpDir, name));
    } catch {}
    const ok = first === second;
    if (!ok) allOk = false;
    console.log(
      ok
        ? `[self-check] IDENTICAL ${name} sha256=${first}`
        : `[self-check] MISMATCH  ${name} run1=${first} run2=${second}`,
    );
  }
  rmSync(tmpDir, { recursive: true, force: true });
  if (!allOk) {
    console.error('[self-check] FAILED — two independent runs are not byte-identical');
    process.exit(1);
  }
  console.log('[self-check] PASS — two independent runs are byte-identical');
}
