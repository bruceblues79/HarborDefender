// 验算脚本的共享断言器。
//
// 为什么存在：plan/verify/01-08 原本只 console.log 数值、恒退出 0，
// 所以「跑一遍守卫确认数字没变」是假的 —— 改了几何常量、换了弹道参数，
// 脚本照样 PASS。文档 §3 引用的每个数字都来自这些脚本，守卫恒真等于
// 文档可以静默漂移（已发生：§3.3 的 6.91 m 实际是 6.52 m）。
//
// 两种断言：
//   expectInvariant —— 设计约束，违反即设计被破坏（越射界、不可达、越包络）
//   expectValue     —— 文档引用数字，漂移即文档与实现脱节（带容差）
//
// 用法：
//   import { expectInvariant, expectValue, finish } from './_guard.mjs';
//   ...
//   finish('01-firing-arc');

const failures = [];
const passes = [];

/** 设计不变量：必须成立，违反即实现被破坏。 */
export function expectInvariant(label, ok, detail = '') {
  if (ok) {
    passes.push(label);
  } else {
    failures.push({ kind: 'INVARIANT', label, detail });
  }
}

/**
 * 文档引用数字：|actual - expected| <= tol。
 * 数字变了说明几何/弹道参数变了，文档里的表格必须同步更新。
 */
export function expectValue(label, actual, expected, tol = 0.005) {
  const ok = Number.isFinite(actual) && Math.abs(actual - expected) <= tol;
  if (ok) {
    passes.push(label);
  } else {
    failures.push({
      kind: 'VALUE',
      label,
      detail: `期望 ${expected} ±${tol}，实际 ${
        Number.isFinite(actual) ? actual.toFixed(4) : String(actual)
      }`,
    });
  }
}

/** 整数计数（样本数、不可达数）精确相等。 */
export function expectCount(label, actual, expected) {
  expectValue(label, actual, expected, 0);
}

/** 打印汇总并以正确退出码结束。 */
export function finish(scriptName) {
  console.log(`\n=== 守卫断言（${scriptName}）===`);
  console.log(`通过 ${passes.length} / ${passes.length + failures.length}`);
  for (const f of failures) {
    console.log(`  [${f.kind}] FAIL ${f.label}${f.detail ? ' — ' + f.detail : ''}`);
  }
  if (failures.length === 0) {
    console.log('PASS');
    process.exit(0);
  }
  console.log('FAIL');
  process.exit(1);
}
