// Copied from ummgames-dev v0.20.0 runtime/director/framing.ts (sha256 00bf3f4622253068). Owned here now; `umm-dev drift` compares.
/**
 * Framing: the camera operator. Given the director's shot, where the camera should be this frame
 * and what it looks at, and how quickly the rig should ease toward them. It holds each shot's own
 * state (an orbit's angle, a reveal's distance, a dolly's progress) and starts it afresh when the
 * shot changes.
 *
 * Every move keeps the camera above the ground (`Stage.groundAt` + 0.3) and below the ceiling
 * (`Stage.ceiling` - 0.3), and leads a subject: it looks ahead of it along its heading, bent toward
 * its goal if the game gives one, so the viewer sees where it is going. The target it returns is
 * then held to 0.5 m/s, and its look point to 0.8 m/s, so a shot never lurches.
 *
 * Distances are in the scene's units and were tuned for creatures about a unit long; a game whose
 * subjects are much larger or smaller scales its scene or its subjects to suit.
 */
import { Vector3 } from 'three'
import type { Death, Shot, ShotType } from './director'
import type { Stage } from './stage'

/** One frame of a shot: where to be, what to look at, and how fast to ease there (per second). */
export interface Frame {
  position: Vector3
  lookAt: Vector3
  /** How quickly the rig eases the camera toward `position`. 0 holds it still. */
  smoothing: number
  /** How quickly the rig eases the look point toward `lookAt`. */
  lookSmoothing: number
  /** The shot looks at the scene, not at a subject, so the rig does not pull its look toward one. */
  nonTracking?: boolean
}

/** A target's top speed, and its look point's, in units a second. */
const TARGET_SPEED = 0.5
const LOOK_TARGET_SPEED = 0.8

interface ShotState {
  orbitAngle: number
  orbitDirection: 1 | -1
  revealDistance: number
  revealTime: number
  flyProgress: number
  groundPos: Vector3 | null
  groundPanAngle: number | null
  groundPanSpeed: number
  lookUpOffset: { x: number; z: number }
  lookUpSubject: Vector3
  edgeAngle: number | null
  edgeDrift: number
  flyStart: Vector3
  flyEnd: Vector3
}

export class Framing<S> {
  private readonly pos = new Vector3()
  private readonly look = new Vector3()
  private readonly fwd = new Vector3()
  private readonly lead = new Vector3()
  private readonly toGoal = new Vector3()
  private readonly centre = new Vector3()
  private readonly delta = new Vector3()
  /** The last target returned, to hold the next to `TARGET_SPEED`. Zero means none yet. */
  private readonly lastPos = new Vector3()
  private readonly lastLook = new Vector3()
  /** Which way the camera faced, to keep a new shot from turning it round. */
  private lastDirection: Vector3 | null = null
  private current: ShotType | null = null
  private readonly state: ShotState = {
    orbitAngle: 0,
    orbitDirection: 1,
    revealDistance: 1,
    revealTime: 0,
    flyProgress: 0,
    groundPos: null,
    groundPanAngle: null,
    groundPanSpeed: 0,
    lookUpOffset: { x: 0, z: 0 },
    lookUpSubject: new Vector3(),
    edgeAngle: null,
    edgeDrift: 0,
    flyStart: new Vector3(),
    flyEnd: new Vector3(),
  }

  constructor(
    private readonly stage: Stage<S>,
    private readonly random: () => number = Math.random,
  ) {}

  /** Forget the shot on screen, so the next frame starts its shot from the top. */
  reset(): void {
    this.current = null
    this.lastPos.set(0, 0, 0)
    this.lastLook.set(0, 0, 0)
    this.lastDirection = null
  }

  /**
   * This frame of `shot`. `dt` is seconds since the last frame (0 to place the camera for a cut).
   * The vectors returned are this object's own, overwritten next call: copy what you keep.
   */
  frame(shot: Shot<S>, dt: number): Frame {
    if (shot.death) {
      const f = this.death(shot, shot.death)
      this.holdToSpeed(f, dt)
      return f
    }
    if (shot.type !== this.current) {
      this.begin(shot)
      this.current = shot.type
    }
    const f = this.move(shot, dt)
    this.holdToSpeed(f, dt)
    if (!this.lastDirection) this.lastDirection = new Vector3()
    this.lastDirection.copy(f.lookAt).sub(f.position).normalize()
    return f
  }

  private move(shot: Shot<S>, dt: number): Frame {
    switch (shot.type) {
      case 'ESTABLISHING_WIDE':
        return this.establishingWide(dt)
      case 'HERO_PORTRAIT':
        return this.heroPortrait(shot, dt)
      case 'CHASE_FOLLOW':
        return this.chaseFollow(shot)
      case 'SIDE_TRACK':
        return this.sideTrack(shot)
      case 'GROUND_HIDE':
        return this.groundHide(dt)
      case 'LOOK_UP':
        return this.lookUp(shot)
      case 'SLOW_REVEAL':
        return this.slowReveal(shot, dt)
      case 'FLY_THROUGH':
        return this.flyThrough(shot, dt)
      case 'REACTION_CUT':
        return this.reactionCut(shot)
      case 'MACRO_DETAIL':
        return this.macroDetail(shot)
      case 'EDGE_LOOK_IN':
        return this.edgeLookIn(dt)
    }
  }

  /** Holds the target to its top speed from the last, so a shot's own target never lurches. */
  private holdToSpeed(f: Frame, dt: number): void {
    if (this.lastPos.lengthSq() > 0) {
      this.delta.copy(f.position).sub(this.lastPos)
      if (this.delta.length() > TARGET_SPEED * dt) {
        this.delta.setLength(TARGET_SPEED * dt)
        f.position.copy(this.lastPos).add(this.delta)
      }
      this.delta.copy(f.lookAt).sub(this.lastLook)
      if (this.delta.length() > LOOK_TARGET_SPEED * dt) {
        this.delta.setLength(LOOK_TARGET_SPEED * dt)
        f.lookAt.copy(this.lastLook).add(this.delta)
      }
    }
    this.lastPos.copy(f.position)
    this.lastLook.copy(f.lookAt)
  }

  /** A shot starts: its orbit, its ground spot, its dolly, all fresh. */
  private begin(shot: Shot<S>): void {
    const s = this.state
    const r = this.random
    const view = this.stage.view
    const subject = shot.subject
    const profile =
      shot.type === 'HERO_PORTRAIT' || shot.type === 'MACRO_DETAIL' || shot.type === 'SLOW_REVEAL'
    if (profile && subject !== null) {
      // Side on to the subject, 20 degrees either way, rather than behind it.
      const f = view.forward(subject, this.fwd)
      s.orbitAngle = Math.atan2(f.z, f.x) + (r() > 0.5 ? 1 : -1) * (Math.PI / 2)
      s.orbitAngle += (r() - 0.5) * (Math.PI / 4.5)
    } else if (this.lastDirection && subject !== null) {
      // From where the camera already faces, 30 degrees either way, so it does not flip round.
      s.orbitAngle = Math.atan2(this.lastDirection.z, this.lastDirection.x) + Math.PI
      s.orbitAngle += (r() - 0.5) * (Math.PI / 3)
    } else {
      s.orbitAngle = r() * Math.PI * 2
    }
    s.orbitDirection = r() > 0.5 ? 1 : -1
    this.lastPos.set(0, 0, 0)
    this.lastLook.set(0, 0, 0)

    if (shot.type === 'SLOW_REVEAL') {
      s.revealDistance = 1
      s.revealTime = 0
    }
    if (shot.type === 'GROUND_HIDE') {
      const all = this.stage.subjects()
      const one = all[Math.floor(r() * all.length)]
      if (one !== undefined) {
        const p = view.position(one)
        s.groundPos = new Vector3(
          p.x + (r() - 0.5) * 8,
          this.stage.groundAt(p.x, p.z) + 0.5,
          p.z + (r() - 0.5) * 8,
        )
      } else {
        s.groundPos = new Vector3(0, this.stage.groundAt(0, 0) + 0.5, 0)
      }
      s.groundPanAngle = null
    }
    if (shot.type === 'LOOK_UP') {
      s.lookUpOffset = { x: (r() - 0.5) * 2, z: (r() - 0.5) * 2 }
    }
    if (shot.type === 'EDGE_LOOK_IN') s.edgeAngle = null
    if (shot.type === 'FLY_THROUGH') {
      const all = this.stage.subjects()
      const a = all[Math.floor(r() * all.length)]
      const b = all[Math.floor(r() * all.length)]
      if (all.length >= 2 && a !== undefined && b !== undefined) {
        s.flyStart.copy(view.position(a)).add(this.delta.set(3, 1, 0))
        s.flyEnd.copy(view.position(b)).add(this.delta.set(-3, 1, 0))
      } else if (a !== undefined) {
        s.flyStart.copy(view.position(a)).add(this.delta.set(5, 0, 5))
        s.flyEnd.copy(view.position(a)).add(this.delta.set(-5, 0, -5))
      } else {
        s.flyStart.set(-10, 0, -10)
        s.flyEnd.set(10, 0, 10)
      }
      s.flyProgress = 0
    }
  }

  /** Keeps a height above the ground at (x, z) and `ceilingGap` below the ceiling. */
  private clampY(x: number, y: number, z: number, ceilingGap = 0.3): number {
    return Math.min(Math.max(y, this.stage.groundAt(x, z) + 0.3), this.stage.ceiling - ceilingGap)
  }

  private alive(s: S | null): s is S {
    return s !== null && this.stage.view.alive(s)
  }

  private out(smoothing: number, lookSmoothing: number, nonTracking = false): Frame {
    const f: Frame = { position: this.pos, lookAt: this.look, smoothing, lookSmoothing }
    if (nonTracking) f.nonTracking = true
    return f
  }

  /** High and slow, round the middle of everything: sets the scene. */
  private establishingWide(dt: number): Frame {
    const c = this.clusterCentre()
    const s = this.state
    s.orbitAngle += 0.15 * s.orbitDirection * dt
    const x = c.x + Math.cos(s.orbitAngle) * 5.5
    const z = c.z + Math.sin(s.orbitAngle) * 5.5
    this.pos.set(x, this.clampY(x, c.y + 5, z, 0.5), z)
    this.look.copy(c).y += 0.5
    return this.out(0.6, 0.4)
  }

  /** A slow orbit at the subject's eye level, 2.5 away, leading it. */
  private heroPortrait(shot: Shot<S>, dt: number): Frame {
    if (!this.alive(shot.subject)) return this.fallback()
    const p = this.stage.view.position(shot.subject)
    const s = this.state
    s.orbitAngle += 0.08 * s.orbitDirection * dt
    const x = p.x + Math.cos(s.orbitAngle) * 2.5
    const z = p.z + Math.sin(s.orbitAngle) * 2.5
    this.pos.set(x, this.clampY(x, p.y, z), z)
    this.look.copy(p).add(this.leadOf(shot.subject, 2, 0.6))
    return this.out(1, 0.6)
  }

  /** Behind, beside and above the subject, looking well ahead of it at what it chases. */
  private chaseFollow(shot: Shot<S>): Frame {
    if (!this.alive(shot.subject)) return this.fallback()
    const p = this.stage.view.position(shot.subject)
    const f = this.stage.view.forward(shot.subject, this.fwd)
    const side = this.state.orbitDirection
    const x = p.x - f.x * 1.5 + -f.z * side * 1.8
    const z = p.z - f.z * 1.5 + f.x * side * 1.8
    this.pos.set(x, this.clampY(x, p.y + 0.8, z), z)
    const lead = this.leadOf(shot.subject, 3, 0.7)
    lead.y = Math.max(lead.y, 0.3)
    this.look.copy(p).add(lead)
    return this.out(0.8, 0.5)
  }

  /** Square on to the subject's side at its eye level, 2.8 away. */
  private sideTrack(shot: Shot<S>): Frame {
    if (!this.alive(shot.subject)) return this.fallback()
    const p = this.stage.view.position(shot.subject)
    const f = this.stage.view.forward(shot.subject, this.fwd)
    const x = p.x - f.z * 2.8
    const z = p.z + f.x * 2.8
    this.pos.set(x, this.clampY(x, p.y, z), z)
    const lead = this.leadOf(shot.subject, 2.5, 0.5)
    lead.y = Math.max(lead.y, 0.1)
    this.look.copy(p).add(lead)
    return this.out(1, 0.6)
  }

  /** Locked off on the ground, panning glacially across the life above, like a hide. */
  private groundHide(dt: number): Frame {
    const s = this.state
    if (!s.groundPos) return this.fallback()
    this.pos.copy(s.groundPos)
    if (s.groundPanAngle === null) {
      const c = this.clusterCentre()
      s.groundPanAngle = Math.atan2(c.z - this.pos.z, c.x - this.pos.x)
      s.groundPanSpeed = (this.random() > 0.5 ? 1 : -1) * 0.02
    }
    s.groundPanAngle += s.groundPanSpeed * dt
    const c = this.clusterCentre()
    const height = Math.max(c.y, this.pos.y + 2)
    this.look.set(
      this.pos.x + Math.cos(s.groundPanAngle) * 4,
      height + 1,
      this.pos.z + Math.sin(s.groundPanAngle) * 4,
    )
    return this.out(0, 0.2, true)
  }

  /**
   * Low and to the side of a subject, looking up past it at 30 to 45 degrees, so it shows against
   * the light above. Underwater this is Snell's window.
   */
  private lookUp(shot: Shot<S>): Frame {
    const s = this.state
    const target = s.lookUpSubject
    if (this.alive(shot.subject)) target.copy(this.stage.view.position(shot.subject))
    else {
      const all = this.stage.subjects()
      const one = all[Math.floor(this.random() * all.length)]
      target.copy(one !== undefined ? this.stage.view.position(one) : this.clusterCentre())
    }
    const x = target.x + s.lookUpOffset.x * 3
    const z = target.z + s.lookUpOffset.z * 3
    this.pos.set(x, Math.max(target.y - 2, this.stage.groundAt(x, target.z) + 0.3), z)
    this.look.copy(target).y += 1
    return this.out(0.8, 0.5)
  }

  /** Starts a unit from the subject and pulls back at 0.35 a second to 6, turning slowly. */
  private slowReveal(shot: Shot<S>, dt: number): Frame {
    if (!this.alive(shot.subject)) return this.fallback()
    const p = this.stage.view.position(shot.subject)
    const s = this.state
    s.revealTime += dt
    const distance = Math.min(s.revealDistance + 0.35 * s.revealTime, 6)
    s.orbitAngle += 0.03 * s.orbitDirection * dt
    const x = p.x + Math.cos(s.orbitAngle) * distance
    const z = p.z + Math.sin(s.orbitAngle) * distance
    this.pos.set(x, this.clampY(x, p.y + 0.3, z), z)
    this.look.copy(p).add(this.leadOf(shot.subject, 1, 0.4))
    return this.out(0.8, 0.8)
  }

  /** A dolly from one subject to another over the shot, eased, looking along the way. */
  private flyThrough(shot: Shot<S>, dt: number): Frame {
    const s = this.state
    s.flyProgress = Math.min(s.flyProgress + dt / (shot.duration || 8), 1)
    const t = s.flyProgress
    const eased = t * t * (3 - 2 * t)
    this.pos.lerpVectors(s.flyStart, s.flyEnd, eased)
    this.pos.y = this.clampY(this.pos.x, this.pos.y, this.pos.z)
    this.look.lerpVectors(s.flyStart, s.flyEnd, Math.min(eased + 0.15, 1))
    this.look.y -= 0.3
    return this.out(0.6, 0.4, true)
  }

  /** In front of the subject, 1.8 away, looking back at its face. */
  private reactionCut(shot: Shot<S>): Frame {
    if (!this.alive(shot.subject)) return this.fallback()
    const p = this.stage.view.position(shot.subject)
    const f = this.stage.view.forward(shot.subject, this.fwd)
    const x = p.x + f.x * 1.8
    const z = p.z + f.z * 1.8
    this.pos.set(x, this.clampY(x, p.y + 0.2, z), z)
    const lead = this.leadOf(shot.subject, 0.5, 0.3).multiplyScalar(-1)
    lead.y = 0
    this.look.copy(p).add(lead)
    return this.out(0.8, 0.6)
  }

  /** Close behind and a touch to the side, at the subject's level: it fills the frame. */
  private macroDetail(shot: Shot<S>): Frame {
    if (!this.alive(shot.subject)) return this.fallback()
    const p = this.stage.view.position(shot.subject)
    const f = this.stage.view.forward(shot.subject, this.fwd)
    const x = p.x - f.x * 1.5 - f.z * 0.3
    const z = p.z - f.z * 1.5 + f.x * 0.3
    this.pos.set(x, this.clampY(x, p.y + 0.1, z), z)
    const lead = this.leadOf(shot.subject, 0.8, 0.3)
    lead.y = Math.max(lead.y, 0.05)
    this.look.copy(p).add(lead)
    return this.out(0.8, 0.5)
  }

  /**
   * Low on the edge of everything, 6 out, looking up and in at about 75 degrees: a canopy (kelp,
   * trees, towers) against the light.
   */
  private edgeLookIn(dt: number): Frame {
    const c = this.clusterCentre()
    const s = this.state
    if (s.edgeAngle === null) {
      s.edgeAngle = this.random() * Math.PI * 2
      s.edgeDrift = (this.random() > 0.5 ? 1 : -1) * 0.01
    }
    s.edgeAngle += s.edgeDrift * dt
    const x = c.x + Math.cos(s.edgeAngle) * 6
    const z = c.z + Math.sin(s.edgeAngle) * 6
    const y = this.stage.groundAt(x, z) + 0.6
    this.pos.set(x, y, z)
    const dx = c.x - x
    const dz = c.z - z
    const across = Math.sqrt(dx * dx + dz * dz)
    this.look.set(
      x + dx * 0.3,
      Math.min(y + across * 0.3 * 3.73, this.stage.ceiling - 0.2),
      z + dz * 0.3,
    )
    return this.out(0, 0.2, true)
  }

  /** A subject that died in shot: drift down with it, then hold still on where it lies. */
  private death(shot: Shot<S>, death: Death): Frame {
    const subject = shot.subject
    const p = subject !== null ? this.stage.view.position(subject) : death.at
    if (!p) return this.fallback()
    if (death.phase === 'FOLLOW_DOWN') {
      const floor = this.stage.groundAt(p.x, p.z) + 0.3
      if (this.lastPos.lengthSq() > 0) {
        this.pos.copy(this.lastPos)
        this.pos.y = Math.min(this.pos.y, Math.max(p.y + 1, floor + 0.5) + 1.5)
      } else {
        this.pos.set(p.x + 2.5, Math.max(p.y + 1.5, floor + 0.5), p.z + 2.5)
      }
      this.look.copy(p)
      return this.out(0.4, 0.6)
    }
    if (this.lastPos.lengthSq() > 0) this.pos.copy(this.lastPos)
    else this.pos.set(p.x + 2.5, p.y + 1.5, p.z + 2.5)
    this.look.copy(p)
    return this.out(0, 0.1)
  }

  /**
   * Its subject is gone: the camera stays where it is and turns slowly toward everything else,
   * like a crew lingering on the empty water, until the director moves on.
   */
  private fallback(): Frame {
    const c = this.clusterCentre()
    if (this.lastPos.lengthSq() > 0) {
      this.pos.copy(this.lastPos)
      this.look.copy(c)
      return this.out(0, 0.2)
    }
    this.pos.copy(c).add(this.delta.set(3, 2, 3))
    this.look.copy(c)
    return this.out(0.6, 0.4)
  }

  /**
   * Where to look, from the subject: `amount` ahead along its heading and a little up, bent
   * `blend` of the way toward its goal if it has one.
   */
  private leadOf(subject: S, amount: number, blend: number): Vector3 {
    const view = this.stage.view
    const f = view.forward(subject, this.fwd)
    const lead = this.lead.set(f.x * amount, 0.15, f.z * amount)
    const goal = view.goal?.(subject) ?? null
    if (goal) {
      const p = view.position(subject)
      const to = this.toGoal.set(goal.x - p.x, goal.y - p.y, goal.z - p.z)
      if (to.length() > 0.1) lead.lerp(to.normalize().multiplyScalar(amount), blend)
    }
    return lead
  }

  /** The middle of every subject, or the origin with none. */
  private clusterCentre(): Vector3 {
    const all = this.stage.subjects()
    const c = this.centre.set(0, 0, 0)
    if (all.length === 0) return c
    for (const s of all) c.add(this.stage.view.position(s))
    return c.divideScalar(all.length)
  }
}
