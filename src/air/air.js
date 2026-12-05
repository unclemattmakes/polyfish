/**
 * PolyFish on a BOTNET.TV channel, `polyfish`: an unnarrated nature documentary, watch only (megafeed D54), by the
 * state route (megafeed docs/JOINING.md).
 *
 * - **The house** is the page the broadcast machine's station opens with `?house=1`. It runs the ecosystem from one
 *   kelp seed with the documentary camera, and sends a beat five times a second (`wire.js`): the whole picture. A
 *   keyframe every 30 s lets the relay forget what came before, so a newcomer starts from the latest.
 * - **Every other page** runs no sim. It draws the house's beats (`picture.js`), eased from one to the next, held to the
 *   house's marks.
 * - **With nothing on the channel** (`?air=1`), a page runs an ecosystem of its own, as every show does. One that has
 *   seen a house run waits 6 s for the house's next one first. A house run that drops leaves the page with no sim to
 *   carry on from, so it starts one of its own, as a state show does.
 * - **`?live=polyfish`** sends a page's own ecosystem as a player's run. The relay takes one only on this machine, which
 *   is how megafeed's house check stands a player in front of the house.
 * - **An episode** runs from the first kelp seed to the last fish's death (megafeed D468). It is the show's part
 *   (`endsWithPart` in megafeed's lineup): the last fish ends the part, and the station rolls its credits over the reef,
 *   which carries on with the documentary camera still filming. The run ends 18.5 s into the credits, just before the
 *   break. With no credits after 45 s (the dev channel runs its slots full), it ends then, and a live player's after 4 s.
 *   Every beat says whether the episode is over, so a watcher's page tells its station the part is over when the
 *   house's does. There is no death card: the station's credits are the end.
 *
 * There is no narration and no vote. Nothing a viewer does reaches the run (megafeed D367): `main.js` turns off every
 * key, click and feeding gesture on a page on air.
 */
import {
  answerCredits,
  channelUrl,
  FeedPace,
  houseSender,
  MarkBook,
  onStationCredits,
  onStationCut,
  partSignal,
  playerSender,
  relayAddress,
  reportAir,
  watchChannel,
} from '../net/channel-client.ts';
import { captureBeat, Replica } from './picture.js';
import { BEAT_HZ, CREATURES, decodeBeat, encodeBeat, MARK_BEATS, markOf, parseStart, WIRE } from './wire.js';

/** The show's channel, and its name for the station: its key in megafeed's lineup. */
export const GAME = 'polyfish';
/**
 * The picture's version. Bump it with any change to what a beat carries or how a page reads one (`wire.js`), so a
 * page on an older build refuses a newer run instead of missing its marks.
 */
export const BUILD = `polyfish-${WIRE}.0`;
const RELAY = relayAddress(import.meta.env.DEV);
/** A keyframe this often, in beats: 30 s. `?key=<seconds>` shortens it in dev, for the checks. */
const KEY_BEATS = 30 * BEAT_HZ;
/** With nothing on the channel after this long, a page airs its own ecosystem. */
const AIR_AFTER_MS = 1000;
/** On a station's screen, a viewer waits this long after the cut for the house's first run (megafeed D309). */
const CUT_WAIT_MS = 1500;
/** After a house run ends, a page waits this long for the house's next one. */
const HOUSE_WAIT_MS = 6000;
/** Between one ecosystem's end and the next, on the page that runs them. */
const BETWEEN_MS = 4000;
/**
 * After the episode's last fish, the station's credits come within seconds. With none by this long (the dev channel's
 * slots run full, and a page off any station has none), the reef's run ends and the next begins.
 */
const NO_CREDITS_MS = 45_000;
/** Into the station's 20 s credits, the run ends: its `end` is in before the break, and nothing new begins under them. */
const END_IN_CREDITS_MS = 18_500;
/** A live player's reef ends this long after its last fish: a player's run waits for no credits. */
const PLAYER_END_MS = 4000;
/** Credits asked this recently, with no cut since, mean the change is coming: no new reef begins. */
const CREDITS_HOLD_MS = 60_000;
/** Beats a page reads in one go while it catches up, so a late joiner's page never hangs. */
const CATCH_UP_BEATS = 600;

/** A channel's name as the relay takes it. */
const CHANNEL = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The flags a page on the network reads. Null when the page is not on the network at all. */
export function airFlags(params) {
  const watch = params.get('watch');
  const live = params.get('live');
  if (!watch && !live) return null;
  const key = Number(params.get('key'));
  const end = Number(params.get('end'));
  return {
    // The channel is the station's to name: `polyfish` on air, another in megafeed's checks.
    watch: CHANNEL.test(watch ?? '') ? watch : null,
    live: CHANNEL.test(live ?? '') ? live : null,
    air: params.get('air') === '1',
    mute: params.get('mute') === '1',
    keyBeats: import.meta.env.DEV && key >= 2 && key <= 60 ? Math.round(key * BEAT_HZ) : KEY_BEATS,
    /** Dev: a page's own reef ends after this many seconds, as if its last fish had died, for the checks. */
    endBeats: import.meta.env.DEV && end >= 5 && end <= 900 ? Math.round(end * BEAT_HZ) : null,
  };
}

/**
 * A page on the channel. It shows at most one run, and either runs it here (`local`: its own sim, sent if it is the
 * house or live) or draws it from the channel (`replica`).
 */
export class PolyAir {
  /**
   * @param {ReturnType<typeof airFlags>} flags
   * @param {{ GS: object, camera: import('three').Camera, startLocal: () => void, clearForReplica: () => void,
   *   fade: () => number, showFade: (v: number) => void }} game
   */
  constructor(flags, game) {
    this.flags = flags;
    this.game = game;
    /** 'local' | 'replica' | 'waiting' */
    this.mode = 'waiting';
    this.fromHouse = false;
    this.replica = new Replica(game.GS);
    this.run = null;
    this.reader = null;
    /** Beats sent or drawn in the run on screen. */
    this.tick = 0;
    this.runs = 0;
    this.born = performance.now();
    this.nextAt = 0;
    this.houseSeen = false;
    this.houseWaitFrom = null;
    this.cutAt = null;
    this.told = null;
    this.refusedRun = null;
    this.lastCam = null;
    this.acc = 0;
    this.lastBeat = null;
    /** Creatures born on screen this showing, for the credits. */
    this.births = 0;
    this._seen = new Set();
    /** The most fish at once in the episode on screen, for the credits. */
    this.mostFish = 0;
    /** The episode on screen is over: its last fish has died. The reef carries on under the credits. */
    this.over = false;
    /** When this page's own run ends, once its episode is over or the credits are up. */
    this.endAt = null;
    this.creditsAt = null;
    /** The camera's darkest fade since the last beat, so a fade's black between two beats still reaches the wire. */
    this.fadePeak = 0;
    /** The episode is the show's part: on from a run's start, over at its last fish (megafeed D468). */
    this.part = partSignal(GAME);
    this.framed = window.parent !== window;
    const on = { game: GAME, build: BUILD, relay: RELAY };
    const house = flags.watch ? houseSender(on, flags.watch, flags.air) : null;
    this.house = house !== null;
    this.out = house ?? (flags.live ? playerSender(on, flags.live) : null);
    onStationCut(() => {
      this.cutAt = performance.now();
    });
    onStationCredits(() => this.creditsAsked());
    answerCredits(GAME, () => this.credits());
    if (flags.watch && RELAY) this.tuneIn(flags.watch, house?.houseId ?? null);
    this.tell('waiting');
    this.expose();
  }

  /** The sim runs on this page now. */
  get runsSim() {
    return this.mode === 'local';
  }

  /** This page draws a run from the channel now. */
  get drawsReplica() {
    return this.mode === 'replica';
  }

  tuneIn(channel, self) {
    watchChannel(
      channelUrl(RELAY, channel, 'watcher'),
      GAME,
      BUILD,
      {
        start: (data, info) => this.heardStart(data, info),
        ticks: (count, bytes, mark) => this.heardTicks(count, bytes, mark),
        close: (how) => {
          if (this.reader && this.mode === 'replica') this.reader.pace.close(how);
        },
        refused: (why) => console.warn(`[PolyFish] Not showing this run: ${why}`),
        // The house only: somebody else's run has left the air, or this house's own sender is off it. Either way the
        // house airs its next ecosystem now, and never runs on unseen (megafeed docs/JOINING.md).
        houseTurn: () => {
          if (this.mode === 'replica') this.finishRun('dropped');
          else if (this.house && this.mode === 'local' && this.out && !this.out.onAir) this.finishRun('dropped');
        },
      },
      self,
    );
  }

  heardStart(data, info) {
    const start = parseStart(data);
    if (!start) {
      const id = data?.run;
      this.refusedRun = typeof id === 'string' ? id : null;
      console.warn('[PolyFish] Not showing this run: its start does not check out');
      return;
    }
    if (start.run === this.refusedRun) return;
    // A keyframe of the run already on screen: carry on, counting beats from the keyframe's own number. Beats the house
    // sent before it into a socket that had died are not sent again, so without this a page that missed them would
    // count behind the house and miss every mark after (megafeed's house check, D458).
    if (this.mode === 'replica' && this.run?.run === start.run) {
      if (this.reader) this.reader.heard = start.at;
      return;
    }
    // Whatever this page ran of its own, the channel's run takes the screen. It has no sim to carry on, so it clears.
    if (this.mode === 'local' && this.out?.onAir) this.out.finish('dropped');
    this.game.clearForReplica();
    this.replica.reset();
    this.game.showFade(0);
    this.newEpisode();
    this.run = start;
    this.reader = { pace: new FeedPace(BEAT_HZ), book: new MarkBook(), heard: start.at, beats: [] };
    this.tick = start.at;
    this.acc = 0;
    const house = info.house || start.house === true;
    this.fromHouse = house;
    if (house) this.houseSeen = true;
    this.houseWaitFrom = null;
    this.setMode('replica');
  }

  heardTicks(count, bytes, mark) {
    const r = this.reader;
    if (!r || this.mode !== 'replica' || count !== 1) return;
    const beat = decodeBeat(bytes);
    r.heard += 1;
    r.pace.received(1);
    // A beat that does not read is drawn as the last one held, and its mark, if it has one, misses.
    r.beats.push({ tick: r.heard, beat });
    if (mark) r.book.expect(mark);
  }

  /** A page's own ecosystem, sent if this page is the house or live. */
  startOwn() {
    this.game.startLocal();
    this.replica.reset();
    this.newEpisode();
    this.part.begin();
    this.runs++;
    this.run = { v: WIRE, run: `${this.runs.toString(36)}-${Date.now().toString(36)}`, reef: this.runs, at: 0 };
    this.reader = null;
    this.tick = 0;
    this.acc = 0;
    this.lastCam = null;
    this.fromHouse = false;
    this.out?.begin(this.house ? { ...this.run, house: true } : this.run);
    this.setMode('local');
  }

  newEpisode() {
    this.over = false;
    this.endAt = null;
    this.fadePeak = 0;
    this.mostFish = 0;
  }

  /**
   * The last fish is gone on this page's own reef: the episode is over. The part ends, so the station rolls its credits,
   * and the reef and its camera carry on under them until the run ends (`creditsAsked`, or the waits above).
   */
  episodeOver() {
    if (this.mode !== 'local' || this.over) return;
    this.over = true;
    this.part.end();
    const at = performance.now() + (this.flags.live ? PLAYER_END_MS : NO_CREDITS_MS);
    this.endAt = this.endAt === null ? at : Math.min(this.endAt, at);
  }

  /** The station has put up the show's credits: this page's own run ends just before they give way to the break. */
  creditsAsked() {
    const now = performance.now();
    this.creditsAt = now;
    if (this.mode !== 'local') return;
    const at = now + END_IN_CREDITS_MS;
    this.endAt = this.endAt === null ? at : Math.min(this.endAt, at);
  }

  finishRun(how) {
    if (this.mode === 'local') this.out?.finish(how === 'ended' ? 'end' : 'dropped');
    // A watcher's page has no run left on screen to hold the change for, and an ended run's part is over. The house's own
    // reef, dropped, keeps its part: the reef it starts next is the episode now.
    if (this.mode === 'replica' || how === 'ended') this.part.end();
    if (this.mode === 'replica') this.game.showFade(0);
    this.newEpisode();
    this.reader = null;
    this.run = null;
    this.nextAt = performance.now() + (this.mode === 'local' ? BETWEEN_MS : 0);
    this.setMode('waiting');
  }

  /**
   * After the sim's step on a page that runs it: a beat out every fifth of a second of the sim's own time. A slow frame
   * slows the sim and the beats together, so a watcher's picture keeps the house's pace.
   */
  afterSim(dt) {
    if (this.mode !== 'local') return;
    this.fadePeak = Math.max(this.fadePeak, this.game.fade());
    this.acc += dt * BEAT_HZ;
    if (this.acc < 1) return;
    this.acc = Math.min(this.acc - 1, 1);
    const beat = captureBeat(this.game.GS, this.game.camera, this.lastCam);
    beat.over = this.over;
    beat.fade = this.fadePeak;
    this.fadePeak = 0;
    this.lastCam = beat.cam;
    this.lastBeat = beat;
    this.count(beat);
    this.tick++;
    // Dev: the episode ends after `?end=`, as if its last fish had died, on air or not. The next beat says so.
    if (this.flags.endBeats !== null && this.tick >= this.flags.endBeats) this.episodeOver();
    if (!this.out?.onAir) return;
    if (this.tick % this.flags.keyBeats === 0) this.out.key({ ...this.run, at: this.tick - 1, ...(this.house ? { house: true } : {}) });
    const mark = this.tick % MARK_BEATS === 0 ? { tick: this.tick, values: markOf(beat) } : undefined;
    this.out.ticks(1, encodeBeat(beat), mark);
  }

  /** A run from the channel, drawn at the feed's pace. Returns false when there is nothing to draw. */
  drawReplica(dt, elapsed) {
    const r = this.reader;
    if (this.mode !== 'replica' || !r) return false;
    const pace = r.pace;
    if (pace.catchingUp) {
      for (let k = 0; k < CATCH_UP_BEATS && pace.ready() && pace.buffered > 0; k++) this.nextBeat(r);
      this.acc = 0;
    } else {
      this.acc += dt * BEAT_HZ * pace.speed;
      while (this.acc >= 1) {
        if (pace.handedOver || !pace.ready() || pace.buffered <= 0) {
          this.acc = Math.min(this.acc, 1);
          break;
        }
        this.acc -= 1;
        this.nextBeat(r);
      }
    }
    this.replica.draw(pace.buffered > 0 ? Math.min(1, this.acc) : 1, dt, elapsed, this.game.camera);
    this.game.showFade(this.replica.fade);
    if (pace.finished) this.finishRun('ended');
    else if (pace.handedOver) this.finishRun('dropped');
    return true;
  }

  nextBeat(r) {
    const next = r.beats.shift();
    r.pace.played();
    // A beat sent again after the house came back, already drawn here.
    if (!next || next.tick <= this.tick) return;
    this.tick = next.tick;
    const beat = next.beat;
    if (!beat) {
      if (this.tick % MARK_BEATS === 0) r.book.check(this.tick, [-1]);
      return;
    }
    this.lastBeat = beat;
    this.count(beat);
    this.replica.push(beat);
    // The house's word on the episode, said to this page's station: its part is on until the beat says it is over.
    this.over = beat.over;
    if (beat.over) this.part.end();
    else this.part.begin();
    if (this.tick % MARK_BEATS === 0) r.book.check(this.tick, markOf(beat));
  }

  /** Creatures new to the screen, for the credits. */
  count(beat) {
    this.mostFish = Math.max(this.mostFish, beat.fish.length);
    for (const k of CREATURES) {
      for (const c of beat[k]) {
        const id = `${k}:${c.id}`;
        if (!this._seen.has(id)) {
          this._seen.add(id);
          this.births++;
        }
      }
    }
    if (this._seen.size > 20000) this._seen.clear();
  }

  /** Every frame, whatever is on screen: starts this page's own ecosystem when it should. */
  pump() {
    const now = performance.now();
    if (this.mode === 'local' && this.endAt !== null && now >= this.endAt) this.finishRun('ended');
    if (this.mode !== 'waiting') return;
    const f = this.flags;
    if (!f.air && !f.live) return;
    if (f.live && this.runs > 0) return;
    if (now < this.nextAt || now - this.born < AIR_AFTER_MS) return;
    // The credits are up and the change is coming: the next reef is the next showing's, not this one's.
    if (this.creditsAt !== null && now - this.creditsAt < CREDITS_HOLD_MS && (this.cutAt === null || this.cutAt < this.creditsAt))
      return;
    if (this.house && this.cutAt === null) return;
    const viewer = !this.house && !f.live && this.framed;
    if (viewer && (this.cutAt === null || now - this.cutAt < CUT_WAIT_MS)) return;
    if (this.houseSeen && !this.house) {
      this.houseWaitFrom ??= now;
      if (now - this.houseWaitFrom <= HOUSE_WAIT_MS) return;
    }
    this.houseWaitFrom = null;
    this.startOwn();
  }

  setMode(mode) {
    this.mode = mode;
    this.tell(mode === 'waiting' ? 'waiting' : 'autopilot');
  }

  tell(state) {
    if (state === this.told) return;
    this.told = state;
    reportAir(GAME, state);
  }

  /** The reef as the station's credits roll over it. */
  credits() {
    const b = this.lastBeat;
    const n = (k) => String(b ? b[k].length : 0);
    return {
      cast: [],
      awards: [],
      stats: [
        { label: 'Most fish at once', value: String(this.mostFish) },
        { label: 'Dolphins', value: n('dolphin') },
        { label: 'Manatees', value: n('manatee') },
        { label: 'Kelp', value: n('plant') },
        { label: 'Creatures seen this showing', value: String(this.births) },
      ],
      next: [],
    };
  }

  /** What megafeed's checks read (docs/JOINING.md): dev only. */
  expose() {
    if (!import.meta.env.DEV) return;
    window.__live = () => {
      const b = this.lastBeat;
      const rd = this.reader;
      return {
        mode: this.mode === 'replica' ? (this.fromHouse ? 'autopilot' : 'live') : this.mode === 'local' ? 'autopilot' : 'waiting',
        tick: this.tick,
        phase: this.mode === 'waiting' ? 'waiting' : b ? 'reef' : 'starting',
        x: b ? b.fish.length : 0,
        run: this.run?.run ?? null,
        fish: b ? b.fish.length : 0,
        dolphins: b ? b.dolphin.length : 0,
        manatees: b ? b.manatee.length : 0,
        kelp: b ? b.plant.length : 0,
        house: this.house,
        fromHouse: this.fromHouse,
        waitingForHouse: this.houseWaitFrom !== null,
        over: this.over,
        part: this.part.on,
        sim: this.mode === 'local',
        reader: rd && {
          handedOver: rd.pace.handedOver,
          buffered: rd.pace.buffered,
          speed: rd.pace.speed,
          matched: rd.book.matched,
          missed: rd.book.missed,
        },
      };
    };
  }
}
