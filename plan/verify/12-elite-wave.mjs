// 精英波结构演算（plan/gameplay-loop.md §4 的可复跑脚本）。
//
// 本脚本回答一个结构问题：**"清护卫 vs 打精英" 在哪种模型下才是真决策？**
// （不是平衡结论；参数是占位 ASSUMPTION，等 §7 定案后换项目常量。）
//
// 四个模型：
//   A 单塔 · 加性 +10%/个 · 不补召（用户 12-25 原始规则）→ 看是否 bang-bang
//   B 单塔 · 满编阈值 ×1.5（可逆）· 每 8s 补 1 个
//   C 三门炮 · 同上（每门炮独立选目标 = 现有拖拽瞄准的真实模型）
//   D 三门炮 · 用户 17:02 规则：5 护卫 × +10% 线性可逆、全清才 10s 补满、清仇恨（可选）
//
// 判据：策略变量取遍所有值后，最优值落在**内部**（取 0 与取上限都不是最优）
//       的测试组占比 → 占比 > 0 说明该结构能产生"非平凡选择"。
//
// 用法：node plan/verify/12-elite-wave.mjs
// 退出码 0 = 结构断言通过；1 = 结构断言失败。

const DT = 0.05;
const T_MAX = 1200;

// ===== ASSUMPTION（占位，非项目数值）=====
const A = {
  per: 0.1, cap: 5, eliteHp: 300, eliteDps: 8, minionHp: 100, minionDps: 2,
  towerHp: 450, towerDps: 30,
};
const SPEC = {
  towers: 3, towerDps: 30, towerHp: 900, cap: 3, fullMult: 1.5, T: 8,
  eliteHp: 900, eliteDps: 12, minionHp: 90, minionDps: 2,
};

// ---------- 模型 A：单塔、加性 +10%/个、小弟死了不补 ----------
function runA(k, p) {
  let t = 0, eliteHp = p.eliteHp, hp = p.towerHp, alive = p.cap, fh = p.minionHp;
  while (t < T_MAX && hp > 0 && eliteHp > 0) {
    if (alive > 0 && alive > p.cap - k) {
      fh -= p.towerDps * DT;
      if (fh <= 0) { alive--; fh = p.minionHp; }
    } else eliteHp -= p.towerDps * DT;
    if (eliteHp > 0) hp -= p.eliteDps * (1 + p.per * alive) * DT;
    hp -= p.minionDps * alive * DT;
    t += DT;
  }
  return { k, win: eliteHp <= 0, hp: Math.round(Math.max(0, hp)) };
}

// ---------- 模型 B：单塔、满编阈值 ×1.5、每 T 秒补 1 个 ----------
function runB(k, p) {
  let t = 0, eliteHp = p.eliteHp, hp = p.towerHp, alive = p.cap, fh = p.minionHp, ns = p.T;
  while (t < T_MAX && hp > 0 && eliteHp > 0) {
    if (alive > 0 && alive > p.cap - k) {
      fh -= p.towerDps * DT;
      if (fh <= 0) { alive--; fh = p.minionHp; }
    } else eliteHp -= p.towerDps * DT;
    if (eliteHp > 0) hp -= p.eliteDps * (alive >= p.cap ? p.fullMult : 1) * DT;
    hp -= p.minionDps * alive * DT;
    if (t >= ns) { if (alive < p.cap) alive++; ns += p.T; }
    t += DT;
  }
  return { k, win: eliteHp <= 0, hp: Math.round(Math.max(0, hp)) };
}

// ---------- 模型 C：三门炮（每门独立选目标），m = 几门清护卫 ----------
function runC(m, p) {
  let t = 0, eliteHp = p.eliteHp, hp = p.towerHp, alive = p.cap, fh = p.minionHp, ns = p.T;
  const clearDps = m * p.towerDps, eliteDps = (p.towers - m) * p.towerDps;
  while (t < T_MAX && hp > 0 && eliteHp > 0) {
    if (clearDps > 0 && alive > 0) {
      fh -= clearDps * DT;
      while (fh <= 0 && alive > 0) { alive--; fh += p.minionHp; }
    }
    if (eliteDps > 0) eliteHp -= eliteDps * DT;
    if (eliteHp > 0) hp -= p.eliteDps * (alive >= p.cap ? p.fullMult : 1) * DT;
    hp -= p.minionDps * alive * DT;
    if (t >= ns) { if (alive < p.cap) alive++; ns += p.T; }
    t += DT;
  }
  return { m, win: eliteHp <= 0, hp: Math.round(Math.max(0, hp)) };
}

function bestOf(runner, p, max) {
  const res = [];
  for (let v = 0; v <= max; v++) res.push(runner(v, p));
  const w = res.filter((r) => r.win).sort((a, b) => b.hp - a.hp);
  return { res, best: w.length ? (runner === runC ? w[0].m : w[0].k) : -1 };
}

// ---- 1) 结构断言：满编阈值倍率表（可逆、单调）----
const multOf = (n) => (n >= SPEC.cap ? SPEC.fullMult : 1);
let ok = true;
for (let n = 0; n <= SPEC.cap; n++) {
  const m = multOf(n);
  if (!(m >= 1)) ok = false;
  if (n > 0 && !(m >= multOf(n - 1))) ok = false;
}
if (multOf(SPEC.cap) !== SPEC.fullMult) ok = false;

console.log('== 满编阈值倍率（可逆）：只数在场护卫，满编才吃强化 ==');
for (let n = 0; n <= SPEC.cap; n++) console.log(`  护卫 ${n} 个 → 精英 ×${multOf(n).toFixed(2)}`);

// ---- 2) 模型 A：单塔加性线性 ----------
let aInterior = 0, aTotal = 0, aK0 = 0, aMust = 0, aLose = 0;
for (let ed = 2; ed <= 40; ed += 2) {
  for (let mh = 20; mh <= 200; mh += 20) {
    const s = bestOf(runA, { ...A, eliteDps: ed, minionHp: mh }, A.cap);
    aTotal++;
    if (s.best < 0) aLose++;
    else if (s.best === 0) aK0++;
    else if (s.best === A.cap) aMust++;
    else aInterior++;
  }
}
console.log(`\n== 模型 A：单塔 + 加性 +10%/个 + 不补召（${aTotal} 组）==`);
console.log(`  内部最优 ${aInterior} ／ 硬吃最优(k*=0) ${aK0} ／ 清满最优(k*=cap) ${aMust} ／ 全败 ${aLose}`);

// ---- 3) 模型 B：单塔 · 阈值 + 补召 ----------
let bInterior = 0, bTotal = 0, bK0 = 0, bKmax = 0, bLose = 0;
for (let ed = 4; ed <= 40; ed += 4) {
  for (let mh = 30; mh <= 200; mh += 10) {
    const s = bestOf(runB, { ...SPEC, eliteDps: ed, minionHp: mh }, SPEC.cap);
    bTotal++;
    if (s.best < 0) bLose++;
    else if (s.best === 0) bK0++;
    else if (s.best === SPEC.cap) bKmax++;
    else bInterior++;
  }
}
console.log(`\n== 模型 B：单塔 + 满编阈值 ×${SPEC.fullMult} + 补召 ${SPEC.T}s（${bTotal} 组）==`);
console.log(`  内部最优 ${bInterior} ／ 硬吃最优 ${bK0} ／ 清满最优 ${bKmax} ／ 全败 ${bLose}`);

// ---- 4) 模型 C：三门炮编成 ----------
let cInterior = 0, cTotal = 0, c0 = 0, cMax = 0, cLose = 0;
let cEx = null;
for (let ed = 4; ed <= 40; ed += 4) {
  for (let mh = 30; mh <= 200; mh += 10) {
    const s = bestOf(runC, { ...SPEC, eliteDps: ed, minionHp: mh }, SPEC.towers);
    cTotal++;
    if (s.best < 0) cLose++;
    else if (s.best === 0) c0++;
    else if (s.best === SPEC.towers) cMax++;
    else {
      cInterior++;
      if (!cEx) cEx = { ed, mh, s };
    }
  }
}
console.log(`\n== 模型 C：三门炮编成（m = 清护卫的炮数）+ 阈值 + 补召（${cTotal} 组）==`);
console.log(`  内部最优(m=1..2) ${cInterior} ／ 全打精英(m=0) ${c0} ／ 全清(m=3) ${cMax} ／ 全败 ${cLose}`);
if (cEx) {
  console.log(`  例：eliteDps=${cEx.ed} minionHp=${cEx.mh}`);
  for (const r of cEx.s.res) {
    console.log(`     m=${r.m} ${r.win ? '胜' : '败'} 余血=${r.hp}`);
  }
}

// ---- 5) 模型 D：用户 12-25 17:02 口述的护卫规则（5 护卫 ×+10%，全清才 10s 补满，清仇恨）----
// 结构：5 个护卫、每个在场 +10% 精英输出（加性、可逆）；**全部打掉**后 10 s 补满 5 个；
//       清仇恨 wipe：每 wipeEvery 秒清空全部炮台目标，停火 wipeDur 秒（可选）。
// 策略：(theta, m) —— 精英血量 > theta 时 m 门清护卫，否则全火力打精英。
const D = {
  per: 0.1, cap: 5, T: 10, towers: 3, towerDps: 30, towerHp: 900,
  eliteHp: 900, eliteDps: 12, minionHp: 90, minionDps: 2, wipeEvery: 0, wipeDur: 0,
};

function runD(theta, m, p) {
  let t = 0, eliteHp = p.eliteHp, hp = p.towerHp;
  let alive = p.cap, fh = p.minionHp, respawn = -1, wipeEnd = -1, nextWipe = p.wipeEvery;
  while (t < T_MAX && hp > 0 && eliteHp > 0) {
    const clearing = alive > 0 && eliteHp > theta && m > 0;
    const wiped = t < wipeEnd;
    const clearDps = clearing && !wiped ? m * p.towerDps : 0;
    const eliteDps = !wiped ? (p.towers - (clearing ? m : 0)) * p.towerDps : 0;
    if (clearDps > 0) {
      fh -= clearDps * DT;
      while (fh <= 0 && alive > 0) { alive--; fh += p.minionHp; }
    }
    if (eliteDps > 0) eliteHp -= eliteDps * DT;
    if (eliteHp > 0) hp -= p.eliteDps * (1 + p.per * alive) * DT;
    hp -= p.minionDps * alive * DT;
    if (alive === 0 && respawn < 0) respawn = t + p.T;
    if (respawn >= 0 && t >= respawn) { alive = p.cap; respawn = -1; }
    if (p.wipeEvery > 0 && t >= nextWipe) { wipeEnd = t + p.wipeDur; nextWipe += p.wipeEvery; }
    t += DT;
  }
  return { theta, m, win: eliteHp <= 0, hp: Math.round(Math.max(0, hp)) };
}

function bestD(p) {
  let best = null;
  for (let th = 0; th <= p.eliteHp; th += 25) {
    for (let m = 0; m <= p.towers; m++) {
      const r = runD(th, m, p);
      if (r.win && (!best || r.hp > best.hp)) best = r;
    }
  }
  return best;
}

function gridD(wipe) {
  let interior = 0, tot = 0, lose = 0, allClear = 0, noClear = 0, ex = null;
  for (let ed = 6; ed <= 40; ed += 4) {
    for (let mh = 30; mh <= 200; mh += 20) {
      const p = { ...D, eliteDps: ed, minionHp: mh };
      if (wipe) { p.wipeEvery = 8; p.wipeDur = 2; }
      const b = bestD(p);
      tot++;
      if (!b) { lose++; continue; }
      if (b.theta > 0 && b.theta < p.eliteHp) { interior++; if (!ex) ex = { ed, mh, b }; }
      else if (b.m === 0) noClear++; else allClear++;
    }
  }
  return { interior, tot, lose, allClear, noClear, ex };
}

const d0 = gridD(false);
const d1 = gridD(true);
console.log(`\n== 模型 D：用户 17:02 规则（5 护卫 +10%/个 · 全清才 10s 补满）· 无清仇恨（${d0.tot} 组）==`);
console.log(`  内部最优(theta 内部) ${d0.interior} ／ 硬吃 ${d0.noClear} ／ 全清流 ${d0.allClear} ／ 全败 ${d0.lose}`);
console.log(`== 同规则 + 清仇恨（每 8s 停火 2s，${d1.tot} 组）==`);
console.log(`  内部最优 ${d1.interior} ／ 硬吃 ${d1.noClear} ／ 全清流 ${d1.allClear} ／ 全败 ${d1.lose}`);
if (d1.ex) console.log(`  例：eliteDps=${d1.ex.ed} minionHp=${d1.ex.mh} → theta=${d1.ex.b.theta} m=${d1.ex.b.m} 余血=${d1.ex.b.hp}`);


// ---- 5b) 模型 E：模型 D 的「清仇恨」换成用户 12-25 18:34 提案 —— 锁敌炮台被自动转移到护卫 ----
// 转移：每 W 秒，所有炮台的目标从精英改成护卫（直到 5 个护卫死光才回精英）。
// 玩家响应：accept 顺其自然；reaim 花 R 秒重瞄拉回（拖动期间 DPS = 0）。
//
// 修正（12-25 19:05）：上一版 runE 写的是 `reaiming = policy==='reaim' && shifted && reaimAt < 0`，
// 而 reaimAt 在转移瞬间被设成 t+R ≥ 0 —— 拖动那 R 秒里 reaimAt 从不为负，DPS 照常输出。
// 也就是说旧版把「重瞄」算成了 0 成本（免费），旧的「reaim 129/150 优于 accept」是这么来的。
// 本版按 R 秒真实停火重算，并加模型 F：转移期精英「失衡」（输出 ×0.5），
// 玩家若把护卫清空（accept），精英转入「易伤」（受击 ×1.5，持续 3 s）—— 即 Q14 选的方案 a。
const E = {
  per: 0.1, cap: 5, T: 10, W: 8, R: 2, towers: 3, towerDps: 30, towerHp: 900,
  eliteHp: 900, eliteDps: 12, minionHp: 90, minionDps: 2,
  dmgMult: 0.5, vuln: 1.5, vulnTime: 3,
};

function runE(theta, m, p, policy, windowed = false) {
  let t = 0, eliteHp = p.eliteHp, hp = p.towerHp, alive = p.cap, fh = p.minionHp;
  let nextW = p.W, shifted = false, reaimLeft = 0, respawn = -1, vulnLeft = 0;
  while (t < T_MAX && hp > 0 && eliteHp > 0) {
    if (p.W > 0 && t >= nextW) {
      nextW += p.W;
      if (!shifted) { shifted = true; if (policy === 'reaim') reaimLeft = p.R; }
    }
    if (policy === 'reaim' && shifted && reaimLeft > 0) {
      reaimLeft -= DT;
      if (reaimLeft <= 0) { shifted = false; reaimLeft = 0; }
    }
    if (alive === 0 && respawn < 0) respawn = t + p.T;
    if (respawn >= 0 && t >= respawn) { alive = p.cap; respawn = -1; }

    const dragging = policy === 'reaim' && shifted;
    if (shifted && alive > 0) {
      const dps = dragging ? 0 : p.towers * p.towerDps;
      if (dps > 0) {
        fh -= dps * DT;
        while (fh <= 0 && alive > 0) { alive--; fh = p.minionHp; }
      }
      if (alive === 0) {
        shifted = false;
        if (windowed && policy === 'accept') vulnLeft = p.vulnTime;
      }
    } else {
      const mult = vulnLeft > 0 ? p.vuln : 1;
      if (vulnLeft > 0) vulnLeft -= DT;
      const clearing = alive > 0 && eliteHp > theta && m > 0;
      if (clearing) {
        fh -= m * p.towerDps * DT;
        while (fh <= 0 && alive > 0) { alive--; fh = p.minionHp; }
        eliteHp -= (p.towers - m) * p.towerDps * mult * DT;
      } else {
        eliteHp -= p.towers * p.towerDps * mult * DT;
      }
    }
    if (eliteHp > 0) {
      const dm = windowed && shifted ? p.dmgMult : 1;
      hp -= p.eliteDps * (1 + p.per * alive) * dm * DT;
    }
    hp -= p.minionDps * alive * DT;
    t += DT;
  }
  return { win: eliteHp <= 0, hp: Math.round(Math.max(0, hp)) };
}

function gridE(policy, windowed) {
  let interior = 0, tot = 0, lose = 0, edge = 0;
  const per = [];
  for (let ed = 4; ed <= 40; ed += 4) {
    for (let mh = 30; mh <= 200; mh += 20) {
      const p = { ...E, eliteDps: ed, minionHp: mh };
      let best = null;
      for (let th = 0; th <= p.eliteHp; th += 25) {
        for (let m = 0; m <= p.towers; m++) {
          const r = runE(th, m, p, policy, windowed);
          if (r.win && (!best || r.hp > best.hp)) best = { ...r, th, m };
        }
      }
      tot++;
      per.push({ ed, mh, win: !!best, hp: best ? best.hp : 0, th: best ? best.th : -1, m: best ? best.m : -1 });
      if (!best) { lose++; continue; }
      if (best.th > 0 && best.th < p.eliteHp) interior++;
      else edge++;
    }
  }
  return { interior, tot, lose, edge, per };
}

function headToHead(A, B) {
  let aw = 0, bw = 0, tie = 0, bothLose = 0;
  for (let i = 0; i < A.per.length; i++) {
    const a = A.per[i], b = B.per[i];
    if (!a.win && !b.win) { bothLose++; continue; }
    if (a.win && !b.win) aw++;
    else if (b.win && !a.win) bw++;
    else if (a.hp > b.hp) aw++;
    else if (b.hp > a.hp) bw++;
    else tie++;
  }
  return { aw, bw, tie, bothLose };
}

const eAccept = gridE('accept', false);
const eReaim = gridE('reaim', false);
const fAccept = gridE('accept', true);
const fReaim = gridE('reaim', true);
const hhE = headToHead(eAccept, eReaim);
const hhF = headToHead(fAccept, fReaim);

console.log(`\n== 模型 E：锁敌炮台被自动转移到护卫（每 ${E.W}s 一次 · ${E.cap} 护卫 · 全清 ${E.T}s 补满）==`);
console.log(`  accept 顺其自然：内部最优 ${eAccept.interior}/${eAccept.tot}（端点 ${eAccept.edge}，全败 ${eAccept.lose}）`);
console.log(`  reaim 花 ${E.R}s 重瞄拉回（真实停火）：内部最优 ${eReaim.interior}/${eReaim.tot}（端点 ${eReaim.edge}，全败 ${eReaim.lose}）`);
console.log(`  对打：accept 胜 ${hhE.aw} / reaim 胜 ${hhE.bw} / 平 ${hhE.tie} / 双败 ${hhE.bothLose}`);
console.log(`\n== 模型 F = E + Q14 方案 a：转移期精英失衡（输出 ×${E.dmgMult}）· 清空护卫后精英易伤（受击 ×${E.vuln} 持续 ${E.vulnTime}s）==`);
console.log(`  accept 顺其自然：内部最优 ${fAccept.interior}/${fAccept.tot}（端点 ${fAccept.edge}，全败 ${fAccept.lose}）`);
console.log(`  reaim 花 ${E.R}s 重瞄拉回：内部最优 ${fReaim.interior}/${fReaim.tot}（端点 ${fReaim.edge}，全败 ${fReaim.lose}）`);
console.log(`  对打：accept 胜 ${hhF.aw} / reaim 胜 ${hhF.bw} / 平 ${hhF.tie} / 双败 ${hhF.bothLose}`);

// ---- 5c) 校准：A5 窗口的两个旋钮（失衡 dmgMult / 易伤 vuln）各把 accept:reaim 推到哪里 ----
// 只报对打胜场数；目标是把 accept:reaim 推到接近五五开（而不是一边倒）。
function calibPair(dm, vu) {
  let aw = 0, bw = 0, tie = 0;
  const savedDm = E.dmgMult, savedVu = E.vuln;
  for (let ed = 4; ed <= 40; ed += 4) {
    for (let mh = 30; mh <= 200; mh += 20) {
      const p = { ...E, eliteDps: ed, minionHp: mh, dmgMult: dm, vuln: vu };
      let ba = null, bb = null;
      for (let th = 0; th <= p.eliteHp; th += 25) {
        for (let m = 0; m <= p.towers; m++) {
          const a = runE(th, m, p, 'accept', true);
          const b = runE(th, m, p, 'reaim', true);
          if (a.win && (!ba || a.hp > ba.hp)) ba = a;
          if (b.win && (!bb || b.hp > bb.hp)) bb = b;
        }
      }
      if (!ba && !bb) continue;
      if (ba && !bb) aw++; else if (bb && !ba) bw++;
      else if (ba.hp > bb.hp) aw++; else if (bb.hp > ba.hp) bw++; else tie++;
    }
  }
  E.dmgMult = savedDm; E.vuln = savedVu;
  return { aw, bw, tie };
}

console.log('\n== 校准扫描（A5 两个旋钮；每格 = accept 胜 / reaim 胜 / 平，共 90 组）==');
console.log('  dmgMult  vuln   accept / reaim / 平');
for (const dm of [1.0, 0.85, 0.5]) {
  for (const vu of [1.0, 1.25, 1.5]) {
    const r = calibPair(dm, vu);
    console.log(`   ${dm.toFixed(2)}    ${vu.toFixed(2)}    ${String(r.aw).padStart(3)} / ${String(r.bw).padStart(3)} / ${String(r.tie).padStart(3)}`);
  }
}

// ---- 6) 结论断言 ----
const conclusion = [
  '模型 A（单塔切换）内部最优为 0 → 用户原规则在单塔模型下退化为 bang-bang',
  '模型 C（三门炮编成）内部最优 > 0 → 决策单位是「哪门炮打谁」，不是「清几个」',
  '模型 D（用户 17:02 线性 +10% + 全清才补）无清仇恨时仍全清/硬吃二选一；加清仇恨后出现内部解',
  '模型 E（清仇恨 = 锁敌炮台被转移到护卫）：修正重瞄停火成本后，accept 与 reaim 各有胜负 → 重瞄不是无脑最优',
  '模型 F（E + 转移期失衡/清空后易伤）：accept 胜率显著上升 → 「吃下这一轮」成为可选策略（Q14 方案 a）',
].join('\n  ');

console.log('\n== 结论 ==');
console.log('  ' + conclusion);
console.log('\n结构断言：');
console.log(`  满编阈值倍率可逆/单调 …… ${ok ? 'PASS' : 'FAIL'}`);
const pass =
  ok && aInterior === 0 && cInterior > 0 && d0.interior === 0 && d1.interior > 0 &&
  hhE.aw > 0 && hhE.bw > 0 && hhF.aw > hhE.aw;
console.log(`  模型 A 退化 & C 成立 & D 无 wipe 退化 / 有 wipe 成立 & E 双向有解 & F 让 accept 更常胜 …… ${pass ? 'PASS' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
