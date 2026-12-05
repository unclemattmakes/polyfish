import { describe, expect, it } from 'vitest';
import { decodeBeat, encodeBeat, markOf, MAX_OF_KIND, parseStart, WIRE } from '../src/air/wire.js';

const fish = (id, x) => ({ id, x, y: -5.5, z: 3.25, qx: 0, qy: 0.6, qz: 0, qw: 0.8, s: 1.375, dead: false, thrust: 0.5 });

function beat() {
  return {
    cut: true,
    over: false,
    fade: 0.4,
    cam: { x: 1.2345, y: -6.5, z: 14.75, qx: 0, qy: 0.38268, qz: 0, qw: 0.92388 },
    fish: [fish(1, 0.5), fish(2, -12.125), { ...fish(3, 40), dead: true, thrust: 0 }],
    dolphin: [{ ...fish(9, -22), s: 2.5 }],
    manatee: [],
    food: [{ id: 400, x: 0.1, y: -4, z: 2, s: 0.05 }],
    seed: [{ id: 401, x: -1, y: -7.5, z: 0, s: 0.3 }],
    plant: [{ id: 7, x: 0, y: -7.56, z: -2, yaw: 1.5, full: 1.8, s: 0.9 }],
  };
}

describe('the beat', () => {
  it('reads back what it wrote, to the wire\'s precision', () => {
    const b = decodeBeat(encodeBeat(beat()));
    expect(b).not.toBeNull();
    expect(b.cut).toBe(true);
    expect(b.over).toBe(false);
    expect(b.fade).toBeCloseTo(0.4, 2);
    expect(b.cam.x).toBeCloseTo(1.2345, 5);
    expect(b.cam.qy).toBeCloseTo(0.38268, 4);
    expect(b.fish.map((f) => f.id)).toEqual([1, 2, 3]);
    expect(b.fish[1].x).toBeCloseTo(-12.125, 2);
    expect(b.fish[0].s).toBeCloseTo(1.375, 3);
    expect(b.fish[0].thrust).toBeCloseTo(0.5, 2);
    expect(b.fish[2].dead).toBe(true);
    expect(b.dolphin[0].s).toBeCloseTo(2.5, 3);
    expect(b.manatee).toEqual([]);
    expect(b.food[0].s).toBeCloseTo(0.05, 3);
    expect(b.plant[0].yaw).toBeCloseTo(1.5, 1);
    expect(b.plant[0].full).toBeCloseTo(1.8, 3);
  });

  it('marks the same on the house and on a page that read it', () => {
    const sent = beat();
    expect(markOf(decodeBeat(encodeBeat(sent)))).toEqual(markOf(sent));
  });

  it("carries the episode's end and the fade, and marks them", () => {
    const over = { ...beat(), cut: false, over: true, fade: 1 };
    const b = decodeBeat(encodeBeat(over));
    expect(b.cut).toBe(false);
    expect(b.over).toBe(true);
    expect(b.fade).toBe(1);
    expect(markOf(over)).not.toEqual(markOf(beat()));
    // A fade past either end is held to it.
    expect(decodeBeat(encodeBeat({ ...beat(), fade: 3 })).fade).toBe(1);
    expect(decodeBeat(encodeBeat({ ...beat(), fade: -1 })).fade).toBe(0);
  });

  it('misses the mark when a creature moved', () => {
    const other = beat();
    other.fish[0].x += 0.1;
    expect(markOf(other)).not.toEqual(markOf(beat()));
  });

  it('refuses bytes that do not add up', () => {
    const bytes = encodeBeat(beat());
    expect(decodeBeat(bytes.slice(0, bytes.length - 1))).toBeNull();
    expect(decodeBeat(new Uint8Array(4))).toBeNull();
    const wrongWire = bytes.slice();
    wrongWire[0] = WIRE + 1;
    expect(decodeBeat(wrongWire)).toBeNull();
    // A count past any the sim holds, with bytes to match it, is still refused.
    const big = bytes.slice();
    new DataView(big.buffer).setUint16(23, MAX_OF_KIND + 1, true);
    expect(decodeBeat(big)).toBeNull();
    expect(decodeBeat('not bytes')).toBeNull();
  });

  it('refuses a camera that is not a number', () => {
    const b = beat();
    const bytes = encodeBeat(b);
    new DataView(bytes.buffer).setFloat32(3, Number.NaN, true);
    expect(decodeBeat(bytes)).toBeNull();
  });

  it('checks a start before taking it', () => {
    expect(parseStart({ v: WIRE, run: 'a-1', reef: 3 })).toEqual({ v: WIRE, run: 'a-1', reef: 3, at: 0, house: false });
    expect(parseStart({ v: WIRE, run: 'a-1', reef: 3, at: 150 }).at).toBe(150);
    expect(parseStart({ v: WIRE, run: 'a', reef: 1, at: -1 })).toBeNull();
    expect(parseStart({ v: WIRE, run: 'a', reef: 1, at: 'x' })).toBeNull();
    expect(parseStart({ v: WIRE, run: 'a-1', reef: 3, house: true }).house).toBe(true);
    expect(parseStart({ v: WIRE + 1, run: 'a', reef: 1 })).toBeNull();
    expect(parseStart({ v: WIRE, run: '', reef: 1 })).toBeNull();
    expect(parseStart({ v: WIRE, run: 'x'.repeat(65), reef: 1 })).toBeNull();
    expect(parseStart({ v: WIRE, run: 'a', reef: 1.5 })).toBeNull();
    expect(parseStart(null)).toBeNull();
    expect(parseStart('start')).toBeNull();
  });
});
