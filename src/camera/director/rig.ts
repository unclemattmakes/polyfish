// Copied from ummgames-dev v0.20.0 runtime/director/rig.ts (sha256 798e7bd8145492a3). Owned here now; `umm-dev drift` compares.
/**
 * The rig: a director and a camera operator on a three.js camera, once a frame. It asks the
 * director whether to change shot, starts the new one (a fade through black, or a hard cut into a
 * scout's moment), asks the framing where to be, and eases the camera there within limits a
 * viewer can watch for hours:
 *
 * - at most 0.5 units a second of travel, and 1 of the look point's;
 * - at most 30 degrees a second of turn;
 * - never within `keepClear` (0.8) of a subject, pushed out softly;
 * - a subject kept inside the title-safe circle, 40% of the shorter side from the middle, by
 *   pulling the look point toward it the further it strays;
 * - never looking within about 12 degrees of straight up or down, where `lookAt` spins.
 *
 * A fade is `fade`, 0 clear to 1 black, for the game to draw however it draws black (a DOM layer,
 * a full-screen quad). Out in 0.3 to 0.5 s with the picture frozen, black for 0.1 to 0.2 s while
 * the camera jumps to the new shot, in over 0.4 to 0.7 s with the shot already moving.
 *
 * A shot that follows a subject and was called without one gets the subject nearest the densest
 * cluster of them, or any.
 */
import { type PerspectiveCamera, Vector3 } from 'three'
import { Director, type Moment, needsSubject, type Shot } from './director'
import { Framing } from './framing'
import { between, type Stage } from './stage'

export interface RigOptions<S> {
  stage: Stage<S>
  random?: () => number
  /** How near the camera may come to a subject. 0 lets it pass through. Default 0.8. */
  keepClear?: number
  /** Top speed of the camera, units a second. Default 0.5. */
  maxSpeed?: number
  /** Top speed of the point it looks at, units a second. Default 1. */
  maxLookSpeed?: number
  /** Top turn, degrees a second. Default 30. */
  maxTurn?: number
}

type Fading = 'NONE' | 'OUT' | 'HOLD' | 'IN'

const _prevPos = new Vector3()
const _prevLook = new Vector3()
const _delta = new Vector3()
const _dir = new Vector3()
const _was = new Vector3()
const _clamped = new Vector3()
const _ndc = new Vector3()

export class DirectedCamera<S> {
  readonly director: Director<S>
  readonly framing: Framing<S>
  /** The shot on screen. */
  shot: Shot<S>
  /** 0 clear to 1 black: draw it over the picture. */
  fade = 0
  /** The camera's speed and turn last frame, units and degrees a second, for an overlay. */
  speed = 0
  turn = 0
  private readonly stage: Stage<S>
  private readonly random: () => number
  private readonly keepClear: number
  private readonly maxSpeed: number
  private readonly maxLookSpeed: number
  private readonly maxTurn: number
  private readonly smoothLook = new Vector3()
  private readonly lastPos = new Vector3()
  private readonly lastDir = new Vector3()
  private fading: Fading = 'NONE'
  private fadeTimer = 0
  private fadeOut = 0.4
  private fadeHold = 0.15
  private fadeIn = 0.5
  private pending: Shot<S> | null = null
  private skipTelemetry = false

  constructor(
    private readonly camera: PerspectiveCamera,
    options: RigOptions<S>,
  ) {
    this.stage = options.stage
    this.random = options.random ?? Math.random
    this.keepClear = options.keepClear ?? 0.8
    this.maxSpeed = options.maxSpeed ?? 0.5
    this.maxLookSpeed = options.maxLookSpeed ?? 1
    this.maxTurn = options.maxTurn ?? 30
    this.director = new Director({ view: this.stage.view, random: this.random })
    this.framing = new Framing(this.stage, this.random)
    this.shot = this.director.shot
    this.reset()
  }

  /**
   * From the top: a wide shot, the camera eased from where it is now. Call it when the rig takes
   * the camera over, and again for a fresh scene.
   */
  reset(): void {
    this.director.reset()
    this.framing.reset()
    this.shot = this.director.shot
    this.fading = 'NONE'
    this.fade = 0
    this.pending = null
    const ahead = _dir.set(0, 0, -1).applyQuaternion(this.camera.quaternion)
    this.smoothLook.copy(this.camera.position).add(ahead)
    this.lastPos.copy(this.camera.position)
    this.lastDir.copy(ahead.normalize())
    this.speed = 0
    this.turn = 0
  }

  /** Once a frame. `moment` is the game's scout's report, or null. */
  update(dt: number, moment: Moment<S> | null = null): void {
    if (this.fading !== 'NONE') {
      this.fadeTimer += dt
      if (this.fading === 'OUT') {
        const t = Math.min(this.fadeTimer / this.fadeOut, 1)
        this.fade = t
        if (t >= 1) {
          this.fading = 'HOLD'
          this.fadeTimer = 0
          if (this.pending) {
            this.shot = this.pending
            this.pending = null
            this.jump()
          }
        }
        return
      }
      if (this.fading === 'HOLD') {
        this.fade = 1
        if (this.fadeTimer >= this.fadeHold) {
          this.fading = 'IN'
          this.fadeTimer = 0
        }
        return
      }
      const t = Math.min(this.fadeTimer / this.fadeIn, 1)
      this.fade = 1 - t
      if (t >= 1) {
        this.fading = 'NONE'
        this.fade = 0
      }
    }

    const next = this.director.update(dt, moment)
    if (next) {
      this.start(next)
      return
    }
    if (moment?.moment) {
      const cut = this.director.alert(moment)
      if (cut) {
        this.start(cut)
        return
      }
    }
    this.follow(dt)
  }

  /** Where the camera eases this frame, within its limits. */
  private follow(dt: number): void {
    const camera = this.camera
    const frame = this.framing.frame(this.shot, dt)
    const subject = this.shot.subject
    if (!frame.nonTracking && subject !== null && this.stage.view.alive(subject)) {
      this.keepInTitleSafe(frame.lookAt, this.stage.view.position(subject))
    }
    const posRate = 1 - Math.exp(-Math.min(frame.smoothing, 1.5) * dt)
    const lookRate = 1 - Math.exp(-Math.min(frame.lookSmoothing, 1.2) * dt)
    _prevPos.copy(camera.position)
    _prevLook.copy(this.smoothLook)
    camera.position.lerp(frame.position, posRate)
    this.smoothLook.lerp(frame.lookAt, lookRate)
    this.pushClear()

    if (dt > 0) {
      _delta.copy(camera.position).sub(_prevPos)
      if (_delta.length() > this.maxSpeed * dt) {
        _delta.setLength(this.maxSpeed * dt)
        camera.position.copy(_prevPos).add(_delta)
      }
      _delta.copy(this.smoothLook).sub(_prevLook)
      if (_delta.length() > this.maxLookSpeed * dt) {
        _delta.setLength(this.maxLookSpeed * dt)
        this.smoothLook.copy(_prevLook).add(_delta)
      }
      if (this.lastDir.lengthSq() > 0) {
        const most = this.maxTurn * dt
        _dir.copy(this.smoothLook).sub(camera.position).normalize()
        const turned =
          (Math.acos(Math.min(1, Math.max(-1, _dir.dot(this.lastDir)))) * 180) / Math.PI
        if (turned > most) {
          _clamped
            .copy(this.lastDir)
            .lerp(_dir, most / turned)
            .normalize()
          const far = this.smoothLook.distanceTo(camera.position)
          this.smoothLook.copy(camera.position).addScaledVector(_clamped, far)
        }
      }
    }

    // Never straight up or down, where lookAt spins.
    _dir.copy(this.smoothLook).sub(camera.position)
    const far = _dir.length()
    if (far > 0.001) {
      _dir.divideScalar(far)
      if (Math.abs(_dir.y) > 0.98) {
        _dir.y = Math.sign(_dir.y) * 0.98
        _dir.normalize()
        this.smoothLook.copy(camera.position).addScaledVector(_dir, far)
      }
    }
    camera.lookAt(this.smoothLook)
    this.measure(dt)
  }

  /** The camera's speed and turn, for an overlay. A jump is not counted. */
  private measure(dt: number): void {
    const camera = this.camera
    _dir.copy(this.smoothLook).sub(camera.position).normalize()
    if (this.skipTelemetry) {
      this.skipTelemetry = false
      this.speed = 0
      this.turn = 0
    } else {
      this.speed = dt > 0 ? _was.copy(camera.position).sub(this.lastPos).length() / dt : 0
      const turned = Math.acos(Math.min(1, Math.max(-1, _dir.dot(this.lastDir))))
      this.turn = dt > 0 ? (turned * 180) / Math.PI / dt : 0
    }
    this.lastPos.copy(camera.position)
    this.lastDir.copy(_dir)
  }

  /** Pulls the look point toward a subject that has strayed outside the title-safe circle. */
  private keepInTitleSafe(lookAt: Vector3, at: Vector3): void {
    const ndc = _ndc.copy(at).project(this.camera)
    if (ndc.z >= 1) return
    // 40% of the shorter side, as a radius on each axis of the screen.
    const aspect = this.camera.aspect || 1
    const rx = aspect >= 1 ? 0.8 / aspect : 0.8
    const ry = aspect >= 1 ? 0.8 : 0.8 * aspect
    const out = Math.hypot(ndc.x / rx, ndc.y / ry)
    if (out > 1) lookAt.lerp(at, Math.min(out - 1, 2) * 0.3)
  }

  /** Pushes the camera softly out of any subject it has come too near. */
  private pushClear(): void {
    const r = this.keepClear
    if (r <= 0) return
    const c = this.camera.position
    for (const s of this.stage.subjects()) {
      const p = this.stage.view.position(s)
      const dx = c.x - p.x
      const dy = c.y - p.y
      const dz = c.z - p.z
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 < r * r && d2 > 0.001) {
        const d = Math.sqrt(d2)
        const k = (r - d) / d
        c.x += dx * k
        c.y += dy * k
        c.z += dz * k
      }
    }
  }

  /** A new shot: a subject if it needs one, then a fade through black or a hard cut. */
  private start(shot: Shot<S>): void {
    const view = this.stage.view
    if (needsSubject(shot.type) && (shot.subject === null || !view.alive(shot.subject))) {
      shot.subject = this.nearest(this.hotspot() ?? this.camera.position) ?? this.any()
    } else if (shot.subject !== null && !view.alive(shot.subject)) {
      shot.subject = this.nearest(this.hotspot() ?? this.camera.position) ?? this.any()
    }
    if (shot.transition === 'CUT') {
      this.shot = shot
      this.jump()
      this.skipTelemetry = true
      return
    }
    this.pending = shot
    this.fading = 'OUT'
    this.fadeTimer = 0
    this.fadeOut = between(this.random, 0.3, 0.5)
    this.fadeHold = between(this.random, 0.1, 0.2)
    this.fadeIn = between(this.random, 0.4, 0.7)
  }

  /** Puts the camera straight onto the shot's first frame. */
  private jump(): void {
    const f = this.framing.frame(this.shot, 0)
    this.camera.position.copy(f.position)
    this.smoothLook.copy(f.lookAt)
    this.camera.lookAt(f.lookAt)
    this.lastPos.copy(f.position)
    this.lastDir.copy(f.lookAt).sub(f.position).normalize()
    this.speed = 0
    this.turn = 0
  }

  private any(): S | null {
    const all = this.stage.subjects()
    return all[Math.floor(this.random() * all.length)] ?? null
  }

  private nearest(to: Vector3): S | null {
    let best: S | null = null
    let bestD = Number.POSITIVE_INFINITY
    for (const s of this.stage.subjects()) {
      const d = to.distanceToSquared(this.stage.view.position(s))
      if (d < bestD) {
        bestD = d
        best = s
      }
    }
    return best
  }

  /** The middle of the densest cluster: the subject with most others within 10, and those. */
  private hotspot(): Vector3 | null {
    const view = this.stage.view
    const at = this.stage.subjects().map((s) => view.position(s))
    if (at.length === 0) return null
    const r2 = 100
    let best = 0
    let bestScore = -1
    for (let i = 0; i < at.length; i++) {
      const a = at[i]
      if (!a) continue
      let score = 0
      for (let j = 0; j < at.length; j++) {
        const b = at[j]
        if (i !== j && b && a.distanceToSquared(b) < r2) score++
      }
      if (score > bestScore) {
        bestScore = score
        best = i
      }
    }
    const centre = new Vector3()
    const middle = at[best]
    if (!middle) return null
    let n = 0
    for (const p of at) {
      if (middle.distanceToSquared(p) < r2) {
        centre.add(p)
        n++
      }
    }
    return centre.divideScalar(n)
  }
}
