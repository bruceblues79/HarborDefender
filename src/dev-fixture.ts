/**
 * S0 验收夹具（dev-only test harness）—— 只在 `import.meta.env.DEV` 下动态
 * 加载，生产构建会被 `if (false)` 死代码消除整块剥掉。
 *
 * 它解决的是「场景造不出来」：计划 §6 的 V2/V3/V4/V9 需要构造
 * 「两敌人先后命中同一炮台」「目标在 > 7.5 m」「击杀后立刻刷同类型新单位」，
 * 而正式流程既没有关卡注入点，也不能指定敌人泊位。夹具放在运行时里侧，
 * **不改任何玩法系统**，只做四件事：
 *
 * 1. 注入关卡列表（覆盖 `beginLevel()` 写死的 `endlessList`），可暂停导演只
 *    留战斗系统跑，便于逐场景构造；
 * 2. 指定敌人泊位 / 数量（`spawnAt`），并可扣住它的开火冷却（`holdFire`）；
 * 3. 强制指定敌人立刻开火（`forceFire`，可指定炮台目标）；
 * 4. 固定时间步进 + 可播种随机数，逐帧记录守方状态序列与开火 / 命中 /
 *    伤害 / 死亡事件（`step` / `getReport`）。
 *
 * 所有观测都是旁路采样（每帧前后 diff 组件值），不写任何玩法组件字段
 * （场景构造动作 `spawnAt` / `forceFire` / `setHealth` 除外）。
 */

import { Vector3 } from '@iwsdk/core';
import type { Entity, World } from '@iwsdk/core';
import {
  recycleCombatEffects,
  getDefenseSlotInfo,
  startBattle,
  syncBatteryToLevel,
} from './battle-setup.js';
import {
  AimDragging,
  BallisticFlight,
  CannonAim,
  CannonFire,
  DamageAttribution,
  Destroyed,
  EndlessMode,
  GameOver,
  GamePaused,
  GameRng,
  GunCycle,
  Health,
  HitCore,
  LaserCycle,
  LevelDirector,
  LockTarget,
  PirateCannon,
  ShellFaction,
  ShellTag,
  ShipMovement,
  UnitTag,
  WaveIntermission,
  NextWaveCommand,
  ChiefDown,
  GameStarted,
} from './components.js';
import {
  COMBAT,
  UNIT_TYPES,
  activeLevelList,
  setActiveLevelList,
} from './level-config.js';
import type { LevelSpec } from './level-config.js';
import { LevelWaveSystem } from './level-wave-system.js';
import {
  resetDamageAttribution,
  resolveAttacker,
} from './damage-attribution.js';
import {
  getGameplaySeed,
  getGameplaySeedVersion,
  isGameplaySeedPinned,
  nextGameRandom,
  previewGameStream,
  previewGameStreamDetailed,
  randomizeGameplaySeed,
  setGameplaySeed,
} from './game-rng.js';

const DEFAULT_DT = 1 / 60;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value: number, digits = 4): number {
  const m = 10 ** digits;
  return Math.round(value * m) / m;
}

function vec(x: number, y: number, z: number): [number, number, number] {
  return [round(x), round(y), round(z)];
}

interface CoreSnap {
  index: number;
  generation: number;
  unitType: string;
  faction: string;
  radius: number;
  health: number | null;
  maxHealth: number | null;
  destroyed: boolean;
  coreX: number;
  coreY: number;
  coreZ: number;
}

interface DefenderSnap {
  index: number;
  generation: number;
  unitType: string;
  x: number;
  y: number;
  z: number;
  health: number | null;
  maxHealth: number | null;
  destroyed: boolean;
  yawDeg: number | null;
  pitchDeg: number | null;
  dragging: boolean;
  fireCooldown: number | null;
  fireControl: Record<string, unknown> | null;
}

interface UnitSnap {
  index: number;
  generation: number;
  unitType: string;
  faction: string;
  x: number;
  y: number;
  z: number;
  state: string;
  targetX: number;
  targetZ: number;
  pirCooldown: number | null;
  hasTarget: boolean;
  targetCoreIndex: number;
  fireLineZ: number | null;
}

interface GunSnap {
  index: number;
  kind: 'gun' | 'laser';
  state: string;
  timer: number;
  carrierIndex: number;
  targetCoreIndex: number;
}

interface ShellSnap {
  index: number;
  faction: string;
  unitType: string;
  damageMul: number;
  /** Lock binding read before the tags are dropped; -1 = free shot. */
  targetIndex: number;
  targetGeneration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

interface Snapshot {
  cores: Map<number, CoreSnap>;
  defenders: Map<number, DefenderSnap>;
  units: Map<number, UnitSnap>;
  guns: Map<number, GunSnap>;
  shells: Map<number, ShellSnap>;
}

type FixtureEvent =
  | {
      type: 'spawn';
      step: number;
      time: number;
      entityIndex: number;
      generation: number;
      unitType: string;
      position: [number, number, number];
    }
  | {
      type: 'fire';
      step: number;
      time: number;
      attackerIndex: number;
      attackerUnitType: string;
      attackerFaction: string;
      shellIndex: number | null;
      position: [number, number, number];
    }
  | {
      type: 'hit';
      step: number;
      time: number;
      attackerIndex: number | null;
      attackerUnitType: string;
      attackerFaction: string;
      shellIndex: number;
      victimIndex: number;
      victimUnitType: string;
      victimFaction: string;
      damage: number;
      victimHealthAfter: number;
      impactPosition: [number, number, number];
    }
  | {
      type: 'damage';
      step: number;
      time: number;
      source: string;
      attackerIndex: number | null;
      victimIndex: number;
      victimUnitType: string;
      victimFaction: string;
      damage: number;
      victimHealthAfter: number;
    }
  | {
      type: 'death';
      step: number;
      time: number;
      order: number;
      entityIndex: number;
      generation: number;
      unitType: string;
      faction: string;
      healthBefore: number;
      cause: string;
    }
  | {
      type: 'state';
      step: number;
      time: number;
      entityIndex: number;
      state: Record<string, unknown>;
    };

export interface FixtureReport {
  meta: {
    seed: number | null;
    time: number;
    steps: number;
    dt: number;
    frozen: boolean;
  };
  summary: {
    defenderFireCount: number;
    attackerFireCount: number;
    fireByUnitType: Record<string, number>;
    hitCount: number;
    directDamageCount: number;
    shellSplashes: number;
    damageToAttackers: number;
    damageToDefenders: number;
    deaths: Array<{
      order: number;
      step: number;
      time: number;
      entityIndex: number;
      generation: number;
      unitType: string;
      faction: string;
    }>;
    defenderHealthTotal: number;
    attackerHpRemaining: number;
    /** Lock-bound defender shots: total, hits on the bound target, misses. */
    boundShotCount: number;
    boundHitCount: number;
    /**
     * Bound shots that hit nothing because the target had already died (Q3).
     * Strictly `targetGone && !landed` — a kill shot is `targetGone && landed`
     * and is a hit, not a Q3 miss.
     */
    boundQ3MissCount: number;
    /**
     * Bound shots whose target was no longer in the snapshot after the step.
     * Includes kill shots; use `boundQ3MissCount` for the Q3 exemption.
     */
    boundTargetGoneCount: number;
    boundShots: Array<{
      step: number;
      time: number;
      shellIndex: number;
      targetIndex: number;
      targetGeneration: number;
      targetGone: boolean;
      landed: boolean;
      q3Miss: boolean;
    }>;
  };
  events: FixtureEvent[];
  stateSequence: Array<{
    step: number;
    time: number;
    entityIndex: number;
    state: Record<string, unknown>;
  }>;
  finalState: {
    time: number;
    steps: number;
    defenders: Array<Record<string, unknown>>;
    units: Array<Record<string, unknown>>;
    cores: Array<Record<string, unknown>>;
  };
}

export class DevFixture {
  private readonly world: World;
  private readonly coresQuery: { entities: Set<Entity> };
  private readonly shellsQuery: { entities: Set<Entity> };
  private readonly unitsQuery: { entities: Set<Entity> };
  private readonly gunsQuery: { entities: Set<Entity> };
  private readonly lasersQuery: { entities: Set<Entity> };
  private readonly shellPoolQuery: { entities: Set<Entity> };
  private readonly cannonsQuery: { entities: Set<Entity> };
  /** Reusable sort buffer for defender state diffing (stable order). */
  private readonly defenderScratch: DefenderSnap[] = [];

  private readonly coreNodes = new Map<number, Vector3>();
  private readonly scratch = new Vector3();
  private readonly pivotScratch = new Vector3();
  private readonly muzzleScratch = new Vector3();

  private time = 0;
  private steps = 0;
  private lastDt = DEFAULT_DT;
  private frozen = false;
  private seeded = false;
  private seedValue: number | null = null;
  private originalRandom: (() => number) | null = null;

  private events: FixtureEvent[] = [];
  private stateSequence: Array<{
    step: number;
    time: number;
    entityIndex: number;
    state: Record<string, unknown>;
  }> = [];
  private readonly lastStateKey = new Map<number, string>();
  private readonly shellLedger = new Map<
    number,
    {
      attackerIndex: number;
      attackerUnitType: string;
      attackerFaction: string;
      step: number;
    }
  >();
  /**
   * Exact ledger of lock-bound defender shots (S3-6). Deliberately not the
   * heuristic shell↔core pairing the event stream uses: a bound shell can
   * only damage the core it is bound to, so "did that core lose health on
   * the step the shell vanished" is the single source of truth.
   */
  private readonly boundShots: Array<{
    step: number;
    time: number;
    shellIndex: number;
    targetIndex: number;
    targetGeneration: number;
    /** The bound target's core was gone by the time the shell vanished. */
    targetGone: boolean;
    /** The bound target lost health on the step the shell vanished. */
    landed: boolean;
    /** Q3: target already dead, so this shell damaged nothing. */
    q3Miss: boolean;
  }> = [];
  private prev: Snapshot | null = null;
  private deathCounter = 0;

  constructor(world: World) {
    this.world = world;
    this.coresQuery = world.queryManager.registerQuery({
      required: [HitCore],
    });
    this.shellsQuery = world.queryManager.registerQuery({
      required: [ShellTag, BallisticFlight],
    });
    this.unitsQuery = world.queryManager.registerQuery({
      required: [UnitTag, ShipMovement],
    });
    this.gunsQuery = world.queryManager.registerQuery({
      required: [GunCycle],
    });
    this.lasersQuery = world.queryManager.registerQuery({
      required: [LaserCycle],
    });
    this.shellPoolQuery = world.queryManager.registerQuery({
      required: [ShellTag],
    });
    this.cannonsQuery = world.queryManager.registerQuery({
      required: [CannonFire],
    });
  }

  // ---------------------------------------------------------------- boot / control

  isBooted(): boolean {
    const panel = this.world.getSceneObject('welcome-panel');
    return Boolean(panel?.visible);
  }

  async bootBattle(): Promise<void> {
    startBattle(this.world);
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (
        getDefenseSlotInfo(0) &&
        getDefenseSlotInfo(1) &&
        getDefenseSlotInfo(2)
      ) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('fixture: battle failed to become ready within 30s');
  }

  /** Stop the render loop so only explicit `step()` calls advance simulation. */
  freeze(): void {
    if (this.frozen) return;
    this.world.renderer.setAnimationLoop(null);
    this.frozen = true;
  }

  isFrozen(): boolean {
    return this.frozen;
  }

  /**
   * Deterministic RNG for the simulation. Two independent layers:
   * - gameplay: `setGameplaySeed` pins the root of the per-entity GameRng
   *   streams (`src/game-rng.ts`); every stream re-derives lazily.
   * - presentation/legacy: `Math.random` is replaced with a seeded generator
   *   too, so any remaining dev-time global draw is still reproducible (it
   *   can no longer influence gameplay).
   */
  seed(seed: number): void {
    if (!this.seeded) {
      this.originalRandom = Math.random;
      this.seeded = true;
    }
    this.seedValue = seed >>> 0;
    Math.random = mulberry32(this.seedValue);
    setGameplaySeed(this.seedValue);
  }

  unseed(): void {
    if (this.originalRandom) Math.random = this.originalRandom;
    this.seeded = false;
    randomizeGameplaySeed();
  }

  /**
   * Read-only probe of an entity's gameplay RNG stream: the derived first
   * `count` values for its (index, generation) plus its stored state. Never
   * advances or writes the stream.
   *
   * `stream` is a **pure preview** computed from (rootSeed, index, generation)
   * — it does not read the entity's live `GameRng.state`. Use
   * `drawGameRandom` when the proof needs the real runtime stream.
   */
  gameRngState(entityIndex: number, count = 4): Record<string, unknown> | null {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity) return null;
    const has = entity.hasComponent(GameRng);
    return {
      index: entity.index,
      generation: entity.generation,
      rootSeed: getGameplaySeed(),
      rootSeedVersion: getGameplaySeedVersion(),
      pinned: isGameplaySeedPinned(),
      hasGameRng: has,
      state: has ? Number(entity.getValue(GameRng, 'state')) : null,
      stateVersion: has
        ? Number(entity.getValue(GameRng, 'seedVersion'))
        : null,
      stream: previewGameStream(entity.index, entity.generation, count),
    };
  }

  /**
   * **Advance** an entity's real gameplay stream by `count` draws and report
   * what the runtime actually produced.
   *
   * Why this exists: `gameRngState().stream` is a pure preview, so proving
   * "index reuse does not inherit the dead stream" with it only proves
   * `deriveStreamSeed` varies by generation — not that the live entity draws
   * from that stream. This method is the runtime evidence: it calls the same
   * `nextGameRandom` the gameplay systems call.
   *
   * `derived` is a long pure preview (values **and** per-step states) so a
   * caller can locate the entity's real `stateBefore` inside the chain. If the
   * entity inherited a dead occupant's state, `stateBefore` will not appear in
   * the chain at all — that is the falsifiable part.
   *
   * Returns null when the index holds no entity.
   */
  drawGameRandom(
    entityIndex: number,
    count = 4,
    previewCount = 64,
  ): Record<string, unknown> | null {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity) return null;
    const hadComponent = entity.hasComponent(GameRng);
    const stateBefore = hadComponent
      ? Number(entity.getValue(GameRng, 'state'))
      : null;
    const values: number[] = [];
    for (let i = 0; i < count; i += 1) values.push(nextGameRandom(entity));
    return {
      index: entity.index,
      generation: entity.generation,
      hadComponent,
      stateBefore,
      values,
      stateAfter: Number(entity.getValue(GameRng, 'state')),
      stateVersion: Number(entity.getValue(GameRng, 'seedVersion')),
      rootSeedVersion: getGameplaySeedVersion(),
      derived: previewGameStreamDetailed(
        entity.index,
        entity.generation,
        previewCount,
      ),
    };
  }

  /**
   * Reset every core's attribution to "never hit". Dev-only helper so a
   * scenario can start from a clean slot **without** relying on round reset
   * (that path is what S1-7 verifies separately). Returns how many cores
   * were cleared.
   */
  clearAllAttribution(): number {
    let cleared = 0;
    for (const core of this.coresQuery.entities) {
      if (!core.hasComponent(DamageAttribution)) continue;
      resetDamageAttribution(core);
      cleared += 1;
    }
    return cleared;
  }

  /** Raw query iteration orders (dev diagnostic for order-independence tests). */
  queryOrder(): Record<string, number[]> {
    const of = (source: { entities: Set<Entity> }): number[] => {
      const out: number[] = [];
      for (const entity of source.entities) out.push(entity.index);
      return out;
    };
    return {
      cannons: of(this.cannonsQuery),
      cores: of(this.coresQuery),
      shells: of(this.shellsQuery),
      units: of(this.unitsQuery),
      guns: of(this.gunsQuery),
      lasers: of(this.lasersQuery),
      shellPool: of(this.shellPoolQuery),
    };
  }

  private waveSystem(): LevelWaveSystem {
    const system = this.world
      .getSystems()
      .find((s): s is LevelWaveSystem => s instanceof LevelWaveSystem);
    if (!system) throw new Error('fixture: LevelWaveSystem not registered');
    return system;
  }

  /**
   * Clear the field and park the director at its waiting-start gate, ready
   * for the next scenario. Keeps the loaded prototypes.
   */
  reset(): void {
    recycleCombatEffects(this.world);
    const wave = this.waveSystem();
    (wave as unknown as { isPaused: boolean }).isPaused = false;
    wave.resetToWelcome();
    this.time = 0;
    this.steps = 0;
    this.deathCounter = 0;
    this.resetRecorder();
  }

  resetRecorder(): void {
    this.events = [];
    this.stateSequence = [];
    this.lastStateKey.clear();
    this.shellLedger.clear();
    // The bound-shot ledger is per-scenario: a scenario that reads
    // `boundShotCount === 0` to mean "this scenario has not fired yet" must
    // not inherit the previous scenario's shots.
    this.boundShots.length = 0;
    this.prev = null;
  }

  /**
   * Start a level. No spec = the stock beginLevel path (endless seed wave,
   * untouched gameplay). With a spec, the level list is injected *after*
   * beginLevel's hard-coded `setActiveLevelList(endlessList)` and level 0 is
   * re-entered synchronously so no frame can dispatch the stock wave first.
   */
  beginLevel(
    spec?: LevelSpec,
    opts: { pauseDirector?: boolean } = {},
  ): void {
    const wave = this.waveSystem();
    const internal = wave as unknown as {
      isPaused: boolean;
      director: Entity;
      enterLevel(index: number): void;
    };
    internal.isPaused = false;
    wave.beginLevel();
    if (spec) {
      setActiveLevelList([spec]);
      internal.director.removeComponent(EndlessMode);
      syncBatteryToLevel(this.world);
      internal.enterLevel(0);
    }
    if (opts.pauseDirector) internal.isPaused = true;
  }

  // ---------------------------------------------------------------- scenario controls

  /**
   * Spawn one attacker of `unitType` directly at a chosen berth, bypassing
   * the director's random stop roll. `stopped` (default true) skips the
   * sail-in so the unit is at the berth immediately. `holdFire` parks its
   * fire cadence until `forceFire` (or `releaseFire`).
   *
   * `targetX` / `targetZ` override the march target, which otherwise defaults
   * to the berth itself (remaining distance 0, i.e. the unit stops at once).
   * A mover is what S2-7 / S3-5 need: a lock has to follow a core that is
   * actually travelling, and a lead has to be computed against real velocity.
   */
  spawnAt(
    unitType: string,
    opts: {
      x: number;
      z: number;
      stopped?: boolean;
      holdFire?: boolean;
      fireLineZ?: number;
      rotationY?: number;
      targetX?: number;
      targetZ?: number;
    },
  ): number | null {
    const def = UNIT_TYPES[unitType];
    if (!def) throw new Error(`fixture: unknown unitType "${unitType}"`);
    const wave = this.waveSystem();
    const entity = wave.spawnUnitByType(unitType);
    if (!entity) return null;
    const object = entity.object3D;
    if (object) {
      object.position.set(opts.x, def.cruiseY, opts.z);
      if (opts.rotationY !== undefined) object.rotation.y = opts.rotationY;
      object.updateMatrixWorld(true);
    }
    entity.setValue(ShipMovement, 'targetX', opts.targetX ?? opts.x);
    entity.setValue(ShipMovement, 'targetZ', opts.targetZ ?? opts.z);
    entity.setValue(ShipMovement, 'state', opts.stopped === false ? 'moving' : 'stopped');

    if (entity.hasComponent(PirateCannon)) {
      if (opts.fireLineZ !== undefined) {
        entity.setValue(PirateCannon, 'fireLineZ', opts.fireLineZ);
      }
      entity.setValue(PirateCannon, 'cooldown', opts.holdFire ? 1e9 : 0);
    }
    if (opts.holdFire) this.holdGuns(entity.index, true);

    this.events.push({
      type: 'spawn',
      step: this.steps,
      time: this.time,
      entityIndex: entity.index,
      generation: entity.generation,
      unitType,
      position: vec(opts.x, def.cruiseY, opts.z),
    });
    return entity.index;
  }

  /** Park / release every fire cadence carried by an entity or its gun children. */
  holdGuns(entityIndex: number, hold: boolean): void {
    const big = 1e9;
    for (const gun of this.gunsQuery.entities) {
      if (Number(gun.getValue(GunCycle, 'carrierIndex')) !== entityIndex) continue;
      if (hold) {
        gun.setValue(GunCycle, 'state', 'cooldown');
        gun.setValue(GunCycle, 'timer', big);
      }
    }
    for (const laser of this.lasersQuery.entities) {
      if (Number(laser.getValue(LaserCycle, 'carrierIndex')) !== entityIndex) {
        continue;
      }
      if (hold) {
        laser.setValue(LaserCycle, 'state', 'cooldown');
        laser.setValue(LaserCycle, 'timer', big);
      }
    }
  }

  releaseFire(entityIndex: number): void {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity) return;
    if (entity.hasComponent(PirateCannon)) {
      entity.setValue(PirateCannon, 'cooldown', 0);
    }
    for (const gun of this.gunsQuery.entities) {
      if (Number(gun.getValue(GunCycle, 'carrierIndex')) !== entityIndex) continue;
      gun.setValue(GunCycle, 'timer', 0);
    }
    for (const laser of this.lasersQuery.entities) {
      if (Number(laser.getValue(LaserCycle, 'carrierIndex')) !== entityIndex) {
        continue;
      }
      laser.setValue(LaserCycle, 'timer', 0);
    }
  }

  private defenderCores(): Entity[] {
    const list: Entity[] = [];
    for (const core of this.coresQuery.entities) {
      if (String(core.getValue(HitCore, 'faction')) !== 'defender') continue;
      if (core.hasComponent(Destroyed)) continue;
      list.push(core);
    }
    return list.sort((a, b) => a.index - b.index);
  }

  private worldCorePos(entity: Entity, out: Vector3): boolean {
    const object = entity.object3D;
    if (!object) return false;
    const name = String(entity.getValue(HitCore, 'nodeName'));
    const node =
      object.children.find((child) => child.name === name) ??
      object.getObjectByName(name);
    if (!node) return false;
    node.getWorldPosition(out);
    return true;
  }

  /** Snapshot a defender's hit_core world position into (x, y, z). */
  corePosition(entityIndex: number): [number, number, number] | null {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity || !entity.hasComponent(HitCore)) return null;
    if (!this.worldCorePos(entity, this.scratch)) return null;
    return vec(this.scratch.x, this.scratch.y, this.scratch.z);
  }

  /** Snapshot a defender's muzzle world position into (x, y, z). */
  muzzlePosition(entityIndex: number): [number, number, number] | null {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    const muzzle = entity?.object3D?.getObjectByName('muzzle');
    if (!muzzle) return null;
    muzzle.getWorldPosition(this.scratch);
    return vec(this.scratch.x, this.scratch.y, this.scratch.z);
  }

  private assignPirateTarget(
    ship: Entity,
    targetCoreIndex: number,
  ): boolean {
    const core = this.world.entityManager.getEntityByIndex(targetCoreIndex);
    if (!core || !core.hasComponent(HitCore) || core.hasComponent(Destroyed)) {
      return false;
    }
    if (!this.worldCorePos(core, this.scratch)) return false;
    ship.setValue(PirateCannon, 'targetCoreIndex', targetCoreIndex);
    ship.setValue(PirateCannon, 'targetX', this.scratch.x);
    ship.setValue(PirateCannon, 'targetY', this.scratch.y);
    ship.setValue(PirateCannon, 'targetZ', this.scratch.z);
    ship.setValue(PirateCannon, 'hasTarget', true);
    return true;
  }

  private assignLockTarget(gun: Entity, targetCoreIndex: number): boolean {
    const core = this.world.entityManager.getEntityByIndex(targetCoreIndex);
    if (!core || !core.hasComponent(HitCore) || core.hasComponent(Destroyed)) {
      return false;
    }
    if (!this.worldCorePos(core, this.scratch)) return false;
    gun.setValue(LockTarget, 'targetCoreIndex', targetCoreIndex);
    gun.setValue(LockTarget, 'targetX', this.scratch.x);
    gun.setValue(LockTarget, 'targetY', this.scratch.y);
    gun.setValue(LockTarget, 'targetZ', this.scratch.z);
    return true;
  }

  /**
   * Force a unit/gun to fire at the next opportunity. Optional
   * `targetCoreIndex` pins the victim cannon (default: let the stock random
   * acquisition choose).
   */
  forceFire(
    entityIndex: number,
    targetCoreIndex?: number,
  ): { ok: boolean; kind: string } {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity) return { ok: false, kind: 'missing' };
    if (entity.hasComponent(PirateCannon)) {
      if (
        targetCoreIndex !== undefined &&
        !this.assignPirateTarget(entity, targetCoreIndex)
      ) {
        return { ok: false, kind: 'bad-target' };
      }
      entity.setValue(PirateCannon, 'cooldown', 0);
      return { ok: true, kind: 'pirate' };
    }
    if (entity.hasComponent(GunCycle)) {
      if (
        targetCoreIndex !== undefined &&
        !this.assignLockTarget(entity, targetCoreIndex)
      ) {
        return { ok: false, kind: 'bad-target' };
      }
      entity.setValue(GunCycle, 'state', 'hold');
      entity.setValue(GunCycle, 'timer', 0);
      return { ok: true, kind: 'gun' };
    }
    if (entity.hasComponent(LaserCycle)) {
      if (
        targetCoreIndex !== undefined &&
        !this.assignLockTarget(entity, targetCoreIndex)
      ) {
        return { ok: false, kind: 'bad-target' };
      }
      if (String(entity.getValue(LaserCycle, 'state')) === 'cooldown') {
        entity.setValue(LaserCycle, 'state', 'turning');
      }
      return { ok: true, kind: 'laser' };
    }
    return { ok: false, kind: 'unarmed' };
  }

  /**
   * Open a drag session on a cannon by stamping the same whole-gesture tag
   * CannonAimSystem anchors. This drives the **rules layer's** view of a
   * drag; it does not synthesise pointer input, so it cannot prove anything
   * about drag sensitivity (that is S3-8 and needs real pointer events).
   */
  beginDrag(entityIndex: number): boolean {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity || !entity.hasComponent(CannonAim)) return false;
    entity.addComponent(AimDragging);
    return true;
  }

  /** Close a drag session; the rules layer sees the release edge next frame. */
  endDrag(entityIndex: number): boolean {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity || !entity.hasComponent(AimDragging)) return false;
    entity.removeComponent(AimDragging);
    return true;
  }

  /** Write the barrel pose directly, clamped to the entity's own envelope. */
  setAim(entityIndex: number, yawDeg: number, pitchDeg: number): boolean {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity || !entity.hasComponent(CannonAim)) return false;
    const yawRange = Number(entity.getValue(CannonAim, 'yawRangeDeg'));
    entity.setValue(
      CannonAim,
      'yawDeg',
      Math.max(-yawRange, Math.min(yawRange, yawDeg)),
    );
    entity.setValue(
      CannonAim,
      'pitchDeg',
      Math.max(
        Number(entity.getValue(CannonAim, 'pitchMinDeg')),
        Math.min(Number(entity.getValue(CannonAim, 'pitchMaxDeg')), pitchDeg),
      ),
    );
    return true;
  }

  /**
   * Point a cannon's barrel at a target core using the same vacuum solve the
   * rules layer uses for auto-tracking, and report the solved pose. Used to
   * build rule 3 scenarios without hand-computing angles.
   */
  aimAt(
    entityIndex: number,
    targetCoreIndex: number,
  ): { ok: boolean; yawDeg: number; pitchDeg: number; distance: number } {
    const fail = { ok: false, yawDeg: 0, pitchDeg: 0, distance: 0 };
    const cannon = this.world.entityManager.getEntityByIndex(entityIndex);
    const target = this.world.entityManager.getEntityByIndex(targetCoreIndex);
    if (!cannon || !target) return fail;
    const pivot = cannon.object3D?.getObjectByName('gun_rotate');
    const muzzle = cannon.object3D?.getObjectByName('muzzle');
    if (!pivot || !muzzle) return fail;
    if (!this.worldCorePos(target, this.scratch)) return fail;
    const coreX = this.scratch.x;
    const coreY = this.scratch.y;
    const coreZ = this.scratch.z;
    pivot.getWorldPosition(this.pivotScratch);
    muzzle.getWorldPosition(this.muzzleScratch);
    const dx = coreX - this.pivotScratch.x;
    const dy = coreY - this.pivotScratch.y;
    const dz = coreZ - this.pivotScratch.z;
    const horizontal = Math.hypot(dx, dz);
    if (horizontal < 1e-6) return fail;
    const tau = horizontal / COMBAT.defenderInterceptSpeed;
    const vy = dy / tau + 0.5 * COMBAT.gravity * tau;
    const yawDeg = (Math.atan2(-dx, -dz) * 180) / Math.PI;
    const pitchDeg =
      (Math.atan2(vy, COMBAT.defenderInterceptSpeed) * 180) / Math.PI;
    this.setAim(entityIndex, yawDeg, pitchDeg);
    return {
      ok: true,
      yawDeg,
      pitchDeg,
      distance: Math.hypot(
        coreX - this.muzzleScratch.x,
        coreY - this.muzzleScratch.y,
        coreZ - this.muzzleScratch.z,
      ),
    };
  }

  /** Read one entity's `FireControl` component (null when it carries none). */
  fireControl(entityIndex: number): Record<string, unknown> | null {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity) return null;
    return this.readFireControl(entity);
  }

  /**
   * Canvas-space pixel position of a cannon's hit core, plus the canvas
   * rect. S3-8 needs real pointer events, and a pointer event is only
   * meaningful if it lands on the barrel — this is what turns "somewhere on
   * screen" into "on that cannon".
   */
  screenPosition(entityIndex: number): {
    ok: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
  } {
    const fail = { ok: false, x: 0, y: 0, width: 0, height: 0 };
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity || !this.worldCorePos(entity, this.scratch)) return fail;
    const canvas = this.world.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const projected = this.scratch.clone().project(this.world.camera);
    return {
      ok: true,
      x: rect.left + ((projected.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - projected.y) / 2) * rect.height,
      width: rect.width,
      height: rect.height,
    };
  }

  /** Non-mutating component-role read for a live entity (S1/S2 scenarios). */  entityRole(entityIndex: number): {
    exists: boolean;
    index: number;
    generation: number | null;
    active: boolean;
    unitType: string | null;
    faction: string | null;
    hasHitCore: boolean;
    hasHealth: boolean;
    hasGunCycle: boolean;
    hasLaserCycle: boolean;
    hasPirateCannon: boolean;
    hasDamageAttribution: boolean;
  } {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity) {
      return {
        exists: false,
        index: entityIndex,
        generation: null,
        active: false,
        unitType: null,
        faction: null,
        hasHitCore: false,
        hasHealth: false,
        hasGunCycle: false,
        hasLaserCycle: false,
        hasPirateCannon: false,
        hasDamageAttribution: false,
      };
    }
    return {
      exists: true,
      index: entity.index,
      generation: entity.generation,
      active: entity.active,
      unitType: entity.hasComponent(HitCore)
        ? String(entity.getValue(HitCore, 'unitType') ?? '')
        : entity.hasComponent(UnitTag)
          ? String(entity.getValue(UnitTag, 'unitType') ?? '')
          : null,
      faction: entity.hasComponent(HitCore)
        ? String(entity.getValue(HitCore, 'faction') ?? '')
        : entity.hasComponent(UnitTag)
          ? String(entity.getValue(UnitTag, 'faction') ?? '')
          : null,
      hasHitCore: entity.hasComponent(HitCore),
      hasHealth: entity.hasComponent(Health),
      hasGunCycle: entity.hasComponent(GunCycle),
      hasLaserCycle: entity.hasComponent(LaserCycle),
      hasPirateCannon: entity.hasComponent(PirateCannon),
      hasDamageAttribution: entity.hasComponent(DamageAttribution),
    };
  }

  /** Directly write a unit's health pool (e.g. set 0, then step to let the
   *  stock death sweep kill it — death still goes through ShellHitSystem). */
  setHealth(entityIndex: number, value: number): boolean {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    if (!entity || !entity.hasComponent(Health)) return false;
    entity.setValue(Health, 'current', value);
    return true;
  }

  entityInfo(entityIndex: number): {
    exists: boolean;
    index: number;
    generation: number | null;
    active: boolean;
  } {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    return {
      exists: Boolean(entity),
      index: entityIndex,
      generation: entity ? entity.generation : null,
      active: entity ? entity.active : false,
    };
  }

  // ---------------------------------------------------------------- simulation stepping

  step(frames = 1, dt = DEFAULT_DT): void {
    for (let i = 0; i < frames; i += 1) this.advance(dt);
  }

  private advance(dt: number): void {
    this.lastDt = dt;
    const before = this.capture();
    this.time += dt;
    this.steps += 1;
    this.world.update(dt, this.time);
    const after = this.capture();
    this.processStep(before, after, dt);
    this.prev = after;
  }

  // ---------------------------------------------------------------- snapshots

  private capture(): Snapshot {
    const cores = new Map<number, CoreSnap>();
    const defenders = new Map<number, DefenderSnap>();
    const units = new Map<number, UnitSnap>();
    const guns = new Map<number, GunSnap>();
    const shells = new Map<number, ShellSnap>();

    for (const core of this.coresQuery.entities) {
      const index = core.index;
      const faction = String(core.getValue(HitCore, 'faction') ?? '');
      const pos = this.worldCorePos(core, this.scratch)
        ? {
            x: this.scratch.x,
            y: this.scratch.y,
            z: this.scratch.z,
          }
        : { x: 0, y: 0, z: 0 };
      const hasHealth = core.hasComponent(Health);
      cores.set(index, {
        index,
        generation: core.generation,
        unitType: String(core.getValue(HitCore, 'unitType') ?? ''),
        faction,
        radius: Number(core.getValue(HitCore, 'radius') ?? 0),
        health: hasHealth ? Number(core.getValue(Health, 'current')) : null,
        maxHealth: hasHealth ? Number(core.getValue(Health, 'max')) : null,
        destroyed: core.hasComponent(Destroyed),
        coreX: pos.x,
        coreY: pos.y,
        coreZ: pos.z,
      });

      if (faction === 'defender') {
        const object = core.object3D;
        const aim = core.hasComponent(CannonAim)
          ? {
              yawDeg: Number(core.getValue(CannonAim, 'yawDeg')),
              pitchDeg: Number(core.getValue(CannonAim, 'pitchDeg')),
            }
          : { yawDeg: null, pitchDeg: null };
        defenders.set(index, {
          index,
          generation: core.generation,
          unitType: String(core.getValue(HitCore, 'unitType') ?? ''),
          x: object ? object.position.x : 0,
          y: object ? object.position.y : 0,
          z: object ? object.position.z : 0,
          health: hasHealth ? Number(core.getValue(Health, 'current')) : null,
          maxHealth: hasHealth ? Number(core.getValue(Health, 'max')) : null,
          destroyed: core.hasComponent(Destroyed),
          yawDeg: aim.yawDeg,
          pitchDeg: aim.pitchDeg,
          dragging: core.hasComponent(AimDragging),
          fireCooldown: core.hasComponent(CannonFire)
            ? Number(core.getValue(CannonFire, 'cooldown'))
            : null,
          fireControl: this.readFireControl(core),
        });
      }
    }

    for (const unit of this.unitsQuery.entities) {
      const index = unit.index;
      const object = unit.object3D;
      units.set(index, {
        index,
        generation: unit.generation,
        unitType: String(unit.getValue(UnitTag, 'unitType') ?? ''),
        faction: String(unit.getValue(UnitTag, 'faction') ?? ''),
        x: object ? object.position.x : 0,
        y: object ? object.position.y : 0,
        z: object ? object.position.z : 0,
        state: String(unit.getValue(ShipMovement, 'state') ?? ''),
        targetX: Number(unit.getValue(ShipMovement, 'targetX') ?? 0),
        targetZ: Number(unit.getValue(ShipMovement, 'targetZ') ?? 0),
        pirCooldown: unit.hasComponent(PirateCannon)
          ? Number(unit.getValue(PirateCannon, 'cooldown'))
          : null,
        hasTarget: unit.hasComponent(PirateCannon)
          ? Boolean(unit.getValue(PirateCannon, 'hasTarget'))
          : false,
        targetCoreIndex: unit.hasComponent(PirateCannon)
          ? Number(unit.getValue(PirateCannon, 'targetCoreIndex'))
          : -1,
        fireLineZ: unit.hasComponent(PirateCannon)
          ? Number(unit.getValue(PirateCannon, 'fireLineZ'))
          : null,
      });
    }

    for (const gun of this.gunsQuery.entities) {
      guns.set(gun.index, {
        index: gun.index,
        kind: 'gun',
        state: String(gun.getValue(GunCycle, 'state') ?? ''),
        timer: Number(gun.getValue(GunCycle, 'timer') ?? 0),
        carrierIndex: Number(gun.getValue(GunCycle, 'carrierIndex') ?? -1),
        targetCoreIndex: gun.hasComponent(LockTarget)
          ? Number(gun.getValue(LockTarget, 'targetCoreIndex'))
          : -1,
      });
    }
    for (const laser of this.lasersQuery.entities) {
      guns.set(laser.index, {
        index: laser.index,
        kind: 'laser',
        state: String(laser.getValue(LaserCycle, 'state') ?? ''),
        timer: Number(laser.getValue(LaserCycle, 'timer') ?? 0),
        carrierIndex: Number(laser.getValue(LaserCycle, 'carrierIndex') ?? -1),
        targetCoreIndex: laser.hasComponent(LockTarget)
          ? Number(laser.getValue(LockTarget, 'targetCoreIndex'))
          : -1,
      });
    }

    for (const shell of this.shellsQuery.entities) {
      const index = shell.index;
      if (shell.hasComponent(BallisticFlight) === false) continue;
      const object = shell.object3D;
      shells.set(index, {
        index,
        faction: shell.hasComponent(ShellFaction)
          ? String(shell.getValue(ShellFaction, 'faction') ?? '')
          : '',
        unitType: shell.hasComponent(ShellFaction)
          ? String(shell.getValue(ShellFaction, 'unitType') ?? '')
          : '',
        damageMul: shell.hasComponent(ShellFaction)
          ? Number(shell.getValue(ShellFaction, 'damageMul') ?? 1)
          : 1,
        targetIndex: shell.hasComponent(ShellFaction)
          ? Number(shell.getValue(ShellFaction, 'targetIndex') ?? -1)
          : -1,
        targetGeneration: shell.hasComponent(ShellFaction)
          ? Number(shell.getValue(ShellFaction, 'targetGeneration') ?? -1)
          : -1,
        x: object ? object.position.x : 0,
        y: object ? object.position.y : 0,
        z: object ? object.position.z : 0,
        vx: Number(shell.getValue(BallisticFlight, 'vx') ?? 0),
        vy: Number(shell.getValue(BallisticFlight, 'vy') ?? 0),
        vz: Number(shell.getValue(BallisticFlight, 'vz') ?? 0),
      });
    }

    return { cores, defenders, units, guns, shells };
  }

  /** Generic read of a future `FireControl` component, if registered. */
  private readFireControl(entity: Entity): Record<string, unknown> | null {
    for (const component of entity.getComponents()) {
      const id = String((component as { id?: string }).id ?? '');
      if (id !== 'FireControl') continue;
      const schema = (component as { schema?: Record<string, unknown> })
        .schema;
      if (!schema) return {};
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(schema)) {
        let value: unknown;
        try {
          value = (entity as unknown as {
            getValue(c: unknown, k: string): unknown;
          }).getValue(component, key);
        } catch {
          value = null;
        }
        if (ArrayBuffer.isView(value)) {
          out[key] = Array.from(value as unknown as ArrayLike<number>);
        } else if (typeof value === 'number') {
          out[key] = round(value, 4);
        } else {
          out[key] = value;
        }
      }
      return out;
    }
    return null;
  }

  /**
   * S1 attribution evidence: every pooled shell still carrying ShellFaction
   * (airborne) plus every core carrying DamageAttribution. The `resolved`
   * field comes from the generation-checked resolver (null when the attacker
   * died / its slot was reused); `indexOccupant` is the raw live slot, so a
   * stale pair can be proven against a reused index directly.
   */
  getAttributionState(): {
    shells: Array<Record<string, unknown>>;
    cores: Array<Record<string, unknown>>;
  } {
    const unitTypeOf = (entity: Entity | null): string | null => {
      if (!entity) return null;
      if (entity.hasComponent(HitCore)) {
        return String(entity.getValue(HitCore, 'unitType') ?? '');
      }
      if (entity.hasComponent(UnitTag)) {
        return String(entity.getValue(UnitTag, 'unitType') ?? '');
      }
      return '';
    };
    const shells: Array<Record<string, unknown>> = [];
    for (const shell of this.shellPoolQuery.entities) {
      if (!shell.hasComponent(ShellFaction)) continue;
      shells.push({
        index: shell.index,
        generation: shell.generation,
        airborne: shell.hasComponent(BallisticFlight),
        faction: String(shell.getValue(ShellFaction, 'faction') ?? ''),
        unitType: String(shell.getValue(ShellFaction, 'unitType') ?? ''),
        shooterIndex: Number(shell.getValue(ShellFaction, 'shooterIndex')),
        shooterGeneration: Number(
          shell.getValue(ShellFaction, 'shooterGeneration'),
        ),
      });
    }
    shells.sort((a, b) => Number(a.index) - Number(b.index));
    const cores: Array<Record<string, unknown>> = [];
    for (const core of this.coresQuery.entities) {
      if (!core.hasComponent(DamageAttribution)) continue;
      const attackerIndex = Number(
        core.getValue(DamageAttribution, 'attackerIndex'),
      );
      const attackerGeneration = Number(
        core.getValue(DamageAttribution, 'attackerGeneration'),
      );
      const resolved = resolveAttacker(
        this.world,
        attackerIndex,
        attackerGeneration,
      );
      const firstAttackerIndex = Number(
        core.getValue(DamageAttribution, 'firstAttackerIndex'),
      );
      const firstAttackerGeneration = Number(
        core.getValue(DamageAttribution, 'firstAttackerGeneration'),
      );
      const firstResolved = resolveAttacker(
        this.world,
        firstAttackerIndex,
        firstAttackerGeneration,
      );
      const occupant =
        attackerIndex >= 0
          ? this.world.entityManager.getEntityByIndex(attackerIndex)
          : null;
      cores.push({
        coreIndex: core.index,
        coreGeneration: core.generation,
        coreUnitType: String(core.getValue(HitCore, 'unitType') ?? ''),
        coreFaction: String(core.getValue(HitCore, 'faction') ?? ''),
        coreHealth: core.hasComponent(Health)
          ? Number(core.getValue(Health, 'current'))
          : null,
        coreDestroyed: core.hasComponent(Destroyed),
        attackerIndex,
        attackerGeneration,
        serial: Number(core.getValue(DamageAttribution, 'serial')),
        source: String(core.getValue(DamageAttribution, 'source') ?? ''),
        firstAttackerIndex: Number(
          core.getValue(DamageAttribution, 'firstAttackerIndex'),
        ),
        firstAttackerGeneration: Number(
          core.getValue(DamageAttribution, 'firstAttackerGeneration'),
        ),
        firstSource: String(
          core.getValue(DamageAttribution, 'firstSource') ?? '',
        ),
        unattributed: Number(core.getValue(DamageAttribution, 'unattributed')),
        firstResolved: firstResolved
          ? {
              index: firstResolved.index,
              generation: firstResolved.generation,
              unitType: unitTypeOf(firstResolved),
            }
          : null,
        resolved: resolved
          ? {
              index: resolved.index,
              generation: resolved.generation,
              unitType: unitTypeOf(resolved),
            }
          : null,
        indexOccupant: occupant
          ? {
              index: occupant.index,
              generation: occupant.generation,
              active: occupant.active,
              unitType: unitTypeOf(occupant),
            }
          : null,
      });
    }
    cores.sort((a, b) => Number(a.coreIndex) - Number(b.coreIndex));
    return { shells, cores };
  }

  /**
   * S1-5 evidence: every pooled shell (airborne or free), whether it still
   * carries ShellFaction, and the shooter pair it would fire with. A free
   * pooled shell must have hasShellFaction=false and null shooter fields.
   */
  getShellPoolState(): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const shell of this.shellPoolQuery.entities) {
      const object = shell.object3D;
      const hasFaction = shell.hasComponent(ShellFaction);
      out.push({
        index: shell.index,
        generation: shell.generation,
        airborne: shell.hasComponent(BallisticFlight),
        hasShellFaction: hasFaction,
        faction: hasFaction
          ? String(shell.getValue(ShellFaction, 'faction') ?? '')
          : null,
        unitType: hasFaction
          ? String(shell.getValue(ShellFaction, 'unitType') ?? '')
          : null,
        shooterIndex: hasFaction
          ? Number(shell.getValue(ShellFaction, 'shooterIndex'))
          : null,
        shooterGeneration: hasFaction
          ? Number(shell.getValue(ShellFaction, 'shooterGeneration'))
          : null,
        visible: object ? object.visible : null,
      });
    }
    out.sort((a, b) => Number(a.index) - Number(b.index));
    return out;
  }

  // ---------------------------------------------------------------- event extraction

  private entityMuzzlePos(entityIndex: number, fallback: [number, number, number]): [number, number, number] {
    const entity = this.world.entityManager.getEntityByIndex(entityIndex);
    const muzzle = entity?.object3D?.getObjectByName('muzzle');
    if (!muzzle) return fallback;
    muzzle.getWorldPosition(this.scratch);
    return [this.scratch.x, this.scratch.y, this.scratch.z];
  }

  private dist3(
    a: [number, number, number],
    b: [number, number, number],
  ): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  private processStep(
    before: Snapshot,
    after: Snapshot,
    dt: number,
  ): void {
    interface Fired {
      index: number;
      unitType: string;
      faction: string;
      muzzle: [number, number, number];
    }
    const fired: Fired[] = [];
    const lasersFired: Fired[] = [];

    // Defender cannons: a fire this frame resets the cooldown from ~0 to
    // interval + jitter, so the after value jumps well above the expected
    // decrement.
    for (const [index, defender] of after.defenders) {
      const b = before.defenders.get(index);
      if (
        !b ||
        b.fireCooldown === null ||
        defender.fireCooldown === null
      ) {
        continue;
      }
      const expected = Math.max(0, b.fireCooldown - dt);
      if (defender.fireCooldown > expected + 0.5) {
        const fallback: [number, number, number] = [defender.x, defender.y, defender.z];
        fired.push({
          index,
          unitType: defender.unitType,
          faction: 'defender',
          muzzle: this.entityMuzzlePos(index, fallback),
        });
      }
    }

    for (const [index, unit] of after.units) {
      const b = before.units.get(index);
      if (!b || b.pirCooldown === null || unit.pirCooldown === null) continue;
      const expected = Math.max(0, b.pirCooldown - dt);
      if (unit.pirCooldown > expected + 0.5) {
        const fallback: [number, number, number] = [unit.x, unit.y, unit.z];
        fired.push({
          index,
          unitType: unit.unitType,
          faction: unit.faction,
          muzzle: this.entityMuzzlePos(index, fallback),
        });
      }
    }

    // Boss guns: the shot transition is hold -> cooldown.
    for (const [index, gun] of after.guns) {
      const b = before.guns.get(index);
      if (!b) continue;
      if (gun.kind === 'gun' && b.state !== 'cooldown' && gun.state === 'cooldown') {
        const fallback: [number, number, number] = [0, 0, 0];
        fired.push({
          index,
          unitType: 'islewrath-turret',
          faction: 'attacker',
          muzzle: this.entityMuzzlePos(index, fallback),
        });
      }
      if (gun.kind === 'laser' && b.state === 'charging' && gun.state === 'firing') {
        const fallback: [number, number, number] = [0, 0, 0];
        lasersFired.push({
          index,
          unitType: 'islewrath-turret',
          faction: 'attacker',
          muzzle: this.entityMuzzlePos(index, fallback),
        });
      }
    }

    // New airborne shells -> fire events, attributed to the nearest firer of
    // the same faction (a pooled shell index that was absent before).
    for (const [shellIndex, shell] of after.shells) {
      if (before.shells.has(shellIndex)) continue;
      const pos: [number, number, number] = [shell.x, shell.y, shell.z];
      let candidates = fired.filter((f) => f.faction === shell.faction);
      if (candidates.length === 0) {
        // Fallback: nearest same-faction combatant's muzzle/body.
        for (const defender of after.defenders.values()) {
          if (shell.faction !== 'defender') continue;
          candidates.push({
            index: defender.index,
            unitType: defender.unitType,
            faction: 'defender',
            muzzle: this.entityMuzzlePos(defender.index, [defender.x, defender.y, defender.z]),
          });
        }
        for (const unit of after.units.values()) {
          if (shell.faction !== unit.faction) continue;
          candidates.push({
            index: unit.index,
            unitType: unit.unitType,
            faction: unit.faction,
            muzzle: this.entityMuzzlePos(unit.index, [unit.x, unit.y, unit.z]),
          });
        }
      }
      let chosen = candidates[0];
      let best = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        const d = this.dist3(pos, candidate.muzzle);
        if (d < best) {
          best = d;
          chosen = candidate;
        }
      }
      const attackerIndex = chosen ? chosen.index : -1;
      const attackerUnitType = chosen ? chosen.unitType : shell.unitType;
      const attackerFaction = chosen ? chosen.faction : shell.faction;
      this.shellLedger.set(shellIndex, {
        attackerIndex,
        attackerUnitType,
        attackerFaction,
        step: this.steps,
      });
      this.events.push({
        type: 'fire',
        step: this.steps,
        time: round(this.time),
        attackerIndex,
        attackerUnitType,
        attackerFaction,
        shellIndex,
        position: vec(shell.x, shell.y, shell.z),
      });
    }

    // Laser / death-light beats have no shell: record them as fire events too
    // so the count reflects every attack, not just projectile launches.
    for (const laser of lasersFired) {
      this.events.push({
        type: 'fire',
        step: this.steps,
        time: round(this.time),
        attackerIndex: laser.index,
        attackerUnitType: laser.unitType,
        attackerFaction: laser.faction,
        shellIndex: null,
        position: vec(laser.muzzle[0], laser.muzzle[1], laser.muzzle[2]),
      });
    }

    // Vanished shells: remember their final component position (the pooled
    // mesh stays where the flight ended even after the tags are dropped).
    const vanished: Array<{
      index: number;
      pos: [number, number, number];
      ledger: {
        attackerIndex: number;
        attackerUnitType: string;
        attackerFaction: string;
      } | null;
    }> = [];
    for (const [shellIndex] of before.shells) {
      if (after.shells.has(shellIndex)) continue;
      const entity = this.world.entityManager.getEntityByIndex(shellIndex);
      const object = entity?.object3D;
      if (!object) continue;
      const ledger = this.shellLedger.get(shellIndex) ?? null;
      vanished.push({
        index: shellIndex,
        pos: [object.position.x, object.position.y, object.position.z],
        ledger,
      });
      this.shellLedger.delete(shellIndex);
    }

    // Health deltas: covers every damage path (shell, laser, death light).
    interface Damaged {
      core: CoreSnap;
      healthBefore: number;
      healthAfter: number;
      destroyedAfter: boolean;
      presentAfter: boolean;
    }
    const damaged: Damaged[] = [];
    for (const core of before.cores.values()) {
      if (core.health === null) continue;
      if (core.health <= 0 || core.destroyed) continue;
      const afterCore = after.cores.get(core.index);
      const healthAfter = afterCore?.health ?? 0;
      const destroyedAfter = afterCore ? afterCore.destroyed : true;
      const presentAfter = Boolean(afterCore);
      if (!presentAfter || healthAfter < core.health || destroyedAfter) {
        damaged.push({
          core,
          healthBefore: core.health,
          healthAfter,
          destroyedAfter,
          presentAfter,
        });
      }
    }
    damaged.sort((a, b) => a.core.index - b.core.index);

    // S3-6 exact ledger: for every lock-bound shell that vanished this step,
    // did the core it was bound to lose health?
    //
    // `targetGone` alone is NOT the Q3 exemption: it also fires on the **kill
    // shot**, where this very shell destroyed the target and the core left
    // the snapshot in the same step. Reading `targetGone` as "the target had
    // already died" counted every kill as a Q3 miss (measured: 3 per baseline
    // run, all of them `targetGone && landed`). The Q3 case is
    // `targetGone && !landed` — the target was already dead, so the shell
    // could not damage anything and fell in the water.
    const damagedKeys = new Set<string>();
    for (const entry of damaged) {
      damagedKeys.add(`${entry.core.index}:${entry.core.generation}`);
    }
    for (const [shellIndex, snap] of before.shells) {
      if (after.shells.has(shellIndex)) continue;
      if (snap.targetIndex < 0 || snap.targetGeneration < 0) continue;
      const afterCore = after.cores.get(snap.targetIndex);
      const targetGone =
        !afterCore || afterCore.generation !== snap.targetGeneration;
      const landed = damagedKeys.has(
        `${snap.targetIndex}:${snap.targetGeneration}`,
      );
      this.boundShots.push({
        step: this.steps,
        time: round(this.time),
        shellIndex,
        targetIndex: snap.targetIndex,
        targetGeneration: snap.targetGeneration,
        targetGone,
        landed,
        /** Q3: the target had already died, so this shell hit nothing. */
        q3Miss: targetGone && !landed,
      });
    }

    // Match vanished shells to damaged cores by nearest final position.
    interface Pair {
      dIdx: number;
      vIdx: number;
      dist: number;
    }
    const pairs: Pair[] = [];
    for (let d = 0; d < damaged.length; d += 1) {
      const entry = damaged[d];
      const afterCore = after.cores.get(entry.core.index);
      const targets: Array<[number, number, number]> = [
        [entry.core.coreX, entry.core.coreY, entry.core.coreZ],
      ];
      if (afterCore) {
        targets.push([afterCore.coreX, afterCore.coreY, afterCore.coreZ]);
      }
      for (let v = 0; v < vanished.length; v += 1) {
        let best = Number.POSITIVE_INFINITY;
        for (const t of targets) {
          best = Math.min(best, this.dist3(vanished[v].pos, t));
        }
        pairs.push({ dIdx: d, vIdx: v, dist: best });
      }
    }
    pairs.sort((a, b) => a.dist - b.dist);
    const usedDamaged = new Set<number>();
    const usedVanished = new Set<number>();
    const hitByCore = new Map<number, { shellIndex: number } | null>();
    for (const pair of pairs) {
      if (usedDamaged.has(pair.dIdx) || usedVanished.has(pair.vIdx)) continue;
      const entry = damaged[pair.dIdx];
      const tolerance = entry.core.radius * COMBAT.shellHitRadiusScale + 0.65;
      if (pair.dist > tolerance) continue;
      usedDamaged.add(pair.dIdx);
      usedVanished.add(pair.vIdx);
      hitByCore.set(entry.core.index, { shellIndex: vanished[pair.vIdx].index });
    }

    for (let d = 0; d < damaged.length; d += 1) {
      const entry = damaged[d];
      const damage = round(entry.healthBefore - entry.healthAfter);
      const matched = hitByCore.get(entry.core.index);
      if (matched) {
        const v = vanished.find((s) => s.index === matched.shellIndex)!;
        const ledger = v.ledger;
        this.events.push({
          type: 'hit',
          step: this.steps,
          time: round(this.time),
          attackerIndex: ledger ? ledger.attackerIndex : null,
          attackerUnitType: ledger ? ledger.attackerUnitType : '',
          attackerFaction: ledger ? ledger.attackerFaction : '',
          shellIndex: matched.shellIndex,
          victimIndex: entry.core.index,
          victimUnitType: entry.core.unitType,
          victimFaction: entry.core.faction,
          damage,
          victimHealthAfter: round(entry.healthAfter),
          impactPosition: vec(v.pos[0], v.pos[1], v.pos[2]),
        });
      } else {
        const laser = lasersFired[0];
        this.events.push({
          type: 'damage',
          step: this.steps,
          time: round(this.time),
          source: laser ? 'laser' : 'direct',
          attackerIndex: laser ? laser.index : null,
          victimIndex: entry.core.index,
          victimUnitType: entry.core.unitType,
          victimFaction: entry.core.faction,
          damage,
          victimHealthAfter: round(entry.healthAfter),
        });
      }
    }

    // Deaths: a live core that is gone or tagged Destroyed after the step.
    const diedThisStep = new Set<number>();
    for (const event of this.events) {
      if (event.type === 'hit' || event.type === 'damage') {
        if (event.step === this.steps) diedThisStep.add(event.victimIndex);
      }
    }
    const beforeCores = [...before.cores.values()].sort(
      (a, b) => a.index - b.index,
    );
    for (const core of beforeCores) {
      if (core.health === null || core.destroyed) continue;
      const afterCore = after.cores.get(core.index);
      const died = !afterCore || afterCore.destroyed;
      if (!died) continue;
      this.deathCounter += 1;
      this.events.push({
        type: 'death',
        step: this.steps,
        time: round(this.time),
        order: this.deathCounter,
        entityIndex: core.index,
        generation: core.generation,
        unitType: core.unitType,
        faction: core.faction,
        healthBefore: round(core.health),
        cause: diedThisStep.has(core.index) ? 'damage' : 'unknown',
      });
    }

    // Defender fire-control state sequence: only on change (health, destroyed,
    // aim, and the future FireControl component if present). Iterated in
    // entity.index order so the emitted sequence does not depend on query
    // order (same-frame changes must be recorded deterministically).
    this.defenderScratch.length = 0;
    for (const defender of after.defenders.values()) {
      this.defenderScratch.push(defender);
    }
    this.defenderScratch.sort((a, b) => a.index - b.index);
    for (const defender of this.defenderScratch) {
      const state: Record<string, unknown> = {
        unitType: defender.unitType,
        health: defender.health === null ? null : round(defender.health),
        destroyed: defender.destroyed,
        yawDeg: defender.yawDeg === null ? null : round(defender.yawDeg),
        pitchDeg: defender.pitchDeg === null ? null : round(defender.pitchDeg),
        dragging: defender.dragging,
        fireControl: defender.fireControl,
      };
      const key = JSON.stringify(state);
      if (this.lastStateKey.get(defender.index) === key) continue;
      this.lastStateKey.set(defender.index, key);
      this.stateSequence.push({
        step: this.steps,
        time: round(this.time),
        entityIndex: defender.index,
        state,
      });
    }
  }

  // ---------------------------------------------------------------- reports

  /** Distance (muzzle -> enemy hit_core) matrix for every defender × attacker core. */
  distances(): Array<{
    defenderIndex: number;
    defenderMuzzle: [number, number, number] | null;
    targetIndex: number;
    targetUnitType: string;
    distance: number | null;
    horizontal: number | null;
  }> {
    const out: Array<{
      defenderIndex: number;
      defenderMuzzle: [number, number, number] | null;
      targetIndex: number;
      targetUnitType: string;
      distance: number | null;
      horizontal: number | null;
    }> = [];
    const defenders = [...this.coresQuery.entities]
      .filter(
        (e) =>
          String(e.getValue(HitCore, 'faction')) === 'defender' &&
          !e.hasComponent(Destroyed),
      )
      .sort((a, b) => a.index - b.index);
    const targets = [...this.coresQuery.entities]
      .filter((e) => String(e.getValue(HitCore, 'faction')) === 'attacker')
      .sort((a, b) => a.index - b.index);
    for (const defender of defenders) {
      const muzzleNode = defender.object3D?.getObjectByName('muzzle');
      let muzzle: [number, number, number] | null = null;
      if (muzzleNode) {
        muzzleNode.getWorldPosition(this.scratch);
        muzzle = vec(this.scratch.x, this.scratch.y, this.scratch.z);
      }
      for (const target of targets) {
        const targetPos = this.worldCorePos(target, this.scratch)
          ? vec(this.scratch.x, this.scratch.y, this.scratch.z)
          : null;
        if (!muzzle || !targetPos) {
          out.push({
            defenderIndex: defender.index,
            defenderMuzzle: muzzle,
            targetIndex: target.index,
            targetUnitType: String(target.getValue(HitCore, 'unitType') ?? ''),
            distance: null,
            horizontal: null,
          });
          continue;
        }
        const dx = targetPos[0] - muzzle[0];
        const dy = targetPos[1] - muzzle[1];
        const dz = targetPos[2] - muzzle[2];
        out.push({
          defenderIndex: defender.index,
          defenderMuzzle: muzzle,
          targetIndex: target.index,
          targetUnitType: String(target.getValue(HitCore, 'unitType') ?? ''),
          distance: round(Math.hypot(dx, dy, dz)),
          horizontal: round(Math.hypot(dx, dz)),
        });
      }
    }
    return out;
  }

  getState(): {
    time: number;
    steps: number;
    defenders: Array<Record<string, unknown>>;
    units: Array<Record<string, unknown>>;
    cores: Array<Record<string, unknown>>;
    shells: Array<Record<string, unknown>>;
  } {
    const snap = this.capture();
    return {
      time: round(this.time),
      steps: this.steps,
      defenders: [...snap.defenders.values()]
        .sort((a, b) => a.index - b.index)
        .map((d) => ({
          index: d.index,
          generation: d.generation,
          unitType: d.unitType,
          health: d.health,
          destroyed: d.destroyed,
          yawDeg: d.yawDeg,
          pitchDeg: d.pitchDeg,
          dragging: d.dragging,
          fireControl: d.fireControl,
          position: vec(d.x, d.y, d.z),
        })),
      units: [...snap.units.values()]
        .sort((a, b) => a.index - b.index)
        .map((u) => ({
          index: u.index,
          generation: u.generation,
          unitType: u.unitType,
          faction: u.faction,
          state: u.state,
          position: vec(u.x, u.y, u.z),
          targetCoreIndex: u.targetCoreIndex,
        })),
      cores: [...snap.cores.values()]
        .sort((a, b) => a.index - b.index)
        .map((c) => ({
          index: c.index,
          generation: c.generation,
          unitType: c.unitType,
          faction: c.faction,
          health: c.health,
          destroyed: c.destroyed,
          corePosition: vec(c.coreX, c.coreY, c.coreZ),
        })),
      shells: [...snap.shells.values()]
        .sort((a, b) => a.index - b.index)
        .map((s) => ({
          index: s.index,
          faction: s.faction,
          unitType: s.unitType,
          // Lock binding (S3-7): -1 / -1 marks a free shell.
          targetIndex: s.targetIndex,
          targetGeneration: s.targetGeneration,
          position: vec(s.x, s.y, s.z),
        })),
    };
  }

  /**
   * Same-time snapshot the director is in (phase + outcome tags), for
   * reporting whether a baseline run ended in victory / defeat.
   */
  directorState(): Record<string, unknown> {
    const wave = this.waveSystem() as unknown as { director: Entity };
    const director = wave.director;
    return {
      phase: String(director.getValue(LevelDirector, 'phase') ?? ''),
      gameStarted: director.hasComponent(GameStarted),
      gameOver: director.hasComponent(GameOver),
      paused: director.hasComponent(GamePaused),
      endless: director.hasComponent(EndlessMode),
      waveIntermission: director.hasComponent(WaveIntermission),
      nextWaveCommand: director.hasComponent(NextWaveCommand),
      chiefDown: director.hasComponent(ChiefDown),
    };
  }

  getReport(): FixtureReport {
    const snap = this.capture();
    let defenderFireCount = 0;
    let attackerFireCount = 0;
    const fireByUnitType: Record<string, number> = {};
    let hitCount = 0;
    let directDamageCount = 0;
    let damageToAttackers = 0;
    let damageToDefenders = 0;
    const deaths: FixtureReport['summary']['deaths'] = [];

    for (const event of this.events) {
      if (event.type === 'fire') {
        if (event.attackerFaction === 'defender') defenderFireCount += 1;
        else attackerFireCount += 1;
        const key = `${event.attackerFaction}:${event.attackerUnitType}`;
        fireByUnitType[key] = (fireByUnitType[key] ?? 0) + 1;
      } else if (event.type === 'hit') {
        hitCount += 1;
        if (event.victimFaction === 'attacker') damageToAttackers += event.damage;
        else damageToDefenders += event.damage;
      } else if (event.type === 'damage') {
        directDamageCount += 1;
        if (event.victimFaction === 'attacker') damageToAttackers += event.damage;
        else damageToDefenders += event.damage;
      } else if (event.type === 'death') {
        deaths.push({
          order: event.order,
          step: event.step,
          time: event.time,
          entityIndex: event.entityIndex,
          generation: event.generation,
          unitType: event.unitType,
          faction: event.faction,
        });
      }
    }

    let defenderHealthTotal = 0;
    for (const defender of snap.defenders.values()) {
      if (defender.health !== null) defenderHealthTotal += defender.health;
    }
    let attackerHpRemaining = 0;
    for (const core of snap.cores.values()) {
      if (core.faction !== 'attacker' || core.health === null) continue;
      attackerHpRemaining += core.health;
    }

    return {
      meta: {
        seed: this.seedValue,
        time: round(this.time),
        steps: this.steps,
        dt: this.lastDt,
        frozen: this.frozen,
      },
      summary: {
        defenderFireCount,
        attackerFireCount,
        fireByUnitType,
        hitCount,
        directDamageCount,
        shellSplashes:
          defenderFireCount + attackerFireCount - hitCount - directDamageCount,
        damageToAttackers: round(damageToAttackers),
        damageToDefenders: round(damageToDefenders),
        deaths,
        defenderHealthTotal: round(defenderHealthTotal),
        attackerHpRemaining: round(attackerHpRemaining),
        boundShotCount: this.boundShots.length,
        boundHitCount: this.boundShots.filter((s) => s.landed).length,
        boundTargetGoneCount: this.boundShots.filter((s) => s.targetGone)
          .length,
        boundQ3MissCount: this.boundShots.filter((s) => s.q3Miss).length,
        boundShots: this.boundShots,
      },
      events: this.events,
      stateSequence: this.stateSequence,
      finalState: this.getState(),
    };
  }
}

export function installDevFixture(world: World): void {
  const fixture = new DevFixture(world);
  const api = {
    get ready(): boolean {
      return true;
    },
    booted: () => fixture.isBooted(),
    bootBattle: () => fixture.bootBattle(),
    freeze: () => fixture.freeze(),
    isFrozen: () => fixture.isFrozen(),
    seed: (n: number) => fixture.seed(n),
    unseed: () => fixture.unseed(),
    reset: () => fixture.reset(),
    resetRecorder: () => fixture.resetRecorder(),
    beginLevel: (
      spec?: LevelSpec,
      opts?: { pauseDirector?: boolean },
    ) => fixture.beginLevel(spec, opts),
    spawnAt: (
      unitType: string,
      opts: {
        x: number;
        z: number;
        stopped?: boolean;
        holdFire?: boolean;
        fireLineZ?: number;
        rotationY?: number;
        targetX?: number;
        targetZ?: number;
      },
    ) => fixture.spawnAt(unitType, opts),
    holdGuns: (index: number, hold: boolean) => fixture.holdGuns(index, hold),
    releaseFire: (index: number) => fixture.releaseFire(index),
    forceFire: (index: number, targetCoreIndex?: number) =>
      fixture.forceFire(index, targetCoreIndex),
    beginDrag: (index: number) => fixture.beginDrag(index),
    endDrag: (index: number) => fixture.endDrag(index),
    setAim: (index: number, yawDeg: number, pitchDeg: number) =>
      fixture.setAim(index, yawDeg, pitchDeg),
    aimAt: (index: number, targetCoreIndex: number) =>
      fixture.aimAt(index, targetCoreIndex),
    fireControl: (index: number) => fixture.fireControl(index),
    screenPosition: (index: number) => fixture.screenPosition(index),
    setHealth: (index: number, value: number) =>
      fixture.setHealth(index, value),
    entityInfo: (index: number) => fixture.entityInfo(index),
    entityRole: (index: number) => fixture.entityRole(index),
    corePosition: (index: number) => fixture.corePosition(index),
    muzzlePosition: (index: number) => fixture.muzzlePosition(index),
    step: (frames?: number, dt?: number) => fixture.step(frames, dt),
    distances: () => fixture.distances(),
    getState: () => fixture.getState(),
    getAttributionState: () => fixture.getAttributionState(),
    getShellPoolState: () => fixture.getShellPoolState(),
    gameRngState: (index: number, count?: number) =>
      fixture.gameRngState(index, count),
    drawGameRandom: (index: number, count?: number) =>
      fixture.drawGameRandom(index, count),
    clearAllAttribution: () => fixture.clearAllAttribution(),
    queryOrder: () => fixture.queryOrder(),
    getReport: () => fixture.getReport(),
    directorState: () => fixture.directorState(),
  };
  (window as unknown as { __hdFixture?: typeof api }).__hdFixture = api;
}
