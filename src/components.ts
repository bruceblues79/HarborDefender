/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { createComponent, defineComponents } from '@iwsdk/core';
import { COMBAT, ECONOMY, PROPELLER_SPIN_RAD, SHIP_STOP_Z_MIN, SHIP_Y, WAKE_RADIUS } from './level-config.js';

/** Marks the ocean body entity so OceanSystem can find it via query. */
export const OceanTag = createComponent('OceanTag', {});

/**
 * Marks an entity as a source of concentric wake ripples on the ocean.
 * OceanSystem feeds active sources into the ocean shader's uniform array.
 * Toggle `active` to turn ripples on (sailing) or off (anchored / stopped).
 * Works for ships, shells, or any object that should disturb the surface.
 */
export const WakeSource = createComponent('WakeSource', {
  /** Current ripple strength 0..1. OceanSystem eases toward targetStrength. */
  strength: { type: 'Float32', default: 1.0 },
  /** Target strength — set to 0 to fade out, 1 to fade in. */
  targetStrength: { type: 'Float32', default: 1.0 },
  /** Current radius (m) of the ripple's influence on the surface. */
  radius: { type: 'Float32', default: 1.25 },
  /** Target radius (m); OceanSystem eases radius toward it. */
  targetRadius: { type: 'Float32', default: 1.25 },
  /** Peak-to-peak wave height (m) at the centre of the ripple. */
  amplitude: { type: 'Float32', default: 0.015 },
  /** Spatial frequency of the concentric rings (waves per metre). */
  frequency: { type: 'Float32', default: 15.0 },
  /** How fast the rings travel outward (m/s). */
  speed: { type: 'Float32', default: 3.0 },
});

/**
 * Single-instance director state for the level -> wave -> unit flow. Exactly
 * one entity carries it, owned and written by LevelWaveSystem.
 */
export const LevelDirector = createComponent('LevelDirector', {
  /** 'waiting-start' | 'dispatching' | 'clearing' | 'wave-gap' | 'level-gap' | 'game-cleared' | 'defeated' */
  phase: { type: 'String', default: 'waiting-start' },
  /** Index into the active level list. */
  levelIndex: { type: 'Int32', default: 0 },
  /** Index into the current level's waves. */
  waveIndex: { type: 'Int32', default: 0 },
  /** Units of the current wave still to be dispatched. */
  pendingUnits: { type: 'Int32', default: 0 },
  /** Countdown to the next dispatch, or to the next wave/level. */
  timer: { type: 'Float32', default: 0 },
});

/** Marks a dispatched combat unit and records what it is. */
export const UnitTag = createComponent('UnitTag', {
  /** unitType id from UNIT_TYPES (e.g. 'pirate-ship'). */
  unitType: { type: 'String', default: '' },
  /** 'attacker' | 'defender' — the director only counts attackers. */
  faction: { type: 'String', default: 'attacker' },
});

/**
 * Sail-in behaviour for attacker ships: a straight run from the ocean's far
 * edge to a rolled target point short of the wall. Plain scalars so a
 * designer can read a unit's real state from the inspector.
 */
export const ShipMovement = createComponent('ShipMovement', {
  /** Movement pattern id (see MovementPattern in level-config). */
  pattern: { type: 'String', default: 'default-ship' },
  /** 'moving' | 'stopped' */
  state: { type: 'String', default: 'moving' },
  /** World x the ship emerged at (z is always the ocean's far edge). */
  spawnX: { type: 'Float32', default: 0 },
  /** World x of the sail target, rolled across the ocean width. */
  targetX: { type: 'Float32', default: 0 },
  /** World z of the sail target, rolled between SHIP_STOP_Z_MIN and _MAX. */
  targetZ: { type: 'Float32', default: 0 },
  /** Forward speed (m/s). */
  speed: { type: 'Float32', default: 0.4 },
  /** World y held while under way — ships at the waterline, flyers aloft. */
  cruiseY: { type: 'Float32', default: SHIP_Y },
  /** Gap (m) kept behind a same-type ship ahead along the travel direction. */
  stopDistance: { type: 'Float32', default: 1.1 },
  /** Lateral half-width (m) used for "ahead of me" obstacle checks. */
  laneHalfWidth: { type: 'Float32', default: 0.35 },
  /** Set while a ship ahead keeps this one waiting. */
  blocked: { type: 'Boolean', default: false },
  /**
   * This hull's own wake radius (m) — the unit sheet's wakeRadius at spawn.
   * ShipMovementSystem retargets the WakeSource between this and half of it;
   * per-entity so oversized hulls (the boss) churn ship-scaled ripples.
   */
  wakeRadius: { type: 'Float32', default: WAKE_RADIUS },
});

/**
 * Driven rotor of a flying unit (the bombardier's and ornithopter's
 * propellers). Presence of this component *is* the tag "has a spinning
 * rotor": PropellerSpinSystem resolves the model's `propellers` node and
 * turns each child rotor about its local +Y. A hovering flyer keeps its
 * rotors turning, so motion state does not gate the spin.
 */
export const PropellerSpin = createComponent('PropellerSpin', {
  /** Rotor speed, radians per second. */
  speed: { type: 'Float32', default: PROPELLER_SPIN_RAD },
});

/**
 * Materialisation countdown for a freshly dispatched unit. Carrying this
 * component *is* the tag "hull still fading in": SpawnFadeSystem drives the
 * materials and removes it once the unit is solid, so nothing downstream has
 * to know a fade ever happened. Movement runs in parallel, not after it.
 */
export const SpawnFade = createComponent('SpawnFade', {
  /** Seconds the materialisation takes. */
  duration: { type: 'Float32', default: 0.9 },
  /** Seconds elapsed so far. */
  elapsed: { type: 'Float32', default: 0 },
});

/**
 * Rotation-only billboard: BillboardSystem yaws the entity so its +Z face
 * looks at the viewer, without moving it. For world-anchored panels that must
 * stay put while turning to face the player — IWSDK's Follower is a
 * head-following panel and would drag the anchor with the player.
 */
export const Billboard = createComponent('Billboard', {
  /** Keep true for yaw-only turning; false also allows pitch. */
  lockY: { type: 'Boolean', default: true },
});

/** Declarative scale animation used by panels for appear / disappear. */
export const PanelScaleAnim = createComponent('PanelScaleAnim', {
  /** Scale the panel eases toward. */
  targetScale: { type: 'Float32', default: 1 },
  /** Current scale; PanelScaleSystem writes the object transform from it. */
  currentScale: { type: 'Float32', default: 1 },
  /** Easing speed in scale units per second. */
  speed: { type: 'Float32', default: 4 },
});

/**
 * Marks a RayInteractable whose presses belong to its own UI — the flat-mode
 * camera rig (CameraOrbitSystem) refuses to orbit/pinch any pointer that is
 * pressed on an entity carrying this tag, exactly like it does for cannon
 * aim drags. Attach to the ROOT entity of a UIKitML panel so every child
 * element (rows, scroll areas, padding gaps) is covered by one tag.
 */
export const CameraBlocker = createComponent('CameraBlocker', {});

/**
 * Marks a pooled projectile living in CannonFireSystem's pools. A projectile
 * is free exactly while it does NOT carry `BallisticFlight` — presence of
 * the flight component is the "airborne" tag, so no separate in-use flag
 * exists.
 */
export const ShellTag = createComponent('ShellTag', {});

/** Marks pooled stone projectiles inside the ShellTag pool (ornithopter). */
export const StoneTag = createComponent('StoneTag', {});

/**
 * Singleton tag on the trajectory-guide entity owned by
 * TrajectoryPreviewSystem: an InstancedMesh of sparse unlit cubes redrawn
 * every frame while a defense unit is being aim-dragged. Pure visual —
 * no RayInteractable, no state fields.
 */
export const TrajectoryPreview = createComponent('TrajectoryPreview', {});

/**
 * Explicit "this cannon is mid-drag" tag, written and cleared only by
 * CannonAimSystem at its drag-session anchors (browser pointer anchoring /
 * XR grab, and their releases). Unlike the transient `Pressed` hover tag —
 * which InputSystem clears the moment the pointer slides off the mount —
 * this tag lives for the whole gesture, matching the drag itself.
 */
export const AimDragging = createComponent('AimDragging', {});

/**
 * Cannon recoil state, driven by CannonRecoilSystem. `travel` is the whole
 * cannon's backward offset along the gun pivot's local +Z (the muzzle fires
 * down -Z), `velocity` its rate of change. CannonFireSystem adds a backward
 * kick to `velocity` on every shot; the system springs both back to rest.
 */
export const CannonRecoil = createComponent('CannonRecoil', {
  /** Current backward cannon offset (m); written by CannonRecoilSystem. */
  travel: { type: 'Float32', default: 0 },
  /** Offset velocity (m/s); the shot kicks it, the spring drains it. */
  velocity: { type: 'Float32', default: 0 },
});

/**
 * Auto-fire ability of a cannon's muzzle: launch one pooled shell every
 * `interval` seconds. When the pool is empty the shot is skipped and retried
 * shortly, so a busy pool degrades to a slower fire rate, never a stall.
 */
export const CannonFire = createComponent('CannonFire', {
  /** Seconds between two shots. */
  interval: { type: 'Float32', default: COMBAT.fireInterval },
  /** Countdown to the next shot; written only by CannonFireSystem. */
  cooldown: { type: 'Float32', default: 0 },
  /**
   * Attacker unit id stamped onto fired shells (ShellFaction.unitType) so
   * ShellHitSystem can look the damage up in DAMAGE_MATRIX.
   */
  unitType: { type: 'String', default: '' },
});

/**
 * Flight state for a shell: carrying this *is* the tag "shell airborne".
 * Plain scalars so a shell's velocity stays inspector-readable; BallisticSystem
 * is the only writer. `drag` is the shell's linear air-drag coefficient (1/s):
 * city shells launch with COMBAT.shellDrag, while the pirate/boss intercept
 * solves assume vacuum flight and keep the 0 default. Removed on splash-down,
 * returning the shell to the pool.
 */
export const BallisticFlight = createComponent('BallisticFlight', {
  vx: { type: 'Float32', default: 0 },
  vy: { type: 'Float32', default: 0 },
  vz: { type: 'Float32', default: 0 },
  drag: { type: 'Float32', default: 0 },
  /** Seconds flown; BallisticSystem is the only writer. */
  elapsed: { type: 'Float32', default: 0 },
  /**
   * Arrival deadline (s) for a **lock-bound** shell, 0 = none. A locked
   * defender shell is solved to arrive at its target exactly at
   * `duration = horizontalDistance / defenderInterceptSpeed`; ShellHitSystem
   * honours that deadline so the lock-on guarantee holds even when the
   * target changed velocity after launch (the visible column may drift, the
   * hit may not — the boss laser's `lockedCoreIndex` precedent). Free shots
   * (every attacker shell, every pre-S3 shell) keep 0 and end on geometry,
   * water or the far edge.
   */
  duration: { type: 'Float32', default: 0 },
});

/**
 * Cannon aim state — the single truth for traverse and elevation.
 * CannonAimSystem writes it from drag input (browser drag / XR pinch-drag via
 * the native `Pressed` tag) and applies it every frame: yaw on the cannon
 * root, pitch on the gun_rotate pivot. Yaw and pitch limits are per-entity
 * scalars; the defaults reproduce the stock cannon envelope.
 */
export const CannonAim = createComponent('CannonAim', {
  /** Whole-cannon traverse, degrees, clamped ±yawRangeDeg. */
  yawDeg: { type: 'Float32', default: 0 },
  /** Per-entity traverse half-range (deg) — stock cannon: COMBAT.aimYawRange. */
  yawRangeDeg: { type: 'Float32', default: COMBAT.aimYawRange },
  /** Barrel elevation, degrees, clamped [pitchMinDeg, pitchMaxDeg]. */
  pitchDeg: { type: 'Float32', default: COMBAT.aimPitchDefault },
  /** Per-entity elevation floor (deg) — stock cannon: COMBAT.aimPitchMin. */
  pitchMinDeg: { type: 'Float32', default: COMBAT.aimPitchMin },
  /** Per-entity elevation ceiling (deg) — stock cannon: COMBAT.aimPitchMax. */
  pitchMaxDeg: { type: 'Float32', default: COMBAT.aimPitchMax },
});

/**
 * Splash ripple countdown. Carrying this *is* the tag "ripple still fading":
 * SplashSystem drives the WakeSource strength 1 -> 0 over `duration`, then
 * disposes the entity so it leaves OceanSystem's wake list for good.
 */
export const SplashFade = createComponent('SplashFade', {
  /** Seconds the ripple takes to fade out. */
  duration: { type: 'Float32', default: COMBAT.splashDuration },
  /** Seconds elapsed so far. */
  elapsed: { type: 'Float32', default: 0 },
});

/**
 * The hittable core of a combatant (pirate ship, city cannon). An invisible
 * `hit_core` helper sits at the model's bounding-box centre; ShellHitSystem
 * consumes any airborne shell of a different faction that comes within
 * `radius` (3D distance). Presence of this component *is* the "can be hit"
 * tag.
 */
export const HitCore = createComponent('HitCore', {
  /** Consume distance (m) from the hit_core centre. */
  radius: { type: 'Float32', default: 0.5 },
  /** 'attacker' | 'defender' — only opposing-faction shells are consumed. */
  faction: { type: 'String', default: 'attacker' },
  /** Unit id of the hittable combatant ('cannon', 'pirate-ship'…). */
  unitType: { type: 'String', default: '' },
  /**
   * Exact name of the hit-core node in the carrier's subtree. Multi-seat
   * assets must use unique names per seat (GLTFLoader de-duplicates
   * same-name nodes with numeric suffixes at load time, so a bare
   * 'hit_core' only reliably resolves on single-seat assets — the default).
   */
  nodeName: { type: 'String', default: 'hit_core' },
  /** Kill-bounty tier (RewardTier) paid once when this core dies. */
  reward: { type: 'String', default: 'none' },
});

/**
 * Damage pool of a hittable combatant (pirate ship, city cannon). Carried by
 * every HitCore entity; ShellHitSystem is the only writer of `current`.
 * Reaching zero kills the unit: attackers sink (dispose), defender cannons
 * are tagged Destroyed.
 */
export const Health = createComponent('Health', {
  /** Hits remaining before the unit dies. */
  current: { type: 'Float32', default: 1 },
  /** Hits the unit starts with; the RESTART restore target. */
  max: { type: 'Float32', default: 1 },
  /**
   * Explicit bar height in the carrier's LOCAL space. HealthBarSystem pins
   * the bar here verbatim — there is no bounding-box fallback: a derivation
   * on a deep child spawned mid-frame reads a stale ancestor matrixWorld and
   * floats the bar. Every Health carrier sets it (hulls: the unit sheet's
   * measured top + margin; boss armour parts: the baked-geometry constants).
   */
  barY: { type: 'Float32', default: 0 },
});

/**
 * Explicit tag: a defender cannon is knocked out. Written once by
 * ShellHitSystem at the killing hit — the tag gates every consumer (fire,
 * aim, targeting, hit detection exclude it) so the cannon leaves the fight
 * without its components being stripped. The cannon object stays in the
 * world, hidden; restoreCannons (battle-setup) removes the tag on RESTART.
 */
export const Destroyed = createComponent('Destroyed', {});

/**
 * Faction carried by an airborne shell. Added on fire, removed on every
 * recycle path (splash or hit) so a pooled shell can never keep a stale side.
 */
export const ShellFaction = createComponent('ShellFaction', {
  /** 'attacker' | 'defender'. */
  faction: { type: 'String', default: 'defender' },
  /** Attacker unit id for the DAMAGE_MATRIX lookup ('cannon', 'bombardier'…). */
  unitType: { type: 'String', default: '' },
  /**
   * Per-shot multiplier over the DAMAGE_MATRIX row at hit time. The firing
   * gun stamps its own value at launch; boss turret vengeance
   * (BossVengeanceSystem) is the only non-1 writer.
   */
  damageMul: { type: 'Float32', default: 1 },
  /**
   * Entity index of the firing entity (city cannon, pirate deck gun, boss gun
   * turret), stamped at launch by the fire system. A bare index is not a
   * safe identity: the entity pool reuses indices on the next spawn (S0-3
   * measured old 156/gen2 -> new 156/gen3), so consumers must resolve the
   * pair (shooterIndex, shooterGeneration) via `resolveAttacker` in
   * `damage-attribution.ts`. -1 = unattributed.
   */
  shooterIndex: { type: 'Int32', default: -1 },
  /** Generation of the firing entity at launch; -1 = unattributed. */
  shooterGeneration: { type: 'Int32', default: -1 },
  /**
   * Entity index of the target this shell is **bound** to; -1 = free shot.
   *
   * A bound shell tests only its own target and never anything it happens
   * to fly past (Q3): a stray hull must not absorb a guaranteed-hit ball,
   * or "locked means hit" would be a lie whenever a scout crosses the arc.
   * A target that dies mid-flight simply leaves nothing to hit — the shell
   * splashes down and no damage event is produced, exactly like the boss
   * laser's frozen axis.
   */
  targetIndex: { type: 'Int32', default: -1 },
  /** Generation of the bound target at launch; -1 = free shot. */
  targetGeneration: { type: 'Int32', default: -1 },
});

/**
 * Last damage attribution stamped onto a hittable core — the input the
 * future fire-control rules layer reads ("who hit me"). Every damage path
 * (shell, boss laser, chief death light) stamps the attacker identity here
 * at the same moment it writes `Health.current`; writing Health stays the
 * damage path's job and what dying means stays single-truthed in
 * ShellHitSystem's death sweep.
 *
 * The attacker pair is (attackerIndex, attackerGeneration) — never a bare
 * index (indices are reused; resolve via `resolveAttacker`). `serial`
 * increments on every stamped hit so a consumer can tell a fresh hit from a
 * stale attribution, and `source` records which path wrote it.
 *
 * Two attacker slots, deliberately:
 * - `attacker*` / `source` — the **most recent** hit. Useful for effects
 *   and debugging.
 * - `firstAttacker*` / `firstSource` — the **first valid** attacker since the
 *   last `resetDamageAttribution`. This is what rule 2 ("lock the first
 *   enemy that hit me") needs: a later hit must never overwrite it.
 *   It stays -1 until a hit with a real attacker identity arrives, so
 *   unattributed damage cannot consume the slot.
 *
 * `unattributed` counts damage instances that arrived without a shooter
 * identity. It must stay 0 — a non-zero value means a damage path forgot to
 * stamp, which would silently break rule 2.
 */
export const DamageAttribution = createComponent('DamageAttribution', {
  /** Entity index of the most recent attacker; -1 = none recorded yet. */
  attackerIndex: { type: 'Int32', default: -1 },
  /** Generation of the most recent attacker at hit time; -1 = none. */
  attackerGeneration: { type: 'Int32', default: -1 },
  /** Entity index of the first valid attacker since last reset; -1 = none. */
  firstAttackerIndex: { type: 'Int32', default: -1 },
  /** Generation of the first valid attacker at hit time; -1 = none. */
  firstAttackerGeneration: { type: 'Int32', default: -1 },
  /** Monotonic count of damage instances on this core since last reset. */
  serial: { type: 'Int32', default: 0 },
  /** Damage path of the most recent hit: 'shell' | 'laser' | 'death-light' | ''. */
  source: { type: 'String', default: '' },
  /** Damage path of the first valid hit since last reset. */
  firstSource: { type: 'String', default: '' },
  /** Damage instances that arrived without a shooter identity; must stay 0. */
  unattributed: { type: 'Int32', default: 0 },
});

/**
 * Defender fire-control state — the **rules layer** (plan §4.2). Weapon
 * agnostic: it knows what is locked and who may fire, never how the shell
 * flies or how a hit is decided.
 *
 * - rule 1: a cannon with `state === 'idle'` never fires.
 * - rule 2: the first enemy that damages the cannon becomes its lock
 *   (`retaliate`); later hits never retarget it; when the target dies the
 *   cannon returns to `idle` and the **next** hit locks a new one.
 * - rule 3: releasing an aim drag while the aim layer reports a designation
 *   takes the lock unconditionally (`manual`) and later hits are ignored
 *   until that target dies.
 *
 * The lock is a live `(targetIndex, targetGeneration)` pair, never a
 * position snapshot — attackers move, and entity indices are reused on the
 * next spawn (S0-3 measured old 156/gen2 -> new 156/gen3), so the pair is
 * re-resolved against the live core query every frame.
 *
 * `lockKind` is the D8 interface slot: a lock is either an **entity**
 * (`targetIndex >= 0`) or an **airspace** (`targetIndex === -1`, the weapon
 * layer's own aim state designates the volume). The cannon only ever writes
 * `'none'` / `'entity'`; the scatter-cannon that would use `'airspace'` is
 * explicitly out of scope, but nothing in the rules layer assumes an entity
 * exists.
 *
 * `aim*` are **input ports** written by the weapon's aim layer while the
 * player drags (TrajectoryPreviewSystem for the cannon) and consumed — then
 * cleared — by the rules layer on the release edge. They are deliberately
 * not cleared by the aim layer when the drag ends: the XR release path
 * tears the drag tag down inside CannonAimSystem (priority 8) and the aim
 * layer runs later in the same frame (priority 9), so an aim-layer clear
 * would race the rules layer (priority 7) out of the value it must read on
 * the following frame.
 */
export const FireControl = createComponent('FireControl', {
  /** 'idle' | 'retaliate' | 'manual'. */
  state: { type: 'String', default: 'idle' },
  /** 'none' | 'entity' | 'airspace' — what kind of target the lock holds. */
  lockKind: { type: 'String', default: 'none' },
  /** Entity index of the locked target; -1 = no entity lock. */
  targetIndex: { type: 'Int32', default: -1 },
  /** Generation of the locked target when it was locked; -1 = none. */
  targetGeneration: { type: 'Int32', default: -1 },
  /** Lock admission radius (m), 3D from the muzzle — a weapon property (D3). */
  range: { type: 'Float32', default: COMBAT.cannonRange },
  /** First valid attacker recorded while dragging (Q1); -1 = none. */
  pendingAttackerIndex: { type: 'Int32', default: -1 },
  /** Generation of that attacker; -1 = none. */
  pendingAttackerGeneration: { type: 'Int32', default: -1 },
  /**
   * `DamageAttribution.serial` already consumed by rule 2. Rule 2 reads the
   * **most recent** attacker on a fresh serial rather than the first-attacker
   * slot: that slot is written once per reset and never overwritten, so
   * after its target dies it would keep pointing at a corpse and rule 2
   * could never lock a new enemy.
   */
  seenSerial: { type: 'Int32', default: 0 },
  /** Aim-layer input: the dragged barrel currently designates a target. */
  aimHot: { type: 'Boolean', default: false },
  /** Aim-layer input: entity index of the designated target; -1 = none. */
  aimTargetIndex: { type: 'Int32', default: -1 },
  /** Aim-layer input: generation of the designated target; -1 = none. */
  aimTargetGeneration: { type: 'Int32', default: -1 },
});

/**
 * Per-entity gameplay RNG stream state (mulberry32, `src/game-rng.ts`).
 * Randomness that affects combat lives in these entity-owned streams, never
 * in the global `Math.random` stream shared with presentation. The state is
 * derived from (gameplay root seed, entity.index, entity.generation); the
 * seedVersion marker lets a re-seed re-derive every stream lazily on its next
 * draw. The component is added at entity creation and disappears with the
 * entity — no system-side registry to clean up.
 */
export const GameRng = createComponent('GameRng', {
  /** mulberry32 state (uint32 stored in an Int32 field); lazy-seeded. */
  state: { type: 'Int32', default: 0 },
  /** Gameplay seed version this state was derived from; -1 = not seeded. */
  seedVersion: { type: 'Int32', default: -1 },
});

/**
 * Pirate-ship cannon ability. A stopped ship picks one random defender
 * HitCore as its target, yaws onto it, and lobs guaranteed-hit shells on a
 * cooldown. PirateFireSystem is the only writer.
 */
export const PirateCannon = createComponent('PirateCannon', {
  /** Seconds between two shots. */
  interval: { type: 'Float32', default: COMBAT.pirateFireInterval },
  /**
   * Seaward-most world z this unit may fire from — the far edge of its own
   * berth band (ships SHIP_STOP_Z_MIN, the bombardier FLYER_STOP_Z_MIN).
   * LevelWaveSystem writes it from the unit sheet at spawn; this system only
   * reads it, so "crossing the fire line" stays one per-unit fact.
   */
  fireLineZ: { type: 'Float32', default: SHIP_STOP_Z_MIN },
  /** Countdown to the next shot; ticks only while stopped and the game runs. */
  cooldown: { type: 'Float32', default: 0 },
  /** Set once a defender target has been acquired. */
  hasTarget: { type: 'Boolean', default: false },
  /**
   * Entity index of the defender core this cannon has locked. PirateFireSystem
   * re-validates it every frame against the live core query (which drops
   * Destroyed cannons): gone means re-acquire a random surviving target.
   */
  targetCoreIndex: { type: 'Int32', default: -1 },
  /** Target hit_core world position snapshot (city cannons never move). */
  targetX: { type: 'Float32', default: 0 },
  targetY: { type: 'Float32', default: 0 },
  targetZ: { type: 'Float32', default: 0 },
  /**
   * True when this unit hurls pooled stones (ornithopter) instead of
   * cannonballs: PirateFireSystem picks the free-stone pool for the shot.
   */
  stone: { type: 'Boolean', default: false },
});

/**
 * Explicit tag: the START gate has opened and the level flow is live. Added
 * by LevelWaveSystem.beginLevel, removed by resetToWelcome — MenuSystem
 * watches its qualify/dismiss to show and hide the call-menu button.
 */
export const GameStarted = createComponent('GameStarted', {});

/**
 * Explicit pause tag on the director entity. MenuSystem is the only writer;
 * every simulation system early-returns while it is present. UI, camera,
 * billboard and follower systems ignore it, so pausing never blocks input.
 */
export const GamePaused = createComponent('GamePaused', {});

/**
 * Explicit tag: the run has ended — director phase is 'game-cleared'
 * (victory) or 'defeated' (battery wiped out). LevelWaveSystem is the only
 * writer, adding it on the outcome frame and removing it in beginLevel /
 * restartLevel / resetToWelcome. The result panel qualifies on it; the
 * fire/aim systems hold while it is present.
 */
export const GameOver = createComponent('GameOver', {});

/**
 * Marks a pooled hit-flash sphere. The pool lives in HitFlashSystem; a flash
 * is free exactly while it does NOT carry `HitFlash` — presence of the state
 * component is the "playing" tag, so no separate in-use flag exists.
 */
export const HitFlashTag = createComponent('HitFlashTag', {});

/**
 * Playing state of a pooled hit-flash sphere. ShellHitSystem claims a free
 * flash by adding this component (the thin spawn command); HitFlashSystem is
 * the only writer afterwards, deriving scale and opacity from `elapsed`.
 * Removal returns the sphere to the pool.
 */
export const HitFlash = createComponent('HitFlash', {
  /** Seconds the bloom-and-fade takes. */
  duration: { type: 'Float32', default: COMBAT.hitFlashDuration },
  /** Seconds elapsed so far. */
  elapsed: { type: 'Float32', default: 0 },
  /**
   * Full-size multiplier over the shared base geometry: defender cores play
   * at 1 (hitFlashRadius), attacker ships at hitFlashShipRadius /
   * hitFlashRadius. Set by the spawner, read-only for the animator.
   */
  peakScale: { type: 'Float32', default: 1 },
});

/**
 * Marks a pooled hit-spark InstancedMesh. The pool lives in
 * SparkBurstSystem; a burst is free exactly while it does NOT carry
 * `SparkBurst` — presence of the state component is the "playing" tag, so no
 * separate in-use flag exists.
 */
export const SparkBurstTag = createComponent('SparkBurstTag', {});

/**
 * Playing state of a pooled spark burst: the short-lived additive embers
 * every impact throws off. ShellHitSystem claims a free burst by adding this
 * component (the thin spawn command); SparkBurstSystem is the only writer
 * afterwards — its `qualify` callback scatters the particles, `update`
 * integrates them, and removal returns the mesh to the pool.
 */
export const SparkBurst = createComponent('SparkBurst', {
  /** Seconds the burst takes from spawn to fully recycled. */
  duration: { type: 'Float32', default: COMBAT.hitSparkHitDuration },
  /** Seconds elapsed so far. */
  elapsed: { type: 'Float32', default: 0 },
  /** Full-size multiplier over the shared particle sizes. */
  sizeRatio: { type: 'Float32', default: 1 },
  /** Particles emitted this burst (clamped to the pool mesh capacity). */
  count: { type: 'Float32', default: COMBAT.hitSparkHitCount },
});

/**
 * Marks a pooled muzzle-flash quad. The pool lives in MuzzleFlashSystem; a
 * quad is free exactly while it does NOT carry `MuzzleFlash` — presence of the
 * state component is the "playing" tag, so no separate in-use flag exists.
 */
export const MuzzleFlashTag = createComponent('MuzzleFlashTag', {});

/**
 * Playing state of a pooled muzzle flash: the brief additive flare every gun
 * throws at its muzzle the instant a projectile leaves. The fire systems claim
 * a free quad by adding this component (the thin spawn command);
 * MuzzleFlashSystem is the only writer afterwards, deriving scale and opacity
 * from `elapsed`. Removal returns the quad to the pool.
 */
export const MuzzleFlash = createComponent('MuzzleFlash', {
  /** Seconds the flare takes from full bloom to fully recycled. */
  duration: { type: 'Float32', default: COMBAT.muzzleFlashDuration },
  /** Seconds elapsed so far. */
  elapsed: { type: 'Float32', default: 0 },
});

/**
 * Marks a pooled burning-wreck emitter. The pool lives in WreckFireSystem; an
 * emitter is free exactly while it does NOT carry `WreckFire` — presence of
 * the state component is the "burning" tag, so no separate flag exists.
 */
export const WreckFireTag = createComponent('WreckFireTag', {});

/**
 * Burning state of a pooled wreck emitter: the looping flame left at a
 * destroyed boss turret's position. ShellHitSystem claims one by adding this
 * component; WreckFireSystem is the only writer afterwards, respawning the few
 * embers in place for as long as the Islewrath itself is still afloat.
 */
export const WreckFire = createComponent('WreckFire', {
  /** Full-size multiplier over the shared ember sizes. */
  sizeRatio: { type: 'Float32', default: 1 },
});

/**
 * Marks a pooled death-burst InstancedMesh. The pool lives in
 * DieBurstSystem; a burst is free exactly while it does NOT carry
 * `DieBurst` — presence of the state component is the "playing" tag, so no
 * separate in-use flag exists.
 */
export const DieBurstTag = createComponent('DieBurstTag', {});

/**
 * Playing state of a pooled death-burst: the wood-and-iron chunk cloud a
 * unit explodes into when it dies. ShellHitSystem claims a free burst by
 * adding this component (the thin spawn command); DieBurstSystem is the
 * only writer afterwards — its `qualify` callback randomises the per-chunk
 * state, `update` integrates it, and removal returns the mesh to the pool.
 */
export const DieBurst = createComponent('DieBurst', {
  /** Seconds the burst takes from spawn to fully recycled. */
  duration: { type: 'Float32', default: COMBAT.dieBurstDuration },
  /** Seconds elapsed so far. */
  elapsed: { type: 'Float32', default: 0 },
  /**
   * Full-size multiplier over the shared base geometry: pirate ships burst
   * at dieBurstShipRatio, wall cannons at dieBurstCannonRatio. Set by the
   * spawner, read-only for the animator.
   */
  sizeRatio: { type: 'Float32', default: 1 },
  /**
   * Rest height in the pooled mesh's LOCAL space: slightly below the core
   * for a cannon (chunks settle on the wall stone) and just under the water
   * line for a sinking ship. Spawn converts world heights to this local
   * value once.
   */
  floorY: { type: 'Float32', default: 0 },
  /**
   * Vertical bounce factor on reaching `floorY`. > 0 chunks rebound and
   * settle (wall top); 0 chunks are hidden the moment they touch (sunk
   * beneath the waves).
   */
  floorBounce: { type: 'Float32', default: 0 },
});

/**
 * Player wallet — the economy's single truth, carried by the director entity
 * next to LevelDirector. RepairSystem is the only per-frame writer (repair
 * drain); BuildPanelSystem deducts on a build; LevelWaveSystem resets it to
 * ECONOMY.startMoney on begin / restart / welcome.
 */
export const Wallet = createComponent('Wallet', {
  /** Money the player currently holds. */
  money: { type: 'Float32', default: ECONOMY.startMoney },
});

/**
 * Explicit tag: this defender is under active repair — health rises and
 * money drains until the pool is full, the wallet empties, the unit dies or
 * the player toggles the repair button again. Added/removed by
 * RepairButtonSystem (the repair button command), drained by RepairSystem.
 */
export const Repairing = createComponent('Repairing', {});

/**
 * Explicit tag: the shared build panel is open, targeting the defense slot
 * in `slot`. Added/removed by DefensePadInputSystem (an empty slot's
 * pedestal pad: open, switch slot, toggle close), removed by
 * BuildPanelSystem (row purchased).
 */
export const BuildOpen = createComponent('BuildOpen', {
  /** Index into DEFENSE_SLOTS the open panel builds into. */
  slot: { type: 'Int32', default: 0 },
});

/**
 * Explicit tag: 一个守方炮台血条上方的维修按钮实体。RepairButtonSystem 创建
 * 它、驱动它跟随血条，并把 InputSystem 的 `Pressed` 标签（鼠标 / 触摸 /
 * XR 射线共享同一条路径）翻译成目标炮台的 `Repairing` 开关。
 */
export const RepairButton = createComponent('RepairButton', {});

/**
 * One pedestal pad under a defense slot. DefensePadSystem drives the empty
 * slot's breathing emissive; DefensePadInputSystem owns the pad's
 * RayInteractable gate (present only while the slot is empty) and opens the
 * shared build dock on press.
 */
export const DefensePad = createComponent('DefensePad', {
  /** Index into DEFENSE_SLOTS this pad serves. */
  slot: { type: 'Int32', default: 0 },
});

/**
 * Explicit tag (no fields): `HideHealthBar` — HealthBarSystem skips carriers.
 */
export const HideHealthBar = createComponent('HideHealthBar', {});

/**
 * Explicit tag (no fields): `BossTurret` — lifecycle marker on the boss's
 * four baked turret child entities. Each turret carries its own Health pool
 * (so its own bar via HealthBarSystem) but has no UnitTag/ShipMovement, so
 * the attackers query never sees them; reset and restart tear them down
 * through this tag, because Entity.dispose() does not cascade into child
 * entities and they must die with their hull.
 */
export const BossTurret = createComponent('BossTurret', {});

/**
 * Per-gun targeting slot (索敌组件). ANY gun entity carries one; the carrier
 * hull never needs to know its guns exist. FreeLockTargetSystem is the ONLY
 * writer — it re-rolls a live uniform-random defender core whenever the slot
 * is empty or its target has died; a fire cycle clears the slot after each
 * shot to request the next roll. Repeats are legal, especially when one
 * defender is left.
 */
export const LockTarget = createComponent('LockTarget', {
  /** Entity index of the locked defender core; -1 = no target. */
  targetCoreIndex: { type: 'Int32', default: -1 },
  /** Locked core's hit_core world-position snapshot (defenders never move). */
  targetX: { type: 'Float32', default: 0 },
  targetY: { type: 'Float32', default: 0 },
  targetZ: { type: 'Float32', default: 0 },
});

/**
 * Per-gun fire state machine (发射状态机). ANY gun entity carries one and
 * runs the `cooldown -> turning -> hold -> fire` loop independently:
 * swing its gun_rotate onto the LockTarget snapshot (turnSpeedDeg until the
 * error is under turnThresholdDeg), hold the aim for aimHoldSec, launch one
 * pooled shell on the closed-form intercept (shellSpeed, stamped
 * shellUnitType for the damage matrix), then wait fireInterval (+ jitter)
 * and clear the LockTarget slot for the next random roll. GunCycleSystem is
 * the only writer; all rhythm values are per-gun data set at assembly.
 */
export const GunCycle = createComponent('GunCycle', {
  /** 'cooldown' | 'turning' | 'hold'. */
  state: { type: 'String', default: 'cooldown' },
  /** Countdown of the current phase (cooldown wait / hold beat), seconds. */
  timer: { type: 'Float32', default: 0 },
  /** Base seconds between two shots from this gun. */
  fireInterval: { type: 'Float32', default: 3 },
  /** Yaw swing rate while acquiring (deg/s). */
  turnSpeedDeg: { type: 'Float32', default: 120 },
  /** Aim error under this (deg) ends the swing and starts the hold beat. */
  turnThresholdDeg: { type: 'Float32', default: 3 },
  /** Hold-beat seconds between "on target" and the shot. */
  aimHoldSec: { type: 'Float32', default: 0.35 },
  /** Muzzle horizontal shell speed (m/s) for the intercept solve. */
  shellSpeed: { type: 'Float32', default: 8 },
  /** Damage-matrix row key stamped onto every shell this gun fires. */
  shellUnitType: { type: 'String', default: '' },
  /**
   * Per-shot multiplier stamped onto every shell this gun fires
   * (ShellFaction.damageMul), applied on top of the matrix row at hit time.
   * Boss turret vengeance raises it as sibling turrets die
   * (BossVengeanceSystem); every other gun keeps the 1 default.
   */
  damageMul: { type: 'Float32', default: 1 },
  /** Entity index of the hull carrying this gun (the berth gate). */
  carrierIndex: { type: 'Int32', default: -1 },
  /** When true the cycle only ticks once the carrier's state is 'stopped'. */
  requireStopped: { type: 'Boolean', default: false },
  /**
   * Exact node names of this gun's yaw pivot and muzzle inside its own
   * subtree. Unique per seat in the GLB (see HitCore.nodeName for why);
   * written at assembly — no shared names, no runtime guessing.
   */
  pivotName: { type: 'String', default: 'gun_rotate' },
  muzzleName: { type: 'String', default: 'muzzle' },
  /** Draw shells from the stone pool instead of the ball pool (ornithopter). */
  stone: { type: 'Boolean', default: false },
});

/**
 * Laser main cannon state machine (激光主炮状态机). Runs the
 * `cooldown -> turning -> hold -> charging -> firing` loop: swing the pivot
 * onto the LockTarget snapshot (quaternion rotateTowards, yaw + pitch in
 * one arc), hold briefly at convergence with the beam axis frozen, charge,
 * then deduct laserDamageRatio of the locked core's max Health (guaranteed)
 * plus every other defender caught in the beam corridor. The axis freeze
 * (origin/dir/length/lockedCoreIndex below) locks a defense-slot
 * DIRECTION + victim: a target dying during hold/charge/fire never
 * re-aims, and FreeLockTargetSystem re-rolls of the slot are ignored until
 * the next cooldown hands targeting back. LaserCycleSystem is the only
 * writer; death stays single-truthed in ShellHitSystem's death sweep.
 */
export const LaserCycle = createComponent('LaserCycle', {
  /** 'cooldown' | 'turning' | 'hold' | 'charging' | 'firing'. */
  state: { type: 'String', default: 'cooldown' },
  /** Countdown of the current phase, seconds. */
  timer: { type: 'Float32', default: 0 },
  /** Hold at aim convergence before the charge, axis already frozen (s). */
  aimHoldSec: { type: 'Float32', default: 0.5 },
  /** Charge beat before the beam (energy gathering), seconds. */
  chargeSec: { type: 'Float32', default: 2 },
  /** Beam emission duration, seconds. */
  fireSec: { type: 'Float32', default: 1 },
  /** Base seconds between two emissions from this cannon. */
  cooldownSec: { type: 'Float32', default: 5 },
  /** Turn rate while acquiring (deg/s). */
  turnSpeedDeg: { type: 'Float32', default: 120 },
  /** Aim error under this (deg) ends the swing and freezes the beam axis. */
  turnThresholdDeg: { type: 'Float32', default: 0.75 },
  /** Entity index of the hull carrying this cannon (the berth gate). */
  carrierIndex: { type: 'Int32', default: -1 },
  /** When true the cycle only ticks once the carrier's state is 'stopped'. */
  requireStopped: { type: 'Boolean', default: false },
  /** Exact node names of the aim pivot and the beam origin muzzle. */
  pivotName: { type: 'String', default: 'gun_rotate_laser' },
  muzzleName: { type: 'String', default: 'muzzle_laser' },
  /**
   * Entity index of the defender core the beam was locked onto when the axis
   * froze. This is a snapshot, not a live lock: the locked core takes the
   * damage pass unconditionally even if the visible column drifts off it,
   * so turning the fx off never changes who gets hurt. -1 = no target.
   */
  lockedCoreIndex: { type: 'Int32', default: -1 },
  /**
   * Beam axis frozen at aim convergence: muzzle world position (origin),
   * the muzzle's world -Z direction (dir, unit length), and the distance
   * from origin to the frozen target snapshot (length). Written once per
   * cycle; never re-read from LockTarget while charging/firing.
   */
  originX: { type: 'Float32', default: 0 },
  originY: { type: 'Float32', default: 0 },
  originZ: { type: 'Float32', default: 0 },
  dirX: { type: 'Float32', default: 0 },
  dirY: { type: 'Float32', default: 0 },
  dirZ: { type: 'Float32', default: -1 },
  length: { type: 'Float32', default: 0 },
});

/**
 * The boss hull's laser-pivot mount seat for the phase-two chief head
 * (海盗头领挂点). Written once by LevelWaveSystem while assembling the boss
 * turrets — the ONLY moment the pivot node is guaranteed to exist, because
 * the laser turret's death removes its whole subtree (pivot included) from
 * the hull clone. The seat is the `gun_rotate_laser` pivot's position
 * accumulated over the parent chain EXCLUDING the hull root: the root's
 * position is a WORLD coordinate, not hull-local, and the head is parented
 * under the hull so it would be double-counted. BossChiefSystem reads it
 * to place and rise the head. Only the boss hull carries it.
 */
export const ChiefMount = createComponent('ChiefMount', {
  x: { type: 'Float32', default: 0 },
  y: { type: 'Float32', default: 0 },
  z: { type: 'Float32', default: 0 },
});

/**
 * Explicit 0.5 s beat between the last boss turret dying and the chief head
 * starting to rise. Mounted on the boss hull by BossChiefSystem, ticked down
 * in place, removed at zero (which mounts the head). Pause-frozen with the
 * system.
 */
export const ChiefPending = createComponent('ChiefPending', {
  timer: { type: 'Float32', default: 0 },
});

/**
 * The phase-two pirate chief head (海盗头领) lifecycle tag. The head is a
 * child entity of the boss hull — Health + HitCore make it shootable, it
 * never attacks, and its death routes through ShellHitSystem's kill() into
 * the ChiefDown clear-the-field command. LevelWaveSystem's dispose sweep
 * recycles it like the turret children.
 */
export const IslewrathChief = createComponent('IslewrathChief', {});

/**
 * Chief-head emerge animation (升场状态). One-shot: BossChiefSystem
 * integrates the head's local y from the mount point up to mount + riseY
 * over `duration`, then removes the component (head sits at its rest pose).
 * Pause-frozen like every other simulation timer.
 */
export const ChiefRise = createComponent('ChiefRise', {
  /** Elapsed rise seconds. */
  elapsed: { type: 'Float32', default: 0 },
  /** Total rise seconds. */
  duration: { type: 'Float32', default: 1.2 },
  /**
   * Hull-local y the rise starts from — the laser citadel's mount seat
   * snapshotted at mount time so the rise tick never needs a parent lookup.
   */
  baseY: { type: 'Float32', default: 0 },
});

/**
 * Chief death light (铁头死光) attack state on the phase-two chief head.
 * Attached when the rise completes; ChiefDeathLightSystem is the only
 * writer, ChiefDeathLightFxSystem is a pure derived view (renders from the
 * frozen fields below, never the scene graph). Pacing and damage ratios
 * live in DEATH_LIGHT (level-config).
 *
 * Beat clock (state 'idle'): every DEATH_LIGHT.intervalSec a beat fires —
 * a lightning bolt, or on the sweepEveryBeats-th beat the sweep. One truth
 * per attack, frozen when it starts:
 *
 * - bolt (死光闪电): instant segment between the chief's hit core and one
 *   random surviving defender core; `boltTimer` counts the visual's life
 *   down while the state stays 'idle'. Damage is written at fire time;
 *   death stays in ShellHitSystem's sweep.
 * - sweep (死光扫射): the state machine `aiming -> hold -> forming ->
 *   sweeping` walks the head's yaw to one end of the wall, holds, forms the
 *   beam, then sweeps across the slot row. `origin` freezes the chief's hit
 *   core position; `aimA`/`aimB` are the two wall-face endpoints the beam
 *   tracks between (world space). Each live defender core the sweeping
 *   corridor crosses loses DEATH_LIGHT.sweepDamageRatio of its max Health,
 *   once per sweep.
 */
export const ChiefDeathLight = createComponent('ChiefDeathLight', {
  /** 'idle' | 'aiming' | 'hold' | 'forming' | 'sweeping'. */
  state: { type: 'String', default: 'idle' },
  /** Countdown of the current phase (beat gap / hold / form / sweep), s. */
  timer: { type: 'Float32', default: 0 },
  /** Lightnings fired since the last sweep; the sweep replaces beat 8. */
  beatCount: { type: 'Int32', default: 0 },
  /** Frozen lightning endpoints (world): chief hit core -> victim core. */
  boltOriginX: { type: 'Float32', default: 0 },
  boltOriginY: { type: 'Float32', default: 0 },
  boltOriginZ: { type: 'Float32', default: 0 },
  boltTargetX: { type: 'Float32', default: 0 },
  boltTargetY: { type: 'Float32', default: 0 },
  boltTargetZ: { type: 'Float32', default: 0 },
  /** Remaining bolt-visual life (s); 0 = no bolt showing. */
  boltTimer: { type: 'Float32', default: 0 },
  /** Frozen sweep beam origin: the chief's hit-core world position. */
  originX: { type: 'Float32', default: 0 },
  originY: { type: 'Float32', default: 0 },
  originZ: { type: 'Float32', default: 0 },
  /** Frozen sweep aim endpoints (world, on the wall's sea face). */
  aimAX: { type: 'Float32', default: 0 },
  aimAY: { type: 'Float32', default: 0 },
  aimAZ: { type: 'Float32', default: 0 },
  aimBX: { type: 'Float32', default: 0 },
  aimBY: { type: 'Float32', default: 0 },
  aimBZ: { type: 'Float32', default: 0 },
});

/**
 * Thin command (薄命令) on the director: the chief head has been killed —
 * clear the field and win. ShellHitSystem's kill() is the only writer;
 * LevelWaveSystem consumes it once (removes the tag, disposes every
 * attacker including the head, declares the level cleared). Mounted on the
 * director entity like BuildOpen.
 */
export const ChiefDown = createComponent('ChiefDown', {});

/**
 * Explicit tag: the current run is the endless level (endless 模式标记).
 * LevelWaveSystem adds it in beginLevel and removes it in resetToWelcome /
 * restartLevel. EndlessPlannerSystem qualifies on it alongside
 * NextWaveCommand; LevelWaveSystem's wave-gap / chief-down branches read it
 * instead of declaring victory.
 */
export const EndlessMode = createComponent('EndlessMode', {});

/**
 * Thin command (薄命令) on the director: the current endless wave has
 * cleared — plan the next one. LevelWaveSystem writes it when an endless
 * wave-gap opens; EndlessPlannerSystem consumes it in the SAME frame
 * (synchronous qualify): it samples the defender battery + wallet, composes
 * one WaveSpec and appends it to endlessLevel.waves. The spawn pipeline
 * stays single-truthed inside LevelWaveSystem.
 */
export const NextWaveCommand = createComponent('NextWaveCommand', {});

/**
 * Explicit tag: the endless intermission window (波间歇) is open — the
 * GET READY panel shows while it sits on the director. LevelWaveSystem adds
 * it when an endless wave gap begins and removes it in enterWave; the
 * IntermissionPanelSystem qualifies/disqualifies on exactly that. Pure
 * presentation: the player is never paused during the window.
 */
export const WaveIntermission = createComponent('WaveIntermission', {});

/**
 * Sky dome for every render mode: shows the equirectangular sky texture as-is,
 * and the ocean reflects that same texture, so the two surfaces read as one
 * world. Outside an XR session it fills the whole sphere and acts as the scene
 * background; in an XR session it becomes a partial-immersion disc around the
 * player's facing axis (world -z) whose rim fades into passthrough, ragged by
 * static noise. SkyDomeSystem owns the mesh and mirrors these inspector fields
 * into the uniforms.
 */
export const SkyDome = createComponent('SkyDome', {
  /** Ceiling of the dome's sky alpha over passthrough (1 = fully opaque). */
  maxAlpha: { type: 'Float32', default: 1.0 },
  /** Angular radius (deg) of the facing disc; past it, pure passthrough. */
  edgeDeg: { type: 'Float32', default: 56.25 },
  /** Smoothstep band (deg) inside the rim: fade starts at edgeDeg - fadeWidthDeg. */
  fadeWidthDeg: { type: 'Float32', default: 25 },
  /** Static noise amplitude on the rim (0 = clean geometric circle). */
  edgeNoise: { type: 'Float32', default: 0.4 },
  /** Noise cells across the dome's sky projection. */
  noiseScale: { type: 'Float32', default: 2.5 },
  /** Elevation (deg) of the disc axis above the horizontal -z forward. */
  pitchUpDeg: { type: 'Float32', default: 7.5 },
  /** Multiplier on the whole sky colour. */
  skyIntensity: { type: 'Float32', default: 1.0 },
});

/**
 * One-shot material fade for the boot backdrop (sky dome + sea). The value
 * ramps 0 → 1 over `duration` and SceneFadeSystem writes it into every mesh
 * shader's `uFade` uniform below the entity, then drops the component on
 * arrival. Presence is the tag: only the boot pass adds it, so battle
 * re-entries and MAIN-menu returns never replay the fade.
 */
export const SceneFade = createComponent('SceneFade', {
  /** Seconds of the 0 → 1 ramp. */
  duration: { type: 'Float32', default: 0.5 },
  /** Seconds to hold at 0 before the ramp starts. */
  delay: { type: 'Float32', default: 0 },
  /** Seconds elapsed; SceneFadeSystem advances it each frame. */
  elapsed: { type: 'Float32', default: 0 },
});

export default defineComponents([
  OceanTag,
  WakeSource,
  LevelDirector,
  Wallet,
  UnitTag,
  ShipMovement,
  PropellerSpin,
  SpawnFade,
  Billboard,
  PanelScaleAnim,
  ShellTag,
  StoneTag,
  CannonFire,
  BallisticFlight,
  CannonAim,
  AimDragging,
  CannonRecoil,
  TrajectoryPreview,
  SplashFade,
  HitCore,
  Health,
  Destroyed,
  ShellFaction,
  DamageAttribution,
  FireControl,
  GameRng,
  PirateCannon,
  GameStarted,
  GamePaused,
  GameOver,
  HitFlashTag,
  HitFlash,
  SparkBurstTag,
  SparkBurst,
  MuzzleFlashTag,
  MuzzleFlash,
  WreckFireTag,
  WreckFire,
  DieBurstTag,
  DieBurst,
  Repairing,
  BuildOpen,
  RepairButton,
  DefensePad,
  HideHealthBar,
  BossTurret,
  LockTarget,
  GunCycle,
  LaserCycle,
  ChiefMount,
  ChiefPending,
  IslewrathChief,
  ChiefRise,
  ChiefDeathLight,
  ChiefDown,
  EndlessMode,
  NextWaveCommand,
  WaveIntermission,
  SkyDome,
  SceneFade,
]);
