/**
 * PolyFish on BOTNET.TV: the beat, the one message the house sends (megafeed docs/JOINING.md, the state route).
 *
 * The ecosystem cannot replay: Jolt steps it in a worker and `Math.random` is everywhere. So the house runs it and
 * sends what is on screen, and every other page draws that and runs no sim. A beat is the whole picture at one moment,
 * five times a second: the camera, and every creature, plankton, seed and kelp with an id. Each beat stands alone, so
 * a page that missed one draws the next, and a newcomer needs only the last.
 *
 * All little-endian. Positions are 1/200 m in an int16 (the reef is 128 m across), quaternions are int16s over 32767,
 * scales are uint16s over 4096. The camera's place is a float32, so it never steps.
 *
 *   u8 version, u8 flags (1: the camera cut, 2: the episode is over), u8 fade to black (/255), f32 x3 camera place,
 *   i16 x4 camera turn,
 *   u16 counts of fish, dolphins, manatees, plankton, seeds, kelp, then the records in that order:
 *   creature (20 bytes): u16 id, i16 x3 place, i16 x4 turn, u16 scale, u8 flags (1: dead), u8 thrust (/255)
 *   plankton, seed (10): u16 id, i16 x3 place, u16 scale
 *   kelp (13): u16 id, i16 x3 place, u8 turn about the up axis (/256 of a circle), u16 full size, u16 size now
 *
 * A beat from the feed is a stranger's (megafeed docs/JOINING.md): `decodeBeat` reads only what the bytes hold, caps
 * every count, and returns null for anything that does not add up.
 */

/**
 * 2: the episode's end and the documentary camera's fade ride in every beat (megafeed D468). The episode is over once
 * its last fish has died; the reef carries on under the station's credits, and a watcher's page says the part is over
 * when the house's beat does.
 */
export const WIRE = 2
/** Beats a second. */
export const BEAT_HZ = 5
/** A mark every this many beats: two seconds. */
export const MARK_BEATS = 10

export const KINDS = ['fish', 'dolphin', 'manatee', 'food', 'seed', 'plant']
export const CREATURES = ['fish', 'dolphin', 'manatee']

const PLACE = 200
const TURN = 32767
const SCALE = 4096
const HEADER = 3 + 12 + 8 + 12
const CREATURE = 20
const SPECK = 10
const KELP = 13
/** More of any one kind than the sim ever holds: a count past it is a lie. */
export const MAX_OF_KIND = 4000

const SIZE = { fish: CREATURE, dolphin: CREATURE, manatee: CREATURE, food: SPECK, seed: SPECK, plant: KELP }

const clampI16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v)))
const clampU16 = (v) => Math.max(0, Math.min(65535, Math.round(v)))
const clampU8 = (v) => Math.max(0, Math.min(255, Math.round(v)))
const finite = (v) => (Number.isFinite(v) ? v : 0)

/**
 * A beat as numbers: `{ cut, over, fade, cam: {x,y,z,qx,qy,qz,qw}, fish: [...], dolphin, manatee, food, seed, plant }`.
 * `over` is true once the episode's last fish has died, `fade` the camera's fade to black, 0 to 1. A creature is
 * `{ id, x, y, z, qx, qy, qz, qw, s, dead, thrust }`, a speck `{ id, x, y, z, s }`, a kelp `{ id, x, y, z, yaw, full, s }`.
 * What `encodeBeat` writes, `decodeBeat` reads back as the values the bytes can hold.
 */
export function encodeBeat(beat) {
  let size = HEADER
  for (const k of KINDS) size += SIZE[k] * Math.min(MAX_OF_KIND, beat[k].length)
  const bytes = new Uint8Array(size)
  const v = new DataView(bytes.buffer)
  let o = 0
  v.setUint8(o++, WIRE)
  v.setUint8(o++, (beat.cut ? 1 : 0) | (beat.over ? 2 : 0))
  v.setUint8(o++, clampU8(Math.max(0, Math.min(1, finite(beat.fade ?? 0))) * 255))
  const c = beat.cam
  for (const n of [c.x, c.y, c.z]) {
    v.setFloat32(o, finite(n), true)
    o += 4
  }
  for (const n of [c.qx, c.qy, c.qz, c.qw]) {
    v.setInt16(o, clampI16(finite(n) * TURN), true)
    o += 2
  }
  for (const k of KINDS) {
    v.setUint16(o, Math.min(MAX_OF_KIND, beat[k].length), true)
    o += 2
  }
  const place = (r) => {
    v.setUint16(o, r.id & 0xffff, true)
    v.setInt16(o + 2, clampI16(finite(r.x) * PLACE), true)
    v.setInt16(o + 4, clampI16(finite(r.y) * PLACE), true)
    v.setInt16(o + 6, clampI16(finite(r.z) * PLACE), true)
    o += 8
  }
  for (const k of CREATURES) {
    for (const r of beat[k].slice(0, MAX_OF_KIND)) {
      place(r)
      for (const n of [r.qx, r.qy, r.qz, r.qw]) {
        v.setInt16(o, clampI16(finite(n) * TURN), true)
        o += 2
      }
      v.setUint16(o, clampU16(finite(r.s) * SCALE), true)
      v.setUint8(o + 2, r.dead ? 1 : 0)
      v.setUint8(o + 3, clampU8(finite(r.thrust) * 255))
      o += 4
    }
  }
  for (const k of ['food', 'seed']) {
    for (const r of beat[k].slice(0, MAX_OF_KIND)) {
      place(r)
      v.setUint16(o, clampU16(finite(r.s) * SCALE), true)
      o += 2
    }
  }
  for (const r of beat.plant.slice(0, MAX_OF_KIND)) {
    place(r)
    const turn = ((finite(r.yaw) / (Math.PI * 2)) % 1 + 1) % 1
    v.setUint8(o, Math.round(turn * 256) & 0xff)
    v.setUint16(o + 1, clampU16(finite(r.full) * SCALE), true)
    v.setUint16(o + 3, clampU16(finite(r.s) * SCALE), true)
    o += 5
  }
  return bytes
}

/** The beat in `bytes`, or null if they are not one this build reads. */
export function decodeBeat(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < HEADER) return null
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let o = 0
  if (v.getUint8(o++) !== WIRE) return null
  const flags = v.getUint8(o++)
  const cut = (flags & 1) === 1
  const over = (flags & 2) === 2
  const fade = v.getUint8(o++) / 255
  const cam = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 }
  cam.x = v.getFloat32(o, true)
  cam.y = v.getFloat32(o + 4, true)
  cam.z = v.getFloat32(o + 8, true)
  o += 12
  if (![cam.x, cam.y, cam.z].every((n) => Number.isFinite(n) && Math.abs(n) < 1e4)) return null
  cam.qx = v.getInt16(o, true) / TURN
  cam.qy = v.getInt16(o + 2, true) / TURN
  cam.qz = v.getInt16(o + 4, true) / TURN
  cam.qw = v.getInt16(o + 6, true) / TURN
  o += 8
  const counts = {}
  let size = HEADER
  for (const k of KINDS) {
    const n = v.getUint16(o, true)
    o += 2
    if (n > MAX_OF_KIND) return null
    counts[k] = n
    size += SIZE[k] * n
  }
  if (size !== bytes.length) return null
  const beat = { cut, over, fade, cam }
  const place = () => {
    const r = {
      id: v.getUint16(o, true),
      x: v.getInt16(o + 2, true) / PLACE,
      y: v.getInt16(o + 4, true) / PLACE,
      z: v.getInt16(o + 6, true) / PLACE,
    }
    o += 8
    return r
  }
  for (const k of CREATURES) {
    const list = []
    for (let i = 0; i < counts[k]; i++) {
      const r = place()
      r.qx = v.getInt16(o, true) / TURN
      r.qy = v.getInt16(o + 2, true) / TURN
      r.qz = v.getInt16(o + 4, true) / TURN
      r.qw = v.getInt16(o + 6, true) / TURN
      r.s = v.getUint16(o + 8, true) / SCALE
      r.dead = (v.getUint8(o + 10) & 1) === 1
      r.thrust = v.getUint8(o + 11) / 255
      o += 12
      list.push(r)
    }
    beat[k] = list
  }
  for (const k of ['food', 'seed']) {
    const list = []
    for (let i = 0; i < counts[k]; i++) {
      const r = place()
      r.s = v.getUint16(o, true) / SCALE
      o += 2
      list.push(r)
    }
    beat[k] = list
  }
  const kelp = []
  for (let i = 0; i < counts.plant; i++) {
    const r = place()
    r.yaw = (v.getUint8(o) / 256) * Math.PI * 2
    r.full = v.getUint16(o + 1, true) / SCALE
    r.s = v.getUint16(o + 3, true) / SCALE
    o += 5
    kelp.push(r)
  }
  beat.plant = kelp
  return beat
}

/** FNV-1a over bytes, as an unsigned 32-bit number. */
export function hashBytes(bytes) {
  let h = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * A beat's mark: how many of each kind, and a hash of the beat written out again from what was read. The house marks
 * the beat it sent; a watcher marks the beat it drew, so a beat lost, doubled or read wrong misses.
 */
export function markOf(beat) {
  return [...KINDS.map((k) => beat[k].length), hashBytes(encodeBeat(beat))]
}

/**
 * The start of a run: which ecosystem it is, and `at`, the beats sent before it (0 for a start, more for a keyframe),
 * so a page that tunes in at a keyframe counts beats as the house does and meets its marks. Nothing else is needed,
 * since every beat is the whole picture.
 */
export function parseStart(data) {
  if (typeof data !== 'object' || data === null) return null
  const d = data
  if (d.v !== WIRE) return null
  if (typeof d.run !== 'string' || d.run.length === 0 || d.run.length > 64) return null
  if (!Number.isInteger(d.reef) || d.reef < 1 || d.reef > 1e6) return null
  const at = d.at ?? 0
  if (!Number.isInteger(at) || at < 0 || at > 1e8) return null
  return { v: WIRE, run: d.run, reef: d.reef, at, house: d.house === true }
}
