/**
 * PolyFish on BOTNET.TV: the picture, both ways (megafeed docs/JOINING.md, the state route).
 *
 * - `captureBeat` reads the house's running ecosystem into a beat (`wire.js`): the documentary camera, and every
 *   creature, plankton, seed and kelp the sim has active.
 * - `Replica` draws beats on every other page, which runs no sim. It eases from one beat to the next, so five beats a
 *   second look like the house's sixty frames, and writes straight into the same instanced meshes the sim fills.
 *   Kelp is rebuilt from its place, turn and size, and sways on this page by its own Verlet chain, as on the house:
 *   the sway is not sent and not marked. So is a creature's swim stroke, from its thrust.
 */
import * as THREE from 'three';
import { syncPlantInstances } from '../rendering/InstancedPlants.js';
import { SWIM_CONFIGS } from '../rendering/SwimMaterial.js';
import { CREATURES } from './wire.js';

/** The camera moved further than this in one beat: a cut, so a watcher jumps rather than sweeps. */
const CUT_METRES = 2.5;
const CUT_RADIANS = 0.45;

const _pos = new THREE.Vector3();
const _posB = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _quatB = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _euler = new THREE.Euler();

/** The pools a beat is read from and drawn into, by kind. */
const POOL = {
  fish: 'fishPool',
  dolphin: 'dolphinPool',
  manatee: 'manateePool',
  food: 'foodPool',
  seed: 'seedPool',
  plant: 'plantPool',
};
const INSTANCED = { fish: 'fishInstanced', dolphin: 'dolphinInstanced', manatee: 'manateeInstanced' };

/**
 * The house's picture now. `last` is the camera of the beat before, to tell a cut from a move.
 * @param {object} GS the game's state
 * @param {THREE.Camera} camera
 * @param {{x:number,y:number,z:number,qx:number,qy:number,qz:number,qw:number}|null} last
 */
export function captureBeat(GS, camera, last) {
  const p = camera.position;
  const q = camera.quaternion;
  const cam = { x: p.x, y: p.y, z: p.z, qx: q.x, qy: q.y, qz: q.z, qw: q.w };
  let cut = last === null;
  if (last) {
    const moved = Math.hypot(cam.x - last.x, cam.y - last.y, cam.z - last.z);
    const dot = Math.abs(cam.qx * last.qx + cam.qy * last.qy + cam.qz * last.qz + cam.qw * last.qw);
    cut = moved > CUT_METRES || 2 * Math.acos(Math.min(1, dot)) > CUT_RADIANS;
  }
  const beat = { cut, cam, fish: [], dolphin: [], manatee: [], food: [], seed: [], plant: [] };
  for (const kind of CREATURES) {
    GS[POOL[kind]].forEachActive((c) => {
      if (!c.active) return;
      const m = c.mesh;
      beat[kind].push({
        id: c._netId ?? 0,
        x: m.position.x,
        y: m.position.y,
        z: m.position.z,
        qx: m.quaternion.x,
        qy: m.quaternion.y,
        qz: m.quaternion.z,
        qw: m.quaternion.w,
        s: m.scale.x,
        dead: !!c.dead,
        thrust: c.swimData?._smoothThrust ?? 0,
      });
    });
  }
  for (const kind of ['food', 'seed']) {
    GS[POOL[kind]].forEachActive((f) => {
      // Food held in a hand is drawn apart from the instanced mesh; nobody holds any on air.
      if (!f.active || (f.held && f.mesh.parent)) return;
      const m = f.mesh;
      beat[kind].push({ id: f._netId ?? 0, x: m.position.x, y: m.position.y, z: m.position.z, s: m.scale.x });
    });
  }
  GS.plantPool.forEachActive((k) => {
    if (!k.active) return;
    const m = k.mesh;
    _euler.setFromQuaternion(m.quaternion, 'YXZ');
    beat.plant.push({
      id: k._netId ?? 0,
      x: m.position.x,
      y: m.position.y,
      z: m.position.z,
      yaw: _euler.y,
      full: k.targetScale.x,
      s: m.scale.x,
    });
  });
  return beat;
}

const byId = (list) => {
  const m = new Map();
  for (const r of list) m.set(r.id, r);
  return m;
};

/** Draws beats on a page that runs no sim. */
export class Replica {
  constructor(GS) {
    this.GS = GS;
    /** The beat drawn from, and the one eased towards. */
    this.from = null;
    this.to = null;
    this._fromIds = null;
    /** Kelp on this page by the house's id. */
    this.kelp = new Map();
    /** Each creature's swim stroke, run here from its thrust. */
    this.strokes = new Map();
    this._kelpList = [];
    /** The house camera's fade to black as drawn now, 0 to 1, eased between beats as the camera is. */
    this.fade = 0;
  }

  /** Forget everything drawn: the pools were rebuilt, or another run took the screen. */
  reset() {
    this.from = null;
    this.to = null;
    this._fromIds = null;
    this.kelp.clear();
    this.strokes.clear();
    this.fade = 0;
  }

  /** The next beat to ease towards. */
  push(beat) {
    this.from = this.to ?? beat;
    this.to = beat;
    this._fromIds = {};
    for (const k of [...CREATURES, 'food', 'seed', 'plant']) this._fromIds[k] = byId(this.from[k]);
  }

  /**
   * Draws the picture `t` of the way from one beat to the next (0 to 1).
   * @param {number} t
   * @param {number} dt seconds since the last frame, for the strokes and the sway
   * @param {number} elapsed
   * @param {THREE.Camera} camera
   */
  draw(t, dt, elapsed, camera) {
    const b = this.to;
    if (!b) return;
    const a = this.from;
    const ease = b.cut ? 1 : Math.max(0, Math.min(1, t));
    const ac = a.cam;
    const bc = b.cam;
    camera.position.set(ac.x, ac.y, ac.z).lerp(_posB.set(bc.x, bc.y, bc.z), ease);
    _quat.set(ac.qx, ac.qy, ac.qz, ac.qw).normalize();
    _quatB.set(bc.qx, bc.qy, bc.qz, bc.qw).normalize();
    camera.quaternion.copy(_quat.slerp(_quatB, ease));
    camera.updateMatrixWorld();
    const fa = a.fade ?? 0;
    this.fade = fa + ((b.fade ?? 0) - fa) * ease;

    for (const kind of CREATURES) this._creatures(kind, ease, dt);
    for (const kind of ['food', 'seed']) this._specks(kind, ease, elapsed);
    this._plants(ease, dt, elapsed);
  }

  _creatures(kind, ease, dt) {
    const inst = this.GS[INSTANCED[kind]];
    if (!inst) return;
    const { mesh, phaseAttr, ampAttr, offsetQuat } = inst;
    const swim = SWIM_CONFIGS[kind];
    const from = this._fromIds[kind];
    const cap = phaseAttr.array.length;
    let n = 0;
    for (const r of this.to[kind]) {
      if (n >= cap) break;
      const o = this.to.cut ? undefined : from.get(r.id);
      const s = o ? o.s + (r.s - o.s) * ease : r.s;
      _pos.set(r.x, r.y, r.z);
      _quat.set(r.qx, r.qy, r.qz, r.qw).normalize();
      if (o) {
        _pos.lerpVectors(_posB.set(o.x, o.y, o.z), _pos, ease);
        _quatB.set(o.qx, o.qy, o.qz, o.qw).normalize();
        _quat.copy(_quatB.slerp(_quat, ease));
      }
      _quat.multiply(offsetQuat);
      _scale.set(s, s, s);
      _mat.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(n, _mat);
      const thrust = o ? o.thrust + (r.thrust - o.thrust) * ease : r.thrust;
      const key = `${kind}:${r.id}`;
      const phase = (this.strokes.get(key) ?? 0) + (swim.idleSpeed + thrust * (swim.thrustSpeed - swim.idleSpeed)) * dt;
      this.strokes.set(key, phase);
      phaseAttr.array[n] = phase;
      ampAttr.array[n] = r.dead ? 0 : swim.idleAmplitude + thrust * (swim.thrustAmplitude - swim.idleAmplitude);
      n++;
    }
    mesh.count = n;
    if (n > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      phaseAttr.needsUpdate = true;
      ampAttr.needsUpdate = true;
    }
    if (this.strokes.size > 4 * (this.to.fish.length + this.to.dolphin.length + this.to.manatee.length) + 64) {
      // Strokes of creatures long gone: keep the ones still on screen.
      const keep = new Set();
      for (const k of CREATURES) for (const c of this.to[k]) keep.add(`${k}:${c.id}`);
      for (const k of this.strokes.keys()) if (!keep.has(k)) this.strokes.delete(k);
    }
  }

  _specks(kind, ease, elapsed) {
    const mesh = kind === 'food' ? this.GS.foodInstancedMesh : this.GS.seedInstancedMesh;
    if (!mesh) return;
    const from = this._fromIds[kind];
    const cap = mesh.instanceMatrix.count;
    let n = 0;
    for (const r of this.to[kind]) {
      if (n >= cap) break;
      const o = this.to.cut ? undefined : from.get(r.id);
      _pos.set(r.x, r.y, r.z);
      if (o) _pos.lerpVectors(_posB.set(o.x, o.y, o.z), _pos, ease);
      const s = o ? o.s + (r.s - o.s) * ease : r.s;
      // A speck's tumble is this page's own, from its id: the house's is not sent.
      const spin = (r.id % 97) / 97;
      _euler.set(elapsed * (0.3 + spin), spin * 6.28, elapsed * (0.5 - spin * 0.4));
      _quat.setFromEuler(_euler);
      _scale.set(s, s, s);
      _mat.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(n, _mat);
      n++;
    }
    mesh.count = n;
    if (n > 0) mesh.instanceMatrix.needsUpdate = true;
  }

  _plants(ease, dt, elapsed) {
    const GS = this.GS;
    const seen = new Set();
    const from = this._fromIds.plant;
    for (const r of this.to.plant) {
      seen.add(r.id);
      let k = this.kelp.get(r.id);
      if (!k) {
        k = GS.plantPool.get();
        if (!k) continue;
        k.activateReplica(new THREE.Vector3(r.x, r.y, r.z), r.yaw, r.full);
        this.kelp.set(r.id, k);
      }
      const o = from.get(r.id);
      const s = o ? o.s + (r.s - o.s) * ease : r.s;
      k.mesh.scale.setScalar(Math.max(0.001, s));
      k.updateVisual(dt, elapsed);
    }
    for (const [id, k] of this.kelp) {
      if (seen.has(id)) continue;
      k.deactivate();
      this.kelp.delete(id);
    }
    if (GS.plantInstanced) {
      this._kelpList.length = 0;
      for (const k of this.kelp.values()) this._kelpList.push(k);
      syncPlantInstances(GS.plantInstanced, this._kelpList);
    }
  }
}
