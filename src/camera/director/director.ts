// Copied from ummgames-dev v0.20.0 runtime/director/director.ts (sha256 9ab895ce068ab82e). Owned here now; `umm-dev drift` compares.
/**
 * The director: the editor of a documentary camera. It decides what to film next and for how
 * long; `framing.ts` decides where the camera goes for that shot, and `rig.ts` runs both every
 * frame and moves the camera.
 *
 * A nature documentary is cut in a rhythm: wide shots that set the scene hold longest, portraits
 * hold long enough to meet a character, action cuts faster. Left to chance, a camera feels like a
 * security feed. So the director:
 *
 * 1. walks a sequence of phases, ESTABLISHING, INTRODUCE, DEVELOP, CLIMAX, RESOLVE and round again,
 *    each with its own pool of shots and its own count of shots, drawn afresh each time round;
 * 2. picks the next shot from the phase's pool, preferring the one that looks least like the last
 *    (angle, size, motion, whether it follows a subject), and never the same twice running;
 * 3. holds each shot for its own length, 20% either way;
 * 4. cuts early for a moment the game's scout reports (`Moment`): an EPIC one once the shot has
 *    run 6 s, a HIGH one once it is past half way, with 3 s between such cuts;
 * 5. when the subject dies in shot, follows it down for 3 s, holds still on it for 2.5 s, then
 *    moves on;
 * 6. fades to black between shots, and cuts hard into a scout's moment.
 *
 * It holds no camera and reads only the game's `SubjectView`. Pass `random` for a sequence a test
 * can repeat; the default is `Math.random`.
 */
import type { Vector3 } from 'three'
import { between, type SubjectView } from './stage'

/** Every shot a director can call. `framing.ts` has one move for each. */
export const SHOTS = [
  'ESTABLISHING_WIDE',
  'LOOK_UP',
  'HERO_PORTRAIT',
  'SIDE_TRACK',
  'GROUND_HIDE',
  'MACRO_DETAIL',
  'SLOW_REVEAL',
  'FLY_THROUGH',
  'CHASE_FOLLOW',
  'REACTION_CUT',
  'EDGE_LOOK_IN',
] as const
export type ShotType = (typeof SHOTS)[number]

export type Phase = 'ESTABLISHING' | 'INTRODUCE' | 'DEVELOP' | 'CLIMAX' | 'RESOLVE'
const PHASES: readonly Phase[] = ['ESTABLISHING', 'INTRODUCE', 'DEVELOP', 'CLIMAX', 'RESOLVE']

/** How a shot begins. `BLEND` is read as `FADE_BLACK` by the rig; no shot asks for it now. */
export type Transition = 'BLEND' | 'FADE_BLACK' | 'CUT'
/** How much the shot wants its background soft, for a game that has a depth-of-field pass. */
export type Focus = 'DEEP' | 'MEDIUM' | 'SHALLOW'
export type Priority = 'LOW' | 'NORMAL' | 'HIGH' | 'INTERRUPT'
export type Excitement = 'EPIC' | 'HIGH' | 'MEDIUM' | 'LOW'

/** A subject that died in shot: follow it down, then hold on it. */
export interface Death {
  phase: 'FOLLOW_DOWN' | 'HOLD_BEAT'
  /** Where it was when it died, for a subject the game takes away as it dies. */
  at: Vector3 | null
}

/** One shot, as the director called it. The rig fills in `subject` when the shot needs one. */
export interface Shot<S> {
  type: ShotType
  /** Seconds. */
  duration: number
  subject: S | null
  transition: Transition
  focus: Focus
  priority: Priority
  death: Death | null
}

/** What the game's scout sees worth filming now, if anything. */
export interface Moment<S> {
  /** Something is happening. With false, nothing else is read. */
  moment: boolean
  excitement: Excitement
  /** 0 to 1. */
  priority: number
  /** The shot the scout would cut to. A chase follow if it names none. */
  shot?: ShotType | null
  subject?: S | null
}

/** Seconds a shot holds: its base, 20% either way, kept in [min, max]. */
export const DURATIONS: Readonly<Record<ShotType, { min: number; base: number; max: number }>> = {
  ESTABLISHING_WIDE: { min: 12, base: 16, max: 20 },
  LOOK_UP: { min: 10, base: 14, max: 18 },
  HERO_PORTRAIT: { min: 12, base: 16, max: 20 },
  SIDE_TRACK: { min: 10, base: 15, max: 20 },
  GROUND_HIDE: { min: 10, base: 14, max: 18 },
  MACRO_DETAIL: { min: 10, base: 14, max: 18 },
  SLOW_REVEAL: { min: 14, base: 18, max: 24 },
  FLY_THROUGH: { min: 10, base: 14, max: 18 },
  CHASE_FOLLOW: { min: 8, base: 12, max: 15 },
  REACTION_CUT: { min: 6, base: 9, max: 12 },
  EDGE_LOOK_IN: { min: 10, base: 14, max: 18 },
}

/**
 * How each shot looks, for telling one from the next. `angle`: -1 looking up from below, 0 eye
 * level, 1 looking down from above. `size`: 0 extreme close-up, 1 widest. `motion`: 0 locked off,
 * 1 tracking hard. `subject`: it follows one subject.
 */
export const LOOKS: Readonly<
  Record<ShotType, { angle: number; size: number; motion: number; subject: boolean }>
> = {
  ESTABLISHING_WIDE: { angle: 0.9, size: 1.0, motion: 0.4, subject: false },
  LOOK_UP: { angle: -0.8, size: 0.8, motion: 0.1, subject: false },
  HERO_PORTRAIT: { angle: 0.2, size: 0.25, motion: 0.2, subject: true },
  SIDE_TRACK: { angle: 0.0, size: 0.35, motion: 0.6, subject: true },
  GROUND_HIDE: { angle: -0.4, size: 0.7, motion: 0.0, subject: false },
  MACRO_DETAIL: { angle: 0.1, size: 0.0, motion: 0.2, subject: true },
  SLOW_REVEAL: { angle: 0.3, size: 0.1, motion: 0.5, subject: true },
  FLY_THROUGH: { angle: 0.2, size: 0.6, motion: 0.7, subject: false },
  CHASE_FOLLOW: { angle: 0.1, size: 0.3, motion: 0.9, subject: true },
  REACTION_CUT: { angle: 0.0, size: 0.3, motion: 0.3, subject: true },
  EDGE_LOOK_IN: { angle: -0.6, size: 0.7, motion: 0.1, subject: false },
}

/**
 * The shots each phase picks from. A shot listed twice is twice as likely. `FLY_THROUGH` and
 * `EDGE_LOOK_IN` are in no pool: a scout can still call them.
 */
export const POOLS: Readonly<Record<Phase, readonly ShotType[]>> = {
  ESTABLISHING: ['ESTABLISHING_WIDE', 'SIDE_TRACK', 'LOOK_UP', 'HERO_PORTRAIT'],
  INTRODUCE: ['HERO_PORTRAIT', 'SIDE_TRACK', 'SIDE_TRACK', 'MACRO_DETAIL'],
  DEVELOP: [
    'SIDE_TRACK',
    'SIDE_TRACK',
    'HERO_PORTRAIT',
    'MACRO_DETAIL',
    'SLOW_REVEAL',
    'GROUND_HIDE',
  ],
  CLIMAX: ['SIDE_TRACK', 'CHASE_FOLLOW', 'REACTION_CUT', 'HERO_PORTRAIT', 'MACRO_DETAIL'],
  RESOLVE: ['SIDE_TRACK', 'SLOW_REVEAL', 'HERO_PORTRAIT', 'LOOK_UP', 'ESTABLISHING_WIDE'],
}

/** Shots a scout's moment cannot cut before. */
export const MIN_SHOT_S = 6
/** A scout's moment at least this high cuts in by `alert`. */
const ALERT_PRIORITY = 0.75
const VARIANCE = 0.2
/** Seconds between one scout's cut and the next. */
const INTERRUPT_COOLDOWN_S = 3
/** A subject that died in shot: followed down this long, then held on until `DEATH_HOLD_S`. */
const DEATH_FOLLOW_S = 3
const DEATH_HOLD_S = 5.5

/** The shots that follow one subject. The rig finds one for them when the director names none. */
export function needsSubject(type: ShotType): boolean {
  return LOOKS[type].subject
}

export interface DirectorOptions<S> {
  view: Pick<SubjectView<S>, 'alive' | 'position'>
  random?: () => number
}

export class Director<S> {
  phase: Phase = 'ESTABLISHING'
  shotsInPhase = 0
  targetShotsInPhase = 2
  shot: Shot<S>
  /** Seconds the shot on screen has run. */
  shotElapsed = 0
  /** The last shots called, oldest first, at most 5. */
  readonly history: ShotType[] = []
  private moment: Moment<S> | null = null
  private sinceInterrupt = 0
  private diedAt: number | null = null
  private readonly view: DirectorOptions<S>['view']
  private readonly random: () => number

  constructor(options: DirectorOptions<S>) {
    this.view = options.view
    this.random = options.random ?? Math.random
    this.shot = this.firstShot()
  }

  /** Back to the top of the sequence, on a wide shot. */
  reset(): void {
    this.phase = 'ESTABLISHING'
    this.shotsInPhase = 0
    this.targetShotsInPhase = 2
    this.history.length = 0
    this.moment = null
    this.sinceInterrupt = 0
    this.diedAt = null
    this.shotElapsed = 0
    this.shot = this.firstShot()
  }

  /**
   * Once a frame. Returns the next shot when it is time to change, or null to hold this one.
   * `moment` is the scout's report this frame, or null.
   */
  update(dt: number, moment: Moment<S> | null): Shot<S> | null {
    this.shotElapsed += dt
    this.sinceInterrupt += dt
    if (moment) this.moment = moment

    // The subject died in shot: follow it down, hold a beat, then move on.
    const subject = this.shot.subject
    if (subject !== null && !this.view.alive(subject)) {
      if (this.diedAt === null) {
        this.diedAt = this.shotElapsed
        this.shot.death = { phase: 'FOLLOW_DOWN', at: this.view.position(subject).clone() }
      }
      const since = this.shotElapsed - this.diedAt
      const death = this.shot.death
      if (since < DEATH_FOLLOW_S) {
        if (death) death.phase = 'FOLLOW_DOWN'
      } else if (since < DEATH_HOLD_S) {
        if (death) death.phase = 'HOLD_BEAT'
      } else {
        this.diedAt = null
        this.shot.death = null
        return this.advance()
      }
    }

    if (this.interruptNow()) {
      this.diedAt = null
      return this.interrupt()
    }
    if (this.shotElapsed >= this.shot.duration) {
      this.diedAt = null
      return this.advance()
    }
    return null
  }

  /**
   * A moment the game raises out of band. Cuts to it if it is urgent (priority 0.75 or more), the
   * shot has run `MIN_SHOT_S` and the last such cut was 3 s ago; otherwise null.
   */
  alert(moment: Moment<S>): Shot<S> | null {
    if (
      moment.priority >= ALERT_PRIORITY &&
      this.sinceInterrupt >= INTERRUPT_COOLDOWN_S &&
      this.shotElapsed >= MIN_SHOT_S
    ) {
      this.moment = moment
      return this.interrupt()
    }
    return null
  }

  /** What the director is doing, for a debug overlay. */
  debug(): {
    phase: Phase
    shotsInPhase: number
    targetShotsInPhase: number
    shot: ShotType
    shotElapsed: number
    shotDuration: number
    history: readonly ShotType[]
  } {
    return {
      phase: this.phase,
      shotsInPhase: this.shotsInPhase,
      targetShotsInPhase: this.targetShotsInPhase,
      shot: this.shot.type,
      shotElapsed: this.shotElapsed,
      shotDuration: this.shot.duration,
      history: this.history,
    }
  }

  private firstShot(): Shot<S> {
    const shot: Shot<S> = {
      type: 'ESTABLISHING_WIDE',
      duration: 10,
      subject: null,
      transition: 'BLEND',
      focus: 'DEEP',
      priority: 'NORMAL',
      death: null,
    }
    this.remember(shot.type)
    return shot
  }

  private remember(type: ShotType): void {
    this.history.push(type)
    if (this.history.length > 5) this.history.shift()
  }

  /** Whether the scout's moment should cut the shot short now. */
  private interruptNow(): boolean {
    const m = this.moment
    if (!m?.moment) return false
    if (this.shotElapsed < MIN_SHOT_S || this.sinceInterrupt < INTERRUPT_COOLDOWN_S) return false
    if (m.excitement === 'EPIC') return true
    if (m.excitement === 'HIGH') return this.shotElapsed / (this.shot.duration || 8) > 0.5
    return false
  }

  /** A hard cut to the scout's moment. It counts as a shot in this phase and changes no phase. */
  private interrupt(): Shot<S> {
    const m = this.moment
    const type = m?.shot ?? 'CHASE_FOLLOW'
    this.shotsInPhase++
    return this.begin(
      {
        type,
        duration: this.durationOf(type),
        subject: m?.subject ?? null,
        transition: 'CUT',
        focus: focusOf(type),
        priority: 'INTERRUPT',
        death: null,
      },
      true,
    )
  }

  /** The next shot in the sequence. */
  private advance(): Shot<S> {
    this.shotsInPhase++
    if (this.shotsInPhase >= this.targetShotsInPhase) this.nextPhase()
    const type = this.pick()
    return this.begin(
      {
        type,
        duration: this.durationOf(type),
        subject: this.subjectFor(type),
        transition: transitionOf(this.shot.type, type),
        focus: focusOf(type),
        priority: 'NORMAL',
        death: null,
      },
      false,
    )
  }

  private begin(shot: Shot<S>, interrupt: boolean): Shot<S> {
    this.shot = shot
    this.shotElapsed = 0
    this.remember(shot.type)
    if (interrupt) this.sinceInterrupt = 0
    return shot
  }

  private nextPhase(): void {
    const at = PHASES.indexOf(this.phase)
    this.phase = PHASES[(at + 1) % PHASES.length] ?? 'ESTABLISHING'
    this.shotsInPhase = 0
    const r = (min: number, max: number) => Math.floor(between(this.random, min, max))
    switch (this.phase) {
      case 'ESTABLISHING':
        this.targetShotsInPhase = r(2, 4)
        break
      case 'INTRODUCE':
        this.targetShotsInPhase = r(2, 4.5)
        break
      case 'DEVELOP':
        this.targetShotsInPhase = r(3, 5.5)
        break
      case 'CLIMAX':
        this.targetShotsInPhase = r(1, 2.5)
        break
      case 'RESOLVE':
        this.targetShotsInPhase = r(2, 3.5)
        break
    }
  }

  /**
   * The next shot from the phase's pool: never the last again, then the half that look least like
   * the last, with the one before that marked down so the cut does not go A, B, A, B.
   */
  private pick(): ShotType {
    const pool = POOLS[this.phase]
    const last = this.history[this.history.length - 1]
    const before = this.history[this.history.length - 2]
    let candidates = pool.filter((t) => t !== last)
    if (candidates.length === 0) candidates = [...pool]
    if (last === undefined)
      return (
        candidates[Math.floor(this.random() * candidates.length)] ?? pool[0] ?? 'ESTABLISHING_WIDE'
      )
    const was = LOOKS[last]
    const scored = candidates.map((type) => {
      const l = LOOKS[type]
      let score =
        Math.abs(l.angle - was.angle) * 0.3 +
        Math.abs(l.size - was.size) * 0.3 +
        Math.abs(l.motion - was.motion) * 0.2 +
        (l.subject !== was.subject ? 0.3 : 0)
      if (type === before) score *= 0.3
      return { type, score }
    })
    scored.sort((a, b) => b.score - a.score)
    const top = scored.slice(0, Math.max(1, Math.ceil(scored.length / 2)))
    return top[Math.floor(this.random() * top.length)]?.type ?? 'ESTABLISHING_WIDE'
  }

  /** A subject for a shot that follows one: the scout's, if it is alive. Null lets the rig find one. */
  private subjectFor(type: ShotType): S | null {
    if (!needsSubject(type)) return null
    const s = this.moment?.subject
    return s != null && this.view.alive(s) ? s : null
  }

  private durationOf(type: ShotType): number {
    const d = DURATIONS[type]
    const length = d.base * (1 + between(this.random, -VARIANCE, VARIANCE))
    return Math.max(d.min, Math.min(d.max, length))
  }
}

/**
 * How to go from one shot to the next. Every change of shot fades through black: a blend between
 * two framings reads as a camera drifting, not a cut. Only a scout's moment cuts hard.
 */
export function transitionOf(_from: ShotType, _to: ShotType): Transition {
  return 'FADE_BLACK'
}

/**
 * Whether two shots are far apart in look: a big change of angle, of size or of motion, or one
 * follows a subject and the other does not.
 */
export function isExtremeCut(from: ShotType, to: ShotType): boolean {
  const a = LOOKS[from]
  const b = LOOKS[to]
  return (
    Math.abs(a.angle - b.angle) > 0.8 ||
    Math.abs(a.size - b.size) > 0.4 ||
    Math.abs(a.motion - b.motion) > 0.6 ||
    a.subject !== b.subject
  )
}

export function focusOf(type: ShotType): Focus {
  switch (type) {
    case 'ESTABLISHING_WIDE':
    case 'LOOK_UP':
    case 'GROUND_HIDE':
    case 'FLY_THROUGH':
    case 'EDGE_LOOK_IN':
      return 'DEEP'
    case 'HERO_PORTRAIT':
    case 'MACRO_DETAIL':
    case 'SLOW_REVEAL':
      return 'SHALLOW'
    default:
      return 'MEDIUM'
  }
}
