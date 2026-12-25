// 13-affix-pool.mjs — 词条池 × 精英原型的合法组合守卫
// 目的：词条不是「精英的附属」，是**预置池**；精英原型（编成）提供场地，词条挂在上面。
// 本脚本只做结构检查，不做平衡：依赖是否成立、两条词条是否在逼同一个决定（冗余）、组合后玩家要做的决定数。
//
// 退出码 0 = 全部断言通过；1 = 有断裂。

// 轴（axis）：这个词条改的是谁
//   self   改精英自己
//   escort 改护卫，或护卫给精英的收益
//   lock   改玩家的锁定关系
const AXIS = ['self', 'escort', 'lock'];

// decision = 词条强迫玩家做的那个决定（同名即同决定 → 冗余）
// counter  = 玩家可用的反制手段
// model    = 有没有被 `12-elite-wave.mjs` 算过（'A'..'F'），没有的标 null（= 还没数字，不能当"已验证"）
const AFFIXES = [
  {
    id: 'self-scatter', name: '散射', axis: 'self', requires: {},
    decision: 'target-priority', decisionText: '先拆它的输出，还是先拆它的护卫',
    counter: '分炮 / 集火', counterText: '把火力压到会被它打掉的那门炮上',
    model: null, note: '用户口述（一次打三台炮台）',
  },
  {
    id: 'self-freeze', name: '冰冻', axis: 'self', requires: {},
    decision: 'rotation', decisionText: '轮换开火，别把输出押在一门上',
    counter: '多炮轮换', counterText: '被冻的炮换另一门顶',
    model: null, note: '用户口述（冻防守单位 N 秒）',
  },
  {
    id: 'self-burn', name: '火焰', axis: 'self', requires: {},
    decision: 'tempo', decisionText: '速杀 vs 被持续烧（时间换血）',
    counter: '先杀精英', counterText: '在 DoT 累积前把精英打掉',
    model: null, note: '用户口述（DoT 灼烧）',
  },
  {
    id: 'escort-aura', name: '护卫强化', axis: 'escort', requires: { escorts: 1 },
    decision: 'allocation', decisionText: '清护卫 vs 打精英',
    counter: '分炮 / 清到某血线', counterText: '派 1 门清护卫、其余压精英',
    model: 'C/D', note: '2010%/个线性可逆 + 全清 10s 补满（§3.2 A1–A3）',
  },
  {
    id: 'lock-transfer', name: '锁敌转移', axis: 'lock', requires: { escorts: 1 },
    decision: 'accept-or-reaim', decisionText: '吃下这一轮，还是花 2s 重瞄拉回',
    counter: 'accept / reaim', counterText: '吃下（配合易伤窗口）/ 重瞄',
    model: 'E/F', note: '§3.2 A4-A5',
  },
];

// 精英原型（编成）：不同原型提供不同"场地"，决定哪些词条能挂
const ARCHETYPES = [
  { id: 'escort', name: '护航型', escorts: 5, note: '用户 17:02 那一种（1 精英 + 5 护卫）' },
  { id: 'lone', name: '独行型', escorts: 0, note: '不带护卫，靠自身数值/词条' },
  { id: 'summoner', name: '召唤型', escorts: 3, note: '周期补召小怪（上限 3），非"全清才补"' },
];

function legal(arch, affix) {
  // R1 依赖：词条要求的场地必须存在
  if (affix.requires.escorts && arch.escorts < affix.requires.escorts) {
    return { ok: false, why: `依赖不成立：需要 ≥${affix.requires.escorts} 个护卫，原型「${arch.name}」有 ${arch.escorts} 个` };
  }
  return { ok: true };
}

function comboCheck(list) {
  // R2 冗余：两条词条逼同一个决定 → 不许同槽
  const seen = new Map();
  for (const a of list) {
    if (seen.has(a.decision)) {
      return { ok: false, why: `冗余：${a.name} 与 ${seen.get(a.decision).name} 都在逼「${a.decisionText}」` };
    }
    seen.set(a.decision, a);
  }
  return { ok: true };
}

// ---- 枚举每种原型下的单槽/双槽组合 ----
let total = 0, legalSingle = 0, illegalSingle = 0;
const illegalCases = [];
const singleDecisions = new Set();
for (const arch of ARCHETYPES) {
  for (const a of AFFIXES) {
    total++;
    const r = legal(arch, a);
    if (r.ok) { legalSingle++; singleDecisions.add(a.decision); }
    else { illegalSingle++; illegalCases.push(`${arch.name} × ${a.name} → ${r.why}`); }
  }
}

let pairs = 0, legalPairs = 0, pairDup = 0;
const pairDecisions = new Set();
for (const arch of ARCHETYPES) {
  const ok = AFFIXES.filter((a) => legal(arch, a).ok);
  for (let i = 0; i < ok.length; i++) {
    for (let j = i + 1; j < ok.length; j++) {
      pairs++;
      const c = comboCheck([ok[i], ok[j]]);
      if (c.ok) { legalPairs++; pairDecisions.add(`${ok[i].decision}+${ok[j].decision}`); }
      else pairDup++;
    }
  }
}

console.log('== 词条池（预置）与轴 ==');
console.log('  ' + AFFIXES.map((a) => `${a.name}[${a.axis}]`).join(' · '));
console.log('\n== 单槽合法性（原型 × 词条）==');
console.log(`  合法 ${legalSingle} / 非法 ${illegalSingle}（共 ${total}）`);
for (const c of illegalCases) console.log('    ✗ ' + c);
console.log('\n== 双槽组合 ==');
console.log(`  候选组合 ${pairs}，合法 ${legalPairs}，因"逼同一个决定"被拒 ${pairDup}`);
console.log(`  组合后玩家要同时做的决定数：单槽 ${singleDecisions.size} 种，双槽 ${pairDecisions.size} 对`);
console.log('\n== 还没算过数字的词条（model = null）==');
const un = AFFIXES.filter((a) => !a.model);
console.log(`  ${un.length} 个：${un.map((a) => a.name).join('、')} —— 它们不能算"已验证"`);

// ---- 断言 ----
const a1 = illegalSingle > 0;                     // 依赖检查确实拦住了东西
const a2 = legalPairs > 0;                        // 存在合法双槽组合
const a3 = AFFIXES.every((a) => a.axis && a.decision && a.counter); // 每条词条都声明了轴/决定/反制
const a4 = AXIS.every((ax) => AFFIXES.some((a) => a.axis === ax));  // 三个轴各有实例
const a5 = illegalCases.every((c) => c.includes('依赖不成立'));       // 当前非法全部来自依赖

console.log('\n结构断言：');
console.log(`  依赖检查拦到非法组合 ………… ${a1 ? 'PASS' : 'FAIL'}`);
console.log(`  存在合法双槽组合 …………… ${a2 ? 'PASS' : 'FAIL'}`);
console.log(`  每条词条都声明 轴/决定/反制 …… ${a3 ? 'PASS' : 'FAIL'}`);
console.log(`  三轴各有实例 ……………… ${a4 ? 'PASS' : 'FAIL'}`);
console.log(`  非法组合全部来自依赖 ……… ${a5 ? 'PASS' : 'FAIL'}`);
process.exit(a1 && a2 && a3 && a4 && a5 ? 0 : 1);
