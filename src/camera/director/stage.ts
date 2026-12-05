// Copied from ummgames-dev v0.20.0 runtime/director/stage.ts (sha256 76ce5110cd5ebe53). Owned here now; `umm-dev drift` compares.
/**
 * What the director needs from a game: how to read one of its subjects, and the world the camera
 * works in. The director knows nothing else about the game. A subject is whatever the game films
 * (a creature, a car, a unit); the game says how to read it, so its own objects need no wrapper.
 *
 * See docs/director.md.
 */
import type { Vector3 } from 'three'

/** How the director reads one of the game's subjects. */
export interface SubjectView<S> {
  /**
   * Still worth filming. A subject that stops being alive in the middle of its shot is followed
   * down and held on for a beat, then left.
   */
  alive(s: S): boolean
  /** Where it is now. Read every frame and never written. */
  position(s: S): Vector3
  /** Which way it faces, written into `out`. Only x and z are read; any length will do. */
  forward(s: S, out: Vector3): Vector3
  /**
   * Where it is heading, such as the food it chases, or null. A shot leads the subject toward it,
   * so the viewer sees where it is going. Leave it out to lead along `forward` only.
   */
  goal?(s: S): Vector3 | null
}

/** The world the camera works in. */
export interface Stage<S> {
  readonly view: SubjectView<S>
  /** Every subject worth filming now, alive. Called a few times a frame: keep it cheap. */
  subjects(): readonly S[]
  /** The ground's height under (x, z). The camera keeps above it. */
  groundAt(x: number, z: number): number
  /** The height the camera never rises past, such as a water surface. `Infinity` for none. */
  readonly ceiling: number
}

/** A number in [min, max) from `random`. */
export function between(random: () => number, min: number, max: number): number {
  return random() * (max - min) + min
}
