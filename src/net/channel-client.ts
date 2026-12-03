// Copied from megafeed 11179114e4f1 client/channel-client.ts (sha256 0a4495f7a7738466). Change it there and copy it again; `umm-dev drift` compares.
/**
 * What a game needs to be on the network. It knows nothing about any game: a game supplies its own
 * start data and tick bytes, and this moves them, paces them and proves they arrived intact.
 *
 * This file is the source. Each game keeps a copy with a header naming this path and commit, because
 * code in a game's bundle cannot be linked from a private repo. No imports, so it copies as one file.
 */

export type FeedEnd = 'ended' | 'dropped'

/** Any numbers that pin down a sim at a tick. They must match exactly, so send state, not rounding. */
export interface Mark {
  tick: number
  values: readonly number[]
}

export interface StartFrame {
  t: 'start'
  /** Which game this is. A watcher of a different game refuses the run. */
  game: string
  /** The game's build. Two builds can play the same inputs to different ends. */
  build: string
  /** Whatever the game needs to start the same run. */
  data: unknown
  /** Set by the house (the station that airs the AI's runs), with an id for that page. */
  house?: string
  /**
   * The house's own id for this start or keyframe, new each time, so the relay's word on what it holds (`held`) names
   * one run even when two begin from the same data (Boticide's chapter start has no seed). The relay reads none of it.
   */
  run?: string
}

/** A short random id, as `houseId` is made. */
function frameId(): string {
  return Math.random().toString(36).slice(2, 10)
}

interface TicksFrame {
  t: 'ticks'
  /** How many sim ticks this carries. */
  count: number
  /** Ticks, in base64: the game decides what the bytes mean. */
  ticks: string
  /** Anything else the game sends with them. */
  extra?: unknown
  mark?: Mark
}

/** The same run again, for a newcomer to begin from. It is not a new run: a ticket buys one of those. */
interface KeyFrame extends Omit<StartFrame, 't'> {
  t: 'key'
}

type Frame =
  | StartFrame
  | KeyFrame
  | TicksFrame
  /** `rolled`: the game rolled its own credits on screen as the run ended, so the station rolls none (megafeed D315). */
  | { t: 'end'; rolled?: true }
  | { t: 'dropped' }
  /** The relay's word that a watcher has heard all of the run so far. */
  | { t: 'synced' }

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(s)
}

export function fromBase64(text: string): Uint8Array {
  const s = atob(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** What the link's fragment carried, read once: reading it takes it out of the address bar. */
let fragment: URLSearchParams | null = null

function fragmentOf(): URLSearchParams {
  if (fragment) return fragment
  const loc = globalThis.location
  fragment = new URLSearchParams(loc ? loc.hash.slice(1) : '')
  if (loc && (fragment.has('ticket') || fragment.has('house'))) {
    globalThis.history?.replaceState(globalThis.history.state, '', `${loc.pathname}${loc.search}`)
  }
  return fragment
}

/**
 * The house's key: the one in the page's fragment, `#house=<key>`, as stations before the audit of 2026-11-23 (item 12)
 * gave it, or the one the station has sent this page by message since (`onHouseKey`), or null. It lasts as long as the
 * page: a house that reloads is given it again by the station. Whether a page is the house is `pageIsHouse`: a house
 * whose key comes by message has none here until it comes.
 */
export function pageHouseKeyOf(): string | null {
  return fragmentOf().get('house') ?? heardKey
}

/**
 * This page is in a frame, so it has a station around it to hear from. A stand-in window in a game's tests may have
 * no parent at all.
 */
function framed(): boolean {
  return typeof window !== 'undefined' && !!window.parent && window.parent !== window
}

/**
 * Whether the station made this page the house: its key in the fragment (`#house=<key>`), or `?house=1` on a framed
 * page, which says the key comes by message (the audit of 2026-11-23, item 12). The mark is no secret: a page that has
 * it and no key opens no socket. A page that reloads itself keeps its query, so it stays the house, and the station sends
 * the key again when its frame loads.
 */
export function pageIsHouse(): boolean {
  if (fragmentOf().get('house')) return true
  return framed() && new URLSearchParams(globalThis.location?.search ?? '').get('house') === '1'
}

/** What a house page asks its station for once it listens for its key. Asked of the page's own parent only. */
export const HOUSE_KEY_ASKED = { megafeed: 1, house: '?' } as const

/** The station's word to the house's frame, sent only to that frame's exact origin: the house key. */
export function houseKeyMessage(key: string): { megafeed: 1; house: string } {
  return { megafeed: 1, house: key }
}

/**
 * The key in a station's message, or null: a string of 1 to 512 visible ASCII characters, and never the ask. Anything
 * else from the parent is ignored, as a stranger's would be.
 */
export function houseKeyOfMessage(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null
  const { megafeed, house } = data as { megafeed?: unknown; house?: unknown }
  if (megafeed !== 1 || typeof house !== 'string' || house === '?') return null
  return /^[\x21-\x7e]{1,512}$/.test(house) ? house : null
}

/** The key the station sent this page by message, once it has. The first one heard is kept for the page's life. */
let heardKey: string | null = null
/** Who waits for the key to come by message. */
let keyWaiters: ((key: string) => void)[] = []
let keyListening = false

/**
 * Calls `take` with the house key: at once when the page has it, or when the station's message brings it, from the
 * page's own parent only (as `onStationSound`). Never on a page that is not the house (`pageIsHouse`). The first
 * listener asks the parent for it as well (`HOUSE_KEY_ASKED`), for a page that set up after the station's first sends.
 */
export function onHouseKey(take: (key: string) => void): void {
  const now = pageHouseKeyOf()
  if (now) {
    take(now)
    return
  }
  if (!pageIsHouse()) return
  keyWaiters.push(take)
  if (keyListening) return
  keyListening = true
  window.addEventListener('message', (e: MessageEvent | undefined) => {
    if (!e || e.source !== window.parent || heardKey !== null) return
    const key = houseKeyOfMessage(e.data)
    if (key === null) return
    heardKey = key
    for (const waiting of keyWaiters.splice(0)) waiting(key)
  })
  window.parent.postMessage(HOUSE_KEY_ASKED, '*')
}

/** Where a page keeps its ticket through a reload. Per page address, so another game in the tab never takes it. */
const ticketKey = (): string =>
  `megafeed-ticket:${globalThis.location?.pathname ?? ''}${globalThis.location?.search ?? ''}`

let pageTicket: string | null | undefined

/**
 * The join page puts a called ticket in the link's fragment, `#ticket=<id>`. A fragment is never sent to a server or
 * in a Referer. This takes it out of the address bar as well, so a screenshot or a stream cannot show it, and keeps it
 * for this tab, so a reload before the run starts does not lose the turn.
 */
export function pageTicketOf(): string | null {
  if (pageTicket !== undefined) return pageTicket
  const fromLink = fragmentOf().get('ticket')
  let ticket = fromLink
  try {
    if (fromLink) sessionStorage.setItem(ticketKey(), fromLink)
    else ticket = sessionStorage.getItem(ticketKey())
  } catch {
    // Storage can be blocked. Then the ticket lasts as long as the page.
  }
  pageTicket = ticket
  return ticket
}

/** For tests: read the page's ticket and fragment afresh. */
export function forgetPageTicket(): void {
  pageTicket = undefined
  fragment = null
  heardKey = null
  keyWaiters = []
  keyListening = false
}

/** A player's socket carries the ticket the join page gave this page. Games need do nothing. */
export function channelUrl(relay: string, channel: string, role: 'player' | 'watcher'): string {
  const url = `${relay}/channel/${encodeURIComponent(channel)}?role=${role}`
  const ticket = role === 'player' ? pageTicketOf() : null
  return ticket ? `${url}&ticket=${encodeURIComponent(ticket)}` : url
}

/**
 * A watcher's address, asking the relay for the run so far in a few messages instead of one a frame (D149). A relay
 * older than that ignores it and sends a frame a message, which a watcher reads the same way.
 */
export function batchedUrl(url: string): string {
  if (/[?&]batch=1(&|$)/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}batch=1`
}

/**
 * A watcher's address, asking the relay for a sender's gathered ticks as one message (D161). A relay older than that
 * ignores it, and a watcher that does not ask is sent the frames in a batch one a message.
 */
export function gatheredUrl(url: string): string {
  if (/[?&]gather=1(&|$)/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}gather=1`
}

/**
 * The frames in a sender's batch as the relay passes it on, each a frame's own text, or null if `text` is not one. The
 * parsed `t` must be `batch` as well as the text's head: JSON keeps the last of two equal keys, and a relay older than
 * megafeed's audit fix (2026-11-23, item 4) stored `{"t":"batch",...,"t":"ticks"}` as ticks and passed it on as sent.
 */
export function batchFramesOf(text: string): string[] | null {
  if (!text.startsWith('{"t":"batch"')) return null
  try {
    const said = JSON.parse(text) as { t?: unknown; frames?: unknown } | null
    return said?.t === 'batch' ? historyFramesOf(said) : null
  } catch {
    return null
  }
}

/** The frames in the relay's batched run so far, each a frame's own text. Anything else in it is dropped. */
export function historyFramesOf(said: { frames?: unknown }): string[] {
  return Array.isArray(said.frames)
    ? said.frames.filter((f): f is string => typeof f === 'string')
    : []
}

/**
 * The house socket: the station that sends the AI's runs between live ones. Its key, the relay's secret, is not in the
 * address: the sender sends it as the socket's first message (`houseHello`, megafeed D278), because an address reaches
 * logs (docs/INCIDENTS.md, 2026-11-14). A `key` here puts it in the address the old way, which the relay takes for one
 * release only; nothing in this client passes one.
 */
export function houseUrl(relay: string, channel: string, key?: string): string {
  const base = `${relay}/channel/${encodeURIComponent(channel)}?role=house`
  return key === undefined ? base : `${base}&key=${encodeURIComponent(key)}`
}

/** The house socket's first message: its key. The relay takes nothing else from the socket until it has it. */
export function houseHello(key: string): string {
  return JSON.stringify({ t: 'house', key })
}

/**
 * The network's relay, which every built page uses. tv.ummgames.com still answers the relay's paths since the station
 * moved to botnet.tv (D95), so this has not moved (NEXT.md says when it can).
 */
export const LIVE_RELAY = 'wss://tv.ummgames.com'
/** The relay on this machine (`pnpm relay`), which a dev page uses unless `?relay=` names another. */
export const DEV_RELAY = 'ws://127.0.0.1:8788'

/**
 * The relay a game's page talks to. A game passes `import.meta.env.DEV`. A built page always uses the network's,
 * whatever its address says. On a dev server `?relay=ws://127.0.0.1:<port>` (or localhost) points it at another relay
 * on this machine, so a check can run one of its own; any other `?relay=` is ignored. Every game had its own copy of
 * this until D107, each the same.
 */
export function relayAddress(
  dev: boolean,
  search: string = globalThis.location?.search ?? '',
): string {
  if (!dev) return LIVE_RELAY
  const asked = new URLSearchParams(search).get('relay')
  return asked && /^ws:\/\/(127\.0\.0\.1|localhost):\d+$/.test(asked) ? asked : DEV_RELAY
}

/** A game as its senders name it: the network's name for it, its build, and its relay (`relayAddress`). */
export interface GameOnNetwork {
  game: string
  build: string
  /** Null makes no sender at all. */
  relay: string | null
}

/** `?live=<channel>`: the player's sender, carrying the page's ticket. Null with no channel or no relay. */
export function playerSender(on: GameOnNetwork, live: string | null): ChannelSender | null {
  return live && on.relay
    ? new ChannelSender(channelUrl(on.relay, live, 'player'), on.game, on.build)
    : null
}

/**
 * `?watch=<channel>&air=1` on the house (`pageIsHouse`): the house's sender (D53), made with the house flag, or null on
 * any other page. `air` is whether this page airs the AI between runs; a game adds its own conditions to it (Nasty
 * Business: not on a bot's page). The key is read, which takes the fragment out of the address bar, only once `watch`,
 * `air` and the relay are all there. Every game had its own copy of this until D107.
 *
 * A key that comes by message (`?house=1`, the audit of 2026-11-23, item 12) comes after the page has set up, so the
 * sender is made at once, house id and all, and the page is the house from its first frame: it never airs a run as a
 * plain watcher while it waits. Its socket opens once the key comes. A run begun before then is in the sender's log,
 * and goes as a socket that came back sends it (`held`).
 */
export function houseSender(
  on: GameOnNetwork,
  watch: string | null,
  air: boolean,
): ChannelSender | null {
  if (!watch || !air || !on.relay) return null
  const key = pageHouseKeyOf()
  if (key)
    return new ChannelSender(houseUrl(on.relay, watch), on.game, on.build, {
      house: true,
      houseKey: key,
    })
  if (!pageIsHouse()) return null
  return new ChannelSender(houseUrl(on.relay, watch), on.game, on.build, {
    house: true,
    houseKey: new Promise<string>((done) => onHouseKey(done)),
  })
}

/** A vote from the network: one word from the show's list, and who sent it. What it does is the game's call. */
export interface Vote {
  want: string
  by: string
}

/** Only a short word and a plain name are passed on, whatever the relay sent. */
export function voteOf(text: string): Vote | null {
  let frame: unknown
  try {
    frame = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof frame !== 'object' || frame === null) return null
  const { t, want, by } = frame as { t?: unknown; want?: unknown; by?: unknown }
  if (t !== 'vote' || typeof want !== 'string' || !/^[a-z]{1,16}$/.test(want)) return null
  const name = typeof by === 'string' ? by.replace(/[^A-Za-z0-9_ ]/g, '').slice(0, 32) : ''
  return { want, by: name }
}

export interface SenderOptions {
  /**
   * This page is the house. Its runs carry `house`, the relay sets them aside while a player's run has the air, and
   * the socket comes back if it is lost, because a house runs all day.
   */
  house?: boolean
  /**
   * The house's key, sent as each socket's first message, before anything else on it (D278). Without it a house socket
   * must carry the key in its address, as before. A promise is a key still to come (`houseSender` with `?house=1`): no
   * socket opens until it does.
   */
  houseKey?: string | Promise<string>
}

/** A new house in this house's place. It must not come back, or two stations would take turns. */
const REPLACED = 4003

/**
 * Each house page's last start and the keyframes it has sent since, as sent, and whether the relay has since told it
 * a player has the air. Its own watcher reads this to know the start or keyframe it hears is its own. A house id is in
 * every house start and keyframe, so any watcher can copy it into a start of its own: the id alone cannot say whose
 * run it is. A keyframe left out of this was heard as somebody else's run, and the house stopped its own job.
 */
const ownStarts = new Map<string, { texts: string[]; yielded: boolean }>()

/**
 * How many of a house's latest starts and keyframes count as its own. More than one, because the house can send its
 * next keyframe before its watcher hears the last one back.
 */
const OWN_FRAMES = 4

/**
 * Each house page's way to air its next run now: its `watchChannel`'s `show.houseTurn`, set when the page watches with
 * its house id. Its sender calls it when the relay refuses the run it was carrying on (`ChannelSender.offAir`).
 */
const houseTurns = new Map<string, () => void>()

/**
 * How long a house's socket may be away and still carry its run on when it is back: the relay drops a house run that
 * has sent nothing for 15 seconds (`QUIET_LIMIT_MS`), so past that there is nothing left to carry on.
 */
export const HOUSE_RESUME_MS = 15_000

/** Why the relay would not take a sender's frame (`{ t: 'refused', why }`), or null if `text` is not that. */
export function refusalOf(text: string): string | null {
  if (!text.startsWith('{"t":"refused"')) return null
  try {
    const why = (JSON.parse(text) as { why?: unknown }).why
    return typeof why === 'string' ? why.slice(0, 64) : ''
  } catch {
    return null
  }
}

/** A start or keyframe this house sent lately, heard back, with no player on air since. */
function isOwnStart(house: string, text: string): boolean {
  const own = ownStarts.get(house)
  return own !== undefined && !own.yielded && own.texts.includes(text)
}

/**
 * How long to wait before the next try at a lost relay. The first try comes in 1 to 2 seconds, so a page back inside
 * `GIVE_UP_MS` carries on, and each try after that waits twice as long, up to 30 seconds. The wait is spread at random
 * so a relay that restarts is not met by every page at once, each asking for the whole run.
 */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.max(0, attempt))
  return Math.round(base * (0.5 + random() * 0.5))
}

/** A relay's word, as a sender's socket opens, that it takes ticks gathered for this long (D161). */
const GATHER_PREFIX = '{"t":"gather"'
/** The longest gather a relay may ask for. More would leave watchers waiting. */
const MAX_GATHER_MS = 5000
/**
 * A batch stays under the relay's 64 KB a message (`MAX_FRAME_CHARS`), counted as it is written, each frame's text
 * quoted inside it. A frame too large to share goes alone, as before.
 */
const BATCH_CHARS = 60_000
/** The relay refuses a batch of more frames than this whole (`MAX_BATCH_FRAMES` in relay/src/channel.ts). */
const MAX_BATCH_FRAMES = 256
/** How long a house that came back waits for the relay's `held` before taking it for a relay too old to send one. */
const HELD_WAIT_MS = 2000
/** The most of a house's run kept to send again: a run that outgrows it is not carried on, but aired again. */
const HOUSE_LOG_CHARS = 4 * 1024 * 1024

/** What the relay holds of the run a house socket comes back to (`{ t: 'held', n, first }`), or null. */
export function heldOf(text: string): { n: number; first: string | null } | null {
  if (!text.startsWith('{"t":"held"')) return null
  try {
    const { n, first } = JSON.parse(text) as { n?: unknown; first?: unknown }
    if (!Number.isInteger(n) || (n as number) < 0) return null
    return { n: n as number, first: typeof first === 'string' ? first : null }
  } catch {
    return null
  }
}

/** How long the relay at `text` asks a sender to gather for, or null if `text` is not that. */
export function gatherOf(text: string): number | null {
  if (!text.startsWith(GATHER_PREFIX)) return null
  try {
    const ms = (JSON.parse(text) as { ms?: unknown }).ms
    return typeof ms === 'number' && Number.isFinite(ms)
      ? Math.min(MAX_GATHER_MS, Math.max(0, ms))
      : null
  } catch {
    return null
  }
}

/**
 * Puts a page's run on a channel. A closed page closes the socket, which the relay reads as a drop.
 *
 * Once the relay asks (D161), ticks frames are gathered and sent about once a second, as one batch: every message a
 * sender sends becomes one to every watcher, and that count is what limits how many watch one show (D151). Each frame
 * in a batch is as the game made it, and a watcher plays them one by one, so a game sends and reads as before. A start,
 * key, end or drop sends what was gathered first, so nothing arrives out of order.
 */
export class ChannelSender {
  /** Null only on a house whose key has not come yet (`SenderOptions.houseKey`). */
  private socket: WebSocket | null
  /** The house's key, once known. */
  private houseKey: string | undefined
  private readonly waiting: string[] = []
  /** How long the relay asked this socket to gather ticks for. 0 sends each frame as it comes, as a relay that has not asked wants. */
  private gatherMs = 0
  private gathered: string[] = []
  /** The gathered frames' length in a batch, quotes and commas included. */
  private gatheredChars = 0
  /** When the first frame now gathered was made. */
  private gatheredAt = 0
  private gatherTimer: ReturnType<typeof setTimeout> | null = null
  private active = false
  private voted: ((vote: Vote) => void) | null = null
  private closed: ((why: string) => void) | null = null
  /** Tells this page's watcher which runs are its own, so it never plays them back over itself. */
  readonly houseId: string | null

  constructor(
    private readonly url: string,
    private readonly game: string,
    private readonly build: string,
    private readonly options: SenderOptions = {},
  ) {
    this.houseId = options.house ? Math.random().toString(36).slice(2, 10) : null
    const key = options.houseKey
    if (typeof key === 'object') {
      // The key comes after the page has set up. Until it does there is no socket, as for a house whose socket is away:
      // what the house sends goes into its run's log, and once the socket opens the relay's `held` says what of it to send.
      this.socket = null
      this.lostAt = Date.now()
      this.unsent = true
      void key.then((k) => {
        this.houseKey = k
        this.socket = this.connect()
      })
    } else {
      this.houseKey = key
      this.socket = this.connect()
    }
    // A page closing sends what it has gathered, so a player's last second still reaches the watchers.
    globalThis.addEventListener?.('pagehide', () => this.flush())
  }

  /** Tries at the relay since it was last reached. */
  private attempts = 0
  /** When the house's socket was lost, on this page's clock, or null. */
  private lostAt: number | null = null
  /**
   * The house's run since its last start or key, each frame as it was made, so a socket that comes back can send what
   * the relay never got (`held`). Null once it outgrows `HOUSE_LOG_CHARS`: such a run cannot be carried on.
   */
  private log: string[] | null = []
  private logChars = 0
  /** Counts the house's starts and keys, so a run begun again while the socket was away is known by more than its text. */
  private runSeq = 0
  /** `runSeq` when the socket was lost. */
  private lostSeq = 0
  /** How many frames the log held when the socket was lost. */
  private lostLen = 0
  /** A player's start has the air: the house's run is off it until its next `begin`. */
  private yielded = false
  /** A house socket that came back, waiting for the relay to say how much of the run it holds. */
  private resuming: ReturnType<typeof setTimeout> | null = null
  /**
   * No socket of this house has reached the relay yet: its key came by message, after the game began its run, so the
   * relay can hold none of it from this page. Such a house is not away from a run the relay had, however late its key.
   */
  private unsent = false
  /** `lostAt` as a socket that came back opened, kept so a socket that dies before the relay says `held` loses nothing. */
  private openedFrom: number | null = null

  private connect(): WebSocket {
    const socket = new WebSocket(this.url)
    // A new socket gathers nothing until its relay asks.
    this.gatherMs = 0
    socket.addEventListener('open', () => {
      // First, before anything waiting: the relay closes a house socket whose first message is not its key.
      if (this.houseKey !== undefined) socket.send(houseHello(this.houseKey))
      this.attempts = 0
      const back = this.lostAt !== null
      const away = back ? Date.now() - (this.lostAt as number) : 0
      this.openedFrom = this.lostAt
      this.lostAt = null
      if (this.options.house && back) {
        // Whether or not a run is on, the relay says how much of the house's run it holds (`held`) and the house sends
        // the rest: a run that ended while the socket was away still owes the relay its tail and its end. A relay older
        // than that says nothing, and is sent what was held, which is all it can be given, unless the house was away
        // longer than such a relay waits for a quiet house: then the game airs its next run. A house whose key came
        // late has never reached the relay, so it sends its whole run, however long it waited (2026-11-24: Nasty
        // Business's house went off the air with a run the relay never had when its first `held` was slow).
        this.resuming = setTimeout(() => {
          this.resuming = null
          if (this.unsent) {
            this.unsent = false
            this.waiting.length = 0
            this.dropGathered()
            if (this.log) this.sendFrames(this.log)
            else if (this.active) this.offAir()
          } else if (this.active && away > HOUSE_RESUME_MS) this.offAir()
          else this.sendWaiting()
        }, HELD_WAIT_MS)
        return
      }
      this.unsent = false
      this.sendWaiting()
    })
    socket.addEventListener('message', (e) => {
      const text = String(e.data)
      if (text === 'pong') return
      const gather = gatherOf(text)
      if (gather !== null) {
        if (socket === this.socket) this.gatherMs = gather
        return
      }
      const held = heldOf(text)
      if (held !== null) {
        if (this.options.house && socket === this.socket) this.resume(held)
        return
      }
      // A player's run has the air: this house's run is off it until the next start.
      if (text === '{"t":"yield"}') {
        this.active = false
        this.yielded = true
        const own = this.houseId ? ownStarts.get(this.houseId) : undefined
        if (own) own.yielded = true
        return
      }
      // The relay would not take the house's frame: its run is no longer on the air (the relay dropped it while the
      // socket was away), so the house stops it and airs its next run at once, rather than leave the air empty.
      if (this.options.house && refusalOf(text) !== null) {
        if (this.active) this.offAir()
        return
      }
      const vote = voteOf(text)
      if (vote) this.voted?.(vote)
    })
    let gone = false
    const lost = (code: number): void => {
      if (gone) return
      gone = true
      if (!this.options.house || code === REPLACED) return
      // The house's run stays on. Once the socket is back, the relay says how much of the run it holds (`held`) and the
      // house sends it the rest from its log, so frames written into the dead socket are not lost: if the relay never
      // saw this socket go, the run on the air carries on with nothing missing. If the relay dropped it, the house airs
      // its next run (`offAir`). The house once waited here for its next run while the relay kept the old one on air,
      // silent, until it timed it out: dead air until the next show (docs/INCIDENTS.md, 2026-11-13).
      if (this.resuming !== null) {
        // It died before the relay said what it holds, so nothing it was given counts: the loss before it stands.
        clearTimeout(this.resuming)
        this.resuming = null
        this.lostAt = this.openedFrom
      }
      if (this.lostAt === null) {
        this.lostAt = Date.now()
        this.lostSeq = this.runSeq
        this.lostLen = this.log?.length ?? 0
      }
      this.flush()
      setTimeout(
        () => {
          this.socket = this.connect()
        },
        retryDelay(this.attempts++),
      )
    }
    socket.addEventListener('close', (e) => {
      console.warn(`Live feed closed (${e.code}${e.reason ? `: ${e.reason}` : ''})`)
      lost(e.code)
      // A player's socket does not come back: the relay has let the run go, so the player is off air.
      if (!this.options.house) this.closed?.(e.reason || `closed ${e.code}`)
    })
    if (this.options.house) keepAlive(socket, () => lost(1006))
    return socket
  }

  /** The network's votes, for the page that owns the run. Nothing reaches here while another page owns it. */
  onVote(handler: (vote: Vote) => void): void {
    this.voted = handler
  }

  /**
   * A player's socket closed, so this page is off air: the relay cut the run, timed it out or went away. A player's
   * socket is never opened again, so the player has to be told (`OnAir.off`). Never called for the house.
   */
  onLost(handler: (why: string) => void): void {
    this.closed = handler
  }

  /** Sends what was held while the socket was away, in order, if the socket is open; else it waits for the next. */
  private sendWaiting(): void {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    for (const frame of this.waiting.splice(0)) socket.send(frame)
  }

  /**
   * The relay holds `n` frames of a run that begins with `first`. Everything held or gathered while the socket was away
   * is in the house's log, so what goes now goes from there:
   * - a player's start took the air meanwhile (`yield`): nothing;
   * - a start or key since the socket was lost: the log from it, which the relay takes as a new run or a keyframe;
   * - the relay holds the start of the house's run: the frames after its `n`, ended or not, since a run that ended while
   *   the socket was away still owes the relay its tail and its end, and frames written into a dying socket never came;
   * - the relay holds nothing: the run is off the air, and a game with a run on airs its next (`offAir`);
   * - the relay holds another run's start, because the house's start or key went into the dying socket: the whole log,
   *   if the house's run is still on or ended after the loss; a run that ended and was delivered before it, nothing.
   * Every start and key carries an id of its own (`run`), so two runs begun from the same data are told apart.
   */
  private resume(held: { n: number; first: string | null }): void {
    if (this.resuming === null) return
    clearTimeout(this.resuming)
    this.resuming = null
    this.unsent = false
    const log = this.log
    this.waiting.length = 0
    this.dropGathered()
    if (this.yielded) return
    if (!log) {
      if (this.active) this.offAir()
      return
    }
    if (this.runSeq !== this.lostSeq) this.sendFrames(log)
    else if (held.n >= 1 && held.first === log[0]) this.sendFrames(log.slice(held.n))
    else if (held.n === 0) {
      if (this.active) this.offAir()
    } else if (this.active || this.endedSinceLoss(log)) this.sendFrames(log)
  }

  /**
   * The run's `end` or `dropped` was logged after the socket was lost, so the relay may never have had any of the run.
   * A run that ended and was delivered before that is long over: sent again, it would put an old run over another
   * house's on the air.
   */
  private endedSinceLoss(log: readonly string[]): boolean {
    const last = log.at(-1)
    return log.length > this.lostLen && last !== undefined && /^\{"t":"(end|dropped)"/.test(last)
  }

  /** Frames from the log, as they were made: ticks gathered into batches as a sender's are, anything else alone. */
  private sendFrames(frames: readonly string[]): void {
    const socket = this.socket
    if (!socket) return
    let batch: string[] = []
    let chars = 0
    const out = (): void => {
      if (batch.length === 1) socket.send(batch[0] as string)
      else if (batch.length > 1) socket.send(JSON.stringify({ t: 'batch', frames: batch }))
      batch = []
      chars = 0
    }
    for (const text of frames) {
      const size = JSON.stringify(text).length + 1
      if (!text.startsWith('{"t":"ticks"') || size > BATCH_CHARS) {
        out()
        socket.send(text)
        continue
      }
      if (chars + size > BATCH_CHARS || batch.length >= MAX_BATCH_FRAMES) out()
      batch.push(text)
      chars += size
    }
    out()
  }

  /** Keeps a house's frame in its run's log, which a start or key begins again. */
  private logFrame(t: string, text: string): void {
    if (!this.options.house) return
    if (t === 'start' || t === 'key') {
      this.runSeq += 1
      this.log = [text]
      this.logChars = text.length
      return
    }
    if (!this.log) return
    this.log.push(text)
    this.logChars += text.length
    if (this.logChars > HOUSE_LOG_CHARS) this.log = null
  }

  private send(frame: Frame): void {
    const text = JSON.stringify(frame)
    this.logFrame(frame.t, text)
    if (frame.t === 'ticks' && this.gatherMs > 0) {
      this.gather(text)
      return
    }
    // Anything but ticks goes after what was gathered before it.
    this.flush()
    // Recorded before it goes: a relay can hand it back to this page's own watcher at once, as a test's does, and a
    // start the watcher does not know yet is played over the house's own run.
    if (this.houseId && (frame.t === 'start' || frame.t === 'key'))
      this.ownFrame(this.houseId, frame.t, text)
    this.sendText(text)
  }

  private sendText(text: string): void {
    const socket = this.socket
    // A house with no key yet has no socket. What it sends is in its run's log (`logFrame`), and goes from there once
    // the socket opens and the relay says what it holds (`resume`), so nothing piles up here while the key is coming.
    if (!socket) return
    // A start or key held for a socket that is not open makes what was held before it moot: the relay takes it as a
    // new run or a keyframe, so the earlier frames are not sent after the socket is back.
    const held = this.resuming !== null || socket.readyState !== WebSocket.OPEN
    if (held && /^\{"t":"(start|key)"/.test(text)) this.waiting.length = 0
    // While a house that came back waits for the relay's `held`, what it sends waits too: it is in the run's log.
    if (this.resuming !== null) this.waiting.push(text)
    else if (socket.readyState === WebSocket.OPEN) socket.send(text)
    // A house's socket comes back, so what it sends while the socket is away is held for it. A player's does not.
    else if (socket.readyState === WebSocket.CONNECTING || this.options.house)
      this.waiting.push(text)
  }

  /**
   * The house's run is off the air and not coming back: it stops, nothing held is sent, and its page's game airs its
   * next run now (`ChannelShow.houseTurn`, through `watchChannel`), as it does after a player's run drops.
   */
  private offAir(): void {
    this.active = false
    this.waiting.length = 0
    this.dropGathered()
    if (this.houseId) houseTurns.get(this.houseId)?.()
  }

  /** Holds a ticks frame for the next batch, and sends the batch once it is due or full. */
  private gather(text: string): void {
    const chars = JSON.stringify(text).length + 1
    if (this.gatheredChars + chars > BATCH_CHARS) this.flush()
    if (chars > BATCH_CHARS) {
      this.sendText(text)
      return
    }
    const now = Date.now()
    if (this.gathered.length === 0) {
      this.gatheredAt = now
      // A timer in a hidden or busy tab can be late, so the next frame also checks (below).
      this.gatherTimer = setTimeout(() => this.flush(), this.gatherMs)
    }
    this.gathered.push(text)
    this.gatheredChars += chars
    if (now - this.gatheredAt >= this.gatherMs) this.flush()
  }

  /** Sends what is gathered: one frame as itself, more as a batch. */
  private flush(): void {
    const frames = this.gathered
    this.dropGathered()
    if (frames.length === 1) this.sendText(frames[0] as string)
    else if (frames.length > 1) this.sendText(JSON.stringify({ t: 'batch', frames }))
  }

  private dropGathered(): void {
    if (this.gatherTimer !== null) clearTimeout(this.gatherTimer)
    this.gatherTimer = null
    this.gathered = []
    this.gatheredChars = 0
  }

  /**
   * Notes a house's start or keyframe as its own, for its own watcher. A start begins the list again. A keyframe is
   * recorded like a start, because its own watcher skips only what this house sent.
   */
  private ownFrame(house: string, t: 'start' | 'key', text: string): void {
    const own = ownStarts.get(house)
    if (t === 'start' || !own) ownStarts.set(house, { texts: [text], yielded: false })
    else own.texts = [...own.texts, text].slice(-OWN_FRAMES)
  }

  /** A new run. Watchers cut to it, whatever they were showing. */
  begin(data: unknown): void {
    this.active = true
    this.yielded = false
    this.send({
      t: 'start',
      game: this.game,
      build: this.build,
      data,
      ...(this.houseId ? { house: this.houseId, run: frameId() } : {}),
    })
  }

  /**
   * A snapshot of the run going on, for anyone tuning in after this. The relay forgets what came before it, so a
   * newcomer starts here. `data` is what a watcher's `start` gets.
   */
  key(data: unknown): void {
    if (!this.active) return
    // A house's snapshot is still the house's run. Without its id, the house's own watcher took it for somebody
    // else's run, stopped its job and went quiet, and every Nasty Business house job ended a minute in (its B24).
    this.send({
      t: 'key',
      game: this.game,
      build: this.build,
      data,
      ...(this.houseId ? { house: this.houseId, run: frameId() } : {}),
    })
  }

  ticks(count: number, bytes: Uint8Array, mark?: Mark, extra?: unknown): void {
    if (!this.active || count === 0) return
    this.send({
      t: 'ticks',
      count,
      ticks: toBase64(bytes),
      ...(mark ? { mark } : {}),
      ...(extra === undefined ? {} : { extra }),
    })
  }

  /**
   * `end` is the run's own finish. `dropped` is a player walking out, so the autopilot goes on. `rolled` (with `end`
   * only, megafeed D315): the game has rolled its own credits on screen, so on a house run that ends its showing the
   * relay moves the guide to `ROLLED_LEAD_MS` before the change of show, not the usual credits' lead, and the station
   * rolls none of its own.
   */
  finish(how: 'end' | 'dropped', opts?: { rolled?: boolean }): void {
    if (!this.active) return
    this.active = false
    this.send(how === 'end' && opts?.rolled === true ? { t: 'end', rolled: true } : { t: how })
  }

  get onAir(): boolean {
    return this.active
  }
}

/** What a watcher knows about a run beyond its data. */
export interface RunInfo {
  /** The house sent it: the AI's run, aired for every page. When it ends, the house's next run is on its way. */
  house: boolean
}

export interface ChannelShow {
  start(data: unknown, info: RunInfo): void
  ticks(count: number, bytes: Uint8Array, mark?: Mark, extra?: unknown): void
  close(how: FeedEnd): void
  /** A run this page cannot play: another game, or another build of this one. */
  refused(why: string): void
  /**
   * The house page only (`watchChannel`'s `self`): a run that was not this house's has left the air, so the air is the
   * house's again, and the game sends its next run now. It comes when that run drops, however it dropped, and when it
   * ends while this page was not playing it (refused, or stalled). A run this page plays to its own end gets the usual
   * `close('ended')` and no call: the game shows the ending, then airs its next run as it always has.
   *
   * Without it, a house that heard a player drop rode on from the player's last tick like any watcher, sending nothing,
   * and the relay had nothing on air until that ride-on ended. On Bits n' Blood that was a whole AI run, the rest of the
   * turn (2026-11-09, docs/INCIDENTS.md).
   */
  houseTurn?(): void
}

/** How long a page waits before its first try at a relay it has lost, at most. Later tries wait longer. */
const RETRY_MS = 2000
/** The longest wait between tries. */
const MAX_RETRY_MS = 30_000
/** How long a run on screen waits for a lost relay, before the AI takes it. Dead air is the one thing to avoid. */
const GIVE_UP_MS = 5000
/** How often an idle socket proves it is alive. A watcher hears nothing while the AI has the air. */
const PING_MS = 20_000
/** A run on air that sends no ticks for this long is frozen: the same 15 seconds the relay gives a quiet player. */
const STALL_MS = 15_000
const STALL_CHECK_MS = 2000
/** More ticks than any game sends in one 64 KB frame. Past it a count is a lie. */
const MAX_TICKS_PER_FRAME = 65_536
/** More numbers than any game's mark holds. */
const MAX_MARK_VALUES = 256

/** A ticks frame's bytes and count, or null if either is not what it claims to be. */
function ticksOf(frame: TicksFrame): { data: Uint8Array; count: number; length: number } | null {
  if (typeof frame.ticks !== 'string') return null
  const count = frame.count
  if (!Number.isInteger(count) || count < 0 || count > MAX_TICKS_PER_FRAME) return null
  try {
    const data = fromBase64(frame.ticks)
    return { data, count, length: data.length }
  } catch {
    return null
  }
}

/** A mark, if it is one: a whole tick and a short list of numbers. Anything else is dropped, not checked. */
function markOf(mark: unknown): Mark | undefined {
  if (typeof mark !== 'object' || mark === null) return undefined
  const { tick, values } = mark as { tick?: unknown; values?: unknown }
  if (!Number.isInteger(tick) || (tick as number) < 0) return undefined
  if (!Array.isArray(values) || values.length > MAX_MARK_VALUES) return undefined
  if (!values.every((v) => typeof v === 'number')) return undefined
  return { tick: tick as number, values }
}

/**
 * Keeps an idle socket open through proxies, and notices one that died without a close. A timer in a background tab
 * can slow right down, so a socket is judged by a ping going unanswered, not by the time since it last spoke.
 */
export function keepAlive(socket: WebSocket, dead: () => void): void {
  let heard = true
  socket.addEventListener('message', () => {
    heard = true
  })
  const timer = setInterval(() => {
    if (!heard) {
      clearInterval(timer)
      socket.close()
      dead()
      return
    }
    heard = false
    if (socket.readyState === WebSocket.OPEN) socket.send('ping')
  }, PING_MS)
  socket.addEventListener('close', () => clearInterval(timer))
}

/**
 * Hands a channel's frames to `show`, starting with the run so far, and keeps going if the relay is lost. A page
 * that came back to the run it was showing carries on with what it missed, and the show never knows. If the relay
 * stays away, or the run ended meanwhile, `show` gets a drop, so the AI has the air until the next run.
 */
export function watchChannel(
  url: string,
  game: string,
  build: string,
  show: ChannelShow,
  /**
   * The house page's own id (`ChannelSender.houseId`). A house skips its own run, which it is already showing, and
   * every house run in the history it is sent on connecting, such as the dropped run a reloaded station finds there.
   * Playing that one would cut away from the run it has just sent, and leave the channel with a run that never ticks.
   * Any other start it plays, house id or not: a player can copy a house id into their own start, and the house page
   * is the stream, so skipping on the id alone would keep a player's run off it. A house steps aside only for a player.
   */
  self: string | null = null,
): void {
  /** Frames of a refused run are skipped until the next start. */
  let skipping = false
  /** The run heard so far, as its first frame and how many frames since, so a page can tell where it left off. */
  let run: { first: string; seen: number } | null = null
  /** `show` is in the middle of a run. */
  let open = false
  /** `show` was told this run dropped because the relay went, whatever became of it. */
  let gaveUp = false
  /** The frames being delivered are the history the relay sends on connecting, not frames as they happen. */
  let replaying = false
  /** Tries at the relay since it was last reached. */
  let attempts = 0
  let giveUp: ReturnType<typeof setTimeout> | null = null

  /** When this run last sent a tick, on this page's clock. */
  let tickedAt = 0

  /**
   * The house page only: the run on the channel is not a house run this page skipped, and it has not closed yet. When
   * it closes the air is the house's again (`ChannelShow.houseTurn`). A stalled or refused run is still the player's at
   * the relay, so its close is watched for even while its frames are skipped.
   */
  let theirs = false

  /** Hands the air back to the house page's game, once for each run that was not its own. */
  const houseTurn = (): void => {
    if (self === null || !theirs) return
    theirs = false
    try {
      show.houseTurn?.()
    } catch (e) {
      // The game's own next run, not a frame from the channel: nothing here to refuse.
      console.error('The house could not take the air back', e)
    }
  }

  // The house's own run, dropped by the relay while its sender's socket was away: the air is the house's again, so
  // the game airs its next run now, as after a player's drop.
  if (self !== null) {
    houseTurns.set(self, () => {
      theirs = false
      try {
        show.houseTurn?.()
      } catch (e) {
        console.error('The house could not take the air back', e)
      }
    })
  }

  /**
   * A frame comes from a stranger's browser, and a modded one can send anything. A run this page cannot read, or that
   * makes the game throw, gets what a player walking out gets: a drop, so the AI has the air. The rest of the run is
   * skipped. Each game also checks its start data before it touches anything, so a drop has a world to ride on.
   */
  const fail = (why: string): void => {
    console.warn(`Refusing the run on air: ${why}`)
    skipping = true
    open = false
    try {
      show.close('dropped')
    } catch (e) {
      console.error('The game could not hand a refused run to the AI', e)
    }
    try {
      show.refused(why)
    } catch {
      // Only a warning, in every game.
    }
  }

  const deliver = (text: string): void => {
    let frame: Frame
    try {
      frame = JSON.parse(text) as Frame
    } catch {
      return
    }
    if (frame.t === 'start' || frame.t === 'key') {
      run = { first: text, seen: 1 }
      gaveUp = false
      tickedAt = Date.now()
      if (
        self !== null &&
        typeof frame.house === 'string' &&
        (replaying || isOwnStart(self, text))
      ) {
        skipping = true
        open = false
        theirs = false
        return
      }
      theirs = true
      const why =
        frame.game !== game
          ? `this channel is airing ${String(frame.game)}`
          : frame.build !== build
            ? `that run is on build ${String(frame.build)}, this page is ${build}`
            : null
      skipping = why !== null
      open = why === null
      if (why) show.refused(why)
      else guarded(() => show.start(frame.data, { house: typeof frame.house === 'string' }))
      return
    }
    if (run) run.seen += 1
    if (frame.t === 'end' || frame.t === 'dropped') {
      if (!skipping) {
        open = false
        guarded(() => show.close(frame.t === 'end' ? 'ended' : 'dropped'))
      }
      // A run played to its own end is the game's to wrap up, and it airs its next run after the ending.
      if (frame.t === 'end' && !skipping) theirs = false
      else houseTurn()
      return
    }
    if (skipping) return
    if (frame.t === 'ticks') {
      const bytes = ticksOf(frame)
      if (!bytes) {
        fail('a ticks frame this page cannot read')
        return
      }
      if (bytes.length > 0) tickedAt = Date.now()
      guarded(() => show.ticks(bytes.count, bytes.data, markOf(frame.mark), frame.extra))
    }
  }

  /** Runs a game's own handling of a frame. A throw means the run is one this page cannot play. */
  const guarded = (step: () => void): void => {
    try {
      step()
    } catch (e) {
      fail(`the game threw on it: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  // A run that holds the air and sends no ticks is a frozen picture. The relay's quiet rule cannot see it, because
  // an empty frame still counts as a player who is there, so a watcher judges it by what it can play.
  //
  // The check has to run on time to judge anything. Starting a run builds a world on the main thread, and a heavy
  // start can hold it past STALL_MS while the run's ticks wait in the queue behind this timer. A late check means this
  // page was busy, or its tab hidden, not that the run stalled: the clock starts again from now. That once dropped a
  // healthy house run on the live relay.
  let checkedAt = Date.now()
  setInterval(() => {
    const now = Date.now()
    const late = now - checkedAt > STALL_CHECK_MS * 2
    checkedAt = now
    if (late) {
      tickedAt = Math.max(tickedAt, now)
      return
    }
    if (open && !skipping && now - tickedAt > STALL_MS) fail('no ticks for too long')
  }, STALL_CHECK_MS)

  const stopWaiting = (): void => {
    if (giveUp !== null) clearTimeout(giveUp)
    giveUp = null
  }

  /** The relay's account of the run so far, on any connection. */
  const catchUp = (history: readonly string[]): void => {
    replaying = true
    try {
      replay(history)
    } finally {
      replaying = false
    }
  }

  const replay = (history: readonly string[]): void => {
    stopWaiting()
    if (history.length === 0) {
      if (open) {
        open = false
        show.close('dropped')
      }
      // The run this page was showing, or gave up on, is over and gone from the relay: the air is free.
      houseTurn()
      return
    }
    const known = run
    if (!known || history[0] !== known.first) {
      for (const text of history) deliver(text)
    } else if (!gaveUp) {
      for (const text of history.slice(known.seen)) deliver(text)
    } else if ((JSON.parse(history.at(-1) as string) as Frame).t !== 'dropped') {
      // The player never went: only this page did. Back to them, from the top.
      for (const text of history) deliver(text)
    } else houseTurn()
  }

  const connect = (): void => {
    const socket = new WebSocket(gatheredUrl(batchedUrl(url)))
    let history: string[] | null = []
    let gone = false
    /** One frame, as if it had come alone. */
    const heard = (text: string): void => {
      if (history === null) deliver(text)
      else history.push(text)
    }
    const lost = (): void => {
      if (gone) return
      gone = true
      setTimeout(connect, retryDelay(attempts++))
      if (!open || giveUp !== null) return
      giveUp = setTimeout(() => {
        giveUp = null
        if (!open) return
        open = false
        gaveUp = true
        show.close('dropped')
      }, GIVE_UP_MS)
    }
    keepAlive(socket, lost)
    socket.addEventListener('message', (e) => {
      const text = String(e.data)
      if (text === 'pong') return
      // A sender's gathered ticks (D161): each frame is delivered, and counted, as one sent alone is.
      const batch = batchFramesOf(text)
      if (batch) {
        for (const frame of batch) heard(frame)
        return
      }
      if (history === null) {
        deliver(text)
        return
      }
      const said = JSON.parse(text) as { t?: unknown; frames?: unknown } | null
      if (said?.t === 'synced') {
        attempts = 0
        const heard = history
        history = null
        catchUp(heard)
      } else if (said?.t === 'history') {
        // The run so far, batched (D149): each frame is checked as it is delivered, as one sent alone is.
        for (const frame of historyFramesOf(said)) history.push(frame)
      } else {
        history.push(text)
      }
    })
    socket.addEventListener('close', (e) => {
      console.warn(`Channel closed (${e.code})`)
      lost()
    })
  }
  connect()
}

/**
 * How far a watcher holds back, so an uneven network does not stutter the show. A sender's ticks come about a second at
 * a time (D161), so a watcher starts on more than one batch's worth: holding 0.5 s ran dry before every batch that came
 * a little late. 1.25 s keeps between about 1 and 2 s in hand.
 */
export const HOLD_SECONDS = 1.25
/**
 * Past this far behind, a watcher speeds up to reach the player. Above what a batch on top of the hold can make (about
 * 2.25 s), or a watcher would speed up every second. A late joiner's catch-up (`FeedPace.catchingUp`) ends once it is
 * within this, so a game's test of where a late joiner lands reads it from here (Nasty Business's had 2 s, from before
 * D161, when this was 1.5).
 */
export const SLACK_SECONDS = 2.5
const MAX_SPEED = 32
/** The longest a sender holds a tick before its batch goes: the relay's `GATHER_MS` (D161). */
const BATCH_SECONDS = 1

/**
 * How long after a ballot closes on the house a viewer may still see it open (D171). The house's sender holds a tick up
 * to a second before it goes, in a batch (the relay's `GATHER_MS`, D161), and a watcher plays it up to `SLACK_SECONDS`
 * after it arrives before it speeds up, so a vote cast in a ballot's last moments on a viewer's screen reaches the house
 * up to this long after the house closed it (3.10 s was seen in Boticide's house check, where 2.5 s was first taken). A
 * game with a timed ballot keeps its countdown as it is and, on the page that owns the run, goes on counting votes for
 * this long before it decides, so every viewer gets the whole ballot they saw.
 */
export const VOTE_GRACE_SECONDS = BATCH_SECONDS + SLACK_SECONDS

/**
 * The pacing of a feed that is still arriving. Running out of ticks means wait, not stop: only
 * `close` says the run is over, and what is buffered still plays, so every watcher stops on one tick.
 */
export class FeedPace {
  private held = 0
  private closed: FeedEnd | null = null
  private filling = true
  /** This run has played to within the slack of the player at least once. */
  private caughtUp = false

  /** Games tick at different rates, so every length here is in seconds of that game's play. */
  constructor(private readonly ticksPerSecond: number) {}

  /** Whole ticks only. A count that is not one (bytes that are not a whole number of ticks, say) would never reach 0. */
  received(count: number): void {
    if (!Number.isFinite(count) || count <= 0) return
    this.held += Math.floor(count)
  }

  played(): void {
    this.held = Math.max(0, this.held - 1)
    if (this.held <= SLACK_SECONDS * this.ticksPerSecond) this.caughtUp = true
  }

  /**
   * A page that joined mid-run still has the backlog to play (question 35). The client hands a newcomer the whole run
   * so far at once, before its first tick plays, so this is true from the start of a late join until the page is
   * within `SLACK_SECONDS` of the player. While it is, a game steps its sim only, drawing nothing and playing no
   * sound, behind a "Tuning in" card, and cuts in when it goes false. A run watched from its start never sets it, and
   * once caught up a later lag plays on screen at `speed`, as before. Make a new `FeedPace` for each run.
   */
  get catchingUp(): boolean {
    return !this.caughtUp && this.held > SLACK_SECONDS * this.ticksPerSecond
  }

  close(how: FeedEnd): void {
    this.closed = how
  }

  /** Ticks received and not yet played. */
  get buffered(): number {
    return this.held
  }

  /** The player is gone and every tick of theirs has played: the autopilot has the run. */
  get handedOver(): boolean {
    return this.closed === 'dropped' && this.held === 0
  }

  /** The run finished by itself and all of it has played. */
  get finished(): boolean {
    return this.closed === 'ended' && this.held === 0
  }

  /** How fast to play, to stay close behind the player. */
  get speed(): number {
    if (this.held <= SLACK_SECONDS * this.ticksPerSecond) return 1
    return Math.min(MAX_SPEED, Math.max(2, Math.round(this.held / this.ticksPerSecond)))
  }

  /** A tick can play now. After running dry it waits to refill, or every late packet is a stall. */
  ready(): boolean {
    if (this.handedOver) return true
    if (this.held === 0) {
      this.filling = this.closed === null
      return false
    }
    const hold = HOLD_SECONDS * this.ticksPerSecond
    if (this.filling && this.closed === null && this.held < hold) return false
    this.filling = false
    return true
  }
}

/** Matched marks are told to a station in batches, so a healthy show costs next to nothing. */
const MARKS_PER_REPORT = 32

/** Holds a watcher's sim against the player's marks. One miss means the wrong run is on screen. */
export class MarkBook {
  private readonly due = new Map<number, readonly number[]>()
  private untold = 0
  matched = 0
  missed = 0

  /** `watchChannel` has already dropped anything that is not a mark. This is the same check, for a game's own path. */
  expect(mark: Mark): void {
    if (!Number.isInteger(mark?.tick) || !Array.isArray(mark.values)) return
    this.due.set(mark.tick, mark.values)
  }

  /** The sim has just reached `tick`, in this state. */
  check(tick: number, values: readonly number[]): void {
    const want = this.due.get(tick)
    if (!want) return
    this.due.delete(tick)
    const same = want.length === values.length && want.every((v, i) => v === values[i])
    if (same) {
      this.matched += 1
      this.untold += 1
    } else {
      this.missed += 1
    }
    if (!same || this.untold >= MARKS_PER_REPORT) {
      reportMarks(this.untold, same ? 0 : 1)
      this.untold = 0
    }
  }
}

/** What a page on a station reports to it. Harmless with no station around it. */
export type AirState = 'live' | 'autopilot' | 'waiting' | 'break-over'

/**
 * Sound on a station. A browser starts no sound in a page until someone clicks it, and a game the station opens in a
 * new frame has had no click of its own, so a viewer would click again at every change of show. Once the viewer has
 * clicked the station, it tells each game it frames, and `start` runs as if the viewer had clicked the game. Chrome
 * lets a frame with `allow="autoplay"` start sound once the page around it has had a click. Only the page's own parent
 * is heard; who may frame a game at all is its `frame-ancestors`.
 */
export function onStationSound(start: () => void): void {
  if (typeof window === 'undefined' || !window.parent || window.parent === window) return
  window.addEventListener('message', (e: MessageEvent | undefined) => {
    // A stand-in window in a game's tests can call this with no event at all.
    if (!e || e.source !== window.parent) return
    const m = e.data as { megafeed?: unknown; sound?: unknown } | null
    if (m?.megafeed === 1 && m.sound === 'on') start()
  })
}

/** What a station sends a game it frames, once its viewer has clicked. */
export const SOUND_ON = { megafeed: 1, sound: 'on' } as const

/**
 * What a station sends the game it frames when it cuts to it (D87): from the lineup card after a break, or at once for
 * the first show a fresh station opens. The station sends it again a second and three seconds on, for a game still
 * setting up.
 */
export const CUT_TO_SHOW = { megafeed: 1, cut: 'show' } as const

/**
 * What a station sends a game it has loaded ahead, in a hidden frame during the break (megafeed D141): the cut is
 * coming, so wait for it. Sent every few seconds until the cut. Each one starts `onStationCut`'s limit again, so a
 * house loaded early never starts its first run behind the break.
 */
export const STAND_BY = { megafeed: 1, cut: 'wait' } as const

/**
 * A page's answer to `STAND_BY`: it holds for the cut. A station keeps a house's page it loaded ahead only once it has
 * heard this, since a game with an older copy of this file would start its run after 30 s, behind the break.
 */
export const STANDING_BY = { megafeed: 1, standing: 'by' } as const

/**
 * Calls `go` once, when the game is on screen: when the page's own parent posts `CUT_TO_SHOW`, after `limitMs` if it
 * never does, or at once on a page that is not framed. The house holds its first run's start, and with it the show's
 * title sequence, on this, so the sequence plays in front of every viewer and not behind the lineup card. Viewers'
 * pages follow the house's run and need nothing. Only the page's own parent is heard, as with `onStationSound`.
 * A `STAND_BY` from it starts the limit again and is answered with `STANDING_BY`.
 */
export function onStationCut(go: () => void, limitMs = 30_000): void {
  if (typeof window === 'undefined' || !window.parent || window.parent === window) {
    go()
    return
  }
  let done = false
  const heard = (e: MessageEvent | undefined): void => {
    // A stand-in window in a game's tests can call this with no event at all.
    if (!e || e.source !== window.parent) return
    const m = e.data as { megafeed?: unknown; cut?: unknown } | null
    if (m?.megafeed !== 1 || done) return
    if (m.cut === 'show') once()
    else if (m.cut === 'wait') {
      clearTimeout(timer)
      timer = setTimeout(() => once(), limitMs)
      window.parent.postMessage(STANDING_BY, '*')
    }
  }
  let timer = setTimeout(() => once(), limitMs)
  const once = (): void => {
    if (done) return
    done = true
    clearTimeout(timer)
    window.removeEventListener?.('message', heard)
    go()
  }
  window.addEventListener('message', heard)
}

export function reportAir(game: string, state: AirState): void {
  if (window.parent !== window) window.parent.postMessage({ megafeed: 1, game, state }, '*')
}

/**
 * How often a part's word is said again while it is on (megafeed D156). The station takes each word as a lease of 15 s,
 * so a page that crashes or closes mid-part stops holding the channel by itself.
 */
export const PART_EVERY_MS = 5_000

/**
 * Tells the station whether a part of the show is on (megafeed D156): a race, an act, a chapter, whatever the game
 * calls the piece a turn may end after. While one is on, the station holds a change of show, up to a cap, so a serial's
 * turn ends where a part ends and never partway through one. Every page reports it, the house's and each viewer's as it
 * plays the house's run, and the house's station passes the house's word on to every other station. Harmless with no
 * station around it.
 */
export function reportPart(game: string, on: boolean): void {
  if (typeof window === 'undefined' || window.parent === window) return
  window.parent.postMessage({ megafeed: 1, game, part: on ? 'on' : 'over' }, '*')
}

/** A part's word, said again every `PART_EVERY_MS` while it is on. */
export interface PartSignal {
  /** A part has begun. Saying it again while on does nothing. */
  begin(): void
  /** The part is over. Saying it again while over does nothing. */
  end(): void
  readonly on: boolean
}

export function partSignal(
  game: string,
  every = PART_EVERY_MS,
  say: (on: boolean) => void = (on) => reportPart(game, on),
): PartSignal {
  let timer: ReturnType<typeof setInterval> | null = null
  return {
    begin() {
      if (timer !== null) return
      say(true)
      timer = setInterval(() => say(true), every)
    },
    end() {
      if (timer === null) return
      clearInterval(timer)
      timer = null
      say(false)
    },
    get on() {
      return timer !== null
    },
  }
}

/**
 * Calls `asked` each time the station puts up the show's credits (`CREDITS_ASKED`, megafeed D156): the turn is ending, so
 * a serial's house begins no new part under them. Only the page's own parent is heard, as with `onStationSound`.
 */
export function onStationCredits(asked: () => void): void {
  if (typeof window === 'undefined' || !window.parent || window.parent === window) return
  window.addEventListener('message', (e: MessageEvent | undefined) => {
    if (!e || e.source !== window.parent) return
    const m = e.data as { megafeed?: unknown; credits?: unknown } | null
    if (m?.megafeed === 1 && m.credits === '?') asked()
  })
}

/**
 * Whether the station's credits are up, for a serial's house to ask before it begins a part (megafeed D156): true for
 * `forMs` after each `CREDITS_ASKED`. A station can take its credits down again with the show still on (the clock moved
 * back), and then no cut comes, so the house carries on once `forMs` has gone. `now` is for tests.
 */
export function creditsUp(forMs = 60_000, now: () => number = Date.now): () => boolean {
  let askedAt = Number.NEGATIVE_INFINITY
  onStationCredits(() => {
    askedAt = now()
  })
  return () => now() - askedAt < forMs
}

/** Marks since the last report, for a station: nothing else sees a miss outside dev. */
function reportMarks(matched: number, missed: number): void {
  if (typeof window === 'undefined' || window.parent === window) return
  window.parent.postMessage({ megafeed: 1, marks: { matched, missed } }, '*')
}

/** The network's name, as a player reads it on their own page (megafeed D32, D34, D94, D100). */
export const NETWORK_NAME = 'BOTNET.TV'

export interface GoingLiveOptions {
  /** The show's name, as the lineup has it. */
  show: string
  /** How long the countdown runs, in seconds. The ticket allows 60 from the call to the first frame. */
  seconds?: number
  /** The player's name on air, if the game knows it. Written as text, never as HTML. */
  name?: string
  /** Where the card and the tally go. The page's body by default. */
  parent?: HTMLElement
  /** The network's name. */
  network?: string
  /** For tests: the clock. */
  now?: () => number
}

/** A called player's page, from the countdown to the end of their run. */
export interface OnAir {
  /** Settles when the countdown has run. The game sends its `start` then, not before. */
  readonly ready: Promise<void>
  /** On air: the countdown has run and nothing has said otherwise. */
  readonly live: boolean
  /** The run is over or the air is lost: the tally goes grey and says why, and stays, so the player knows. */
  off(why: string): void
  /** Takes the card and the tally off the page. */
  remove(): void
}

const ONAIR_CSS = `
.otv-onair{position:fixed;inset:0;pointer-events:none;z-index:2147483000;font:700 16px/1.2 system-ui,sans-serif;color:#fff}
.otv-onair *{box-sizing:border-box}
.otv-onair .otv-edge{position:absolute;inset:0;box-shadow:inset 0 0 0 4px #ff2a3d,inset 0 0 24px rgba(255,42,61,.45);opacity:0;transition:opacity .4s}
.otv-onair.otv-live .otv-edge{opacity:1}
.otv-onair .otv-tally{position:absolute;top:10px;left:50%;transform:translate(-50%,-160%);display:flex;align-items:center;gap:10px;padding:7px 14px 7px 12px;border-radius:999px;background:#d0102a;box-shadow:0 4px 18px rgba(0,0,0,.45);transition:transform .45s cubic-bezier(.16,1,.3,1),background .3s;white-space:nowrap}
.otv-onair.otv-live .otv-tally,.otv-onair.otv-off .otv-tally{transform:translate(-50%,0)}
.otv-onair .otv-dot{width:12px;height:12px;border-radius:50%;background:#fff;animation:otv-pulse 1.2s ease-in-out infinite}
.otv-onair .otv-word{font-size:18px;letter-spacing:.14em;text-transform:uppercase}
.otv-onair .otv-sub{font-size:12px;font-weight:600;opacity:.9}
.otv-onair .otv-time{font-variant-numeric:tabular-nums;font-size:14px;padding-left:10px;border-left:1px solid rgba(255,255,255,.5)}
.otv-onair.otv-off .otv-tally{background:#3a3a44}
.otv-onair.otv-off .otv-dot{animation:none;background:#8a8a96}
.otv-onair.otv-off .otv-edge{opacity:0}
.otv-onair .otv-card{position:absolute;inset:0;display:grid;place-content:center;justify-items:center;gap:14px;text-align:center;padding:24px;background:rgba(8,4,12,.82);transition:opacity .5s}
.otv-onair .otv-card.otv-gone{opacity:0}
.otv-onair .otv-kicker{color:#ff4d5e;letter-spacing:.2em;text-transform:uppercase;font-size:14px;margin:0}
.otv-onair .otv-head{font-size:clamp(26px,5vw,52px);font-weight:800;margin:0}
.otv-onair .otv-show{font-size:clamp(16px,2.4vw,24px);font-weight:600;opacity:.9;margin:0}
.otv-onair .otv-count{font-size:clamp(90px,22vw,220px);font-weight:900;line-height:1;color:#ff2a3d;text-shadow:0 0 40px rgba(255,42,61,.55);font-variant-numeric:tabular-nums}
.otv-onair .otv-count.otv-hit{color:#fff;background:#d0102a;padding:.05em .3em;border-radius:.12em;font-size:clamp(60px,14vw,150px);letter-spacing:.08em;text-transform:uppercase;text-shadow:none}
.otv-onair .otv-note{max-width:34em;font-size:14px;font-weight:500;opacity:.8;margin:0}
@keyframes otv-pulse{50%{opacity:.25}}
@media (prefers-reduced-motion:reduce){.otv-onair .otv-dot{animation:none}.otv-onair .otv-tally,.otv-onair .otv-card{transition:none}}
`

function onAirEl(tag: string, className: string, text = ''): HTMLElement {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

/** Minutes and seconds on air. */
export function onAirTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * The player's own page, as they go on air: a countdown card that says what is about to happen, then a tally that
 * stays up for the whole run (a red edge and an "On air" light with the time), so a player can never forget that
 * every viewer is watching. It takes no input: all of it is `pointer-events: none`. A game holds its `start` until
 * `ready`, puts its own flavour on top if it wants (a host's line, a name on the HUD), and calls `off` when the run
 * ends or the sender says the air is lost (`ChannelSender.onLost`). Only a player's page shows it, never a watcher's.
 */
export function goLive(options: GoingLiveOptions): OnAir {
  const now = options.now ?? (() => performance.now())
  const network = options.network ?? NETWORK_NAME
  const seconds = Math.max(0, Math.round(options.seconds ?? 5))
  const root = onAirEl('div', 'otv-onair')
  root.setAttribute('aria-live', 'polite')
  const style = document.createElement('style')
  style.textContent = ONAIR_CSS
  const tally = onAirEl('div', 'otv-tally')
  const word = onAirEl('span', 'otv-word', 'On air')
  const sub = onAirEl('span', 'otv-sub', `${network} · ${options.show}`)
  const time = onAirEl('span', 'otv-time', '0:00')
  const words = onAirEl('span', '')
  words.style.display = 'grid'
  words.append(word, sub)
  tally.append(onAirEl('span', 'otv-dot'), words, time)
  root.append(style, onAirEl('div', 'otv-edge'), tally)
  ;(options.parent ?? document.body ?? document.documentElement).append(root)

  let live = false
  let off = false
  let since = 0
  let clock: ReturnType<typeof setInterval> | null = null
  const goOn = (): void => {
    if (off) return
    live = true
    since = now()
    root.classList.add('otv-live')
    clock = setInterval(() => {
      time.textContent = onAirTime(now() - since)
    }, 500)
  }

  const ready = new Promise<void>((resolve) => {
    if (seconds === 0) {
      goOn()
      resolve()
      return
    }
    const card = onAirEl('div', 'otv-card')
    const count = onAirEl('div', 'otv-count', String(seconds))
    const who = options.name ? `${options.name}, you are` : 'You are'
    card.append(
      onAirEl('p', 'otv-kicker', 'Stand by'),
      onAirEl('p', 'otv-head', `${who} about to go live`),
      onAirEl('p', 'otv-show', `${options.show} on ${network}`),
      count,
      onAirEl(
        'p',
        'otv-note',
        'Every viewer sees your run from the first second. There is no pause: after 15 seconds with no play, the show takes the run back.',
      ),
    )
    root.append(card)
    let left = seconds
    const step = setInterval(() => {
      left -= 1
      if (left > 0) {
        count.textContent = String(left)
        return
      }
      clearInterval(step)
      count.textContent = 'On air'
      count.classList.add('otv-hit')
      goOn()
      resolve()
      setTimeout(() => card.classList.add('otv-gone'), 700)
      setTimeout(() => card.remove(), 1300)
    }, 1000)
  })

  return {
    ready,
    get live() {
      return live && !off
    },
    off(why: string) {
      if (off) return
      off = true
      if (clock) clearInterval(clock)
      root.classList.remove('otv-live')
      root.classList.add('otv-off')
      word.textContent = 'Off air'
      sub.textContent = why.slice(0, 80)
    },
    remove() {
      if (clock) clearInterval(clock)
      root.remove()
    },
  }
}

/*
 * A show's furniture on a station (megafeed D87, docs/SHOWS.md): the credits at the end of the show. The game says
 * what, and the station rolls them, so every show looks the same and no game draws the network's parts. They are text
 * and numbers, never HTML. The network's ads air only between shows (D93): a game never holds its run for one.
 */

/** A line of the cast: "Starring", "Rocket Hopeful 23". */
export interface CastLine {
  role: string
  name: string
}

/** One of the end-of-show awards, as Left 4 Dead 2's credits give them: "Most crashes", "The AI", "14". */
export interface Award {
  title: string
  name: string
  value?: string
}

/** A number for the whole show: "Laps run", "37". */
export interface Stat {
  label: string
  value: string
}

/**
 * What a game rolls at the end of its show. Everything is the show's turn as every viewer saw it: build it from the
 * runs themselves, so a page that joined late rolls the same credits as one that watched from the start (the house can
 * carry the turn's tally so far in each run's start). `next` is the "Next time on..." teaser, a line or two the
 * station picks one of.
 */
export interface Credits {
  cast: CastLine[]
  awards: Award[]
  stats: Stat[]
  next: string[]
  /**
   * Headlines for the network's news desk (D129): what happened on the show this turn, a line each, written ahead in the
   * game and filled from its runs ("Customs seized a toaster that does not phone home"). Optional.
   */
  news?: string[]
  /** A serial's story so far, a line each, for the desk's "Previously on..." (D129). Optional. */
  previously?: string[]
  /**
   * The game rolled its own credits on screen (megafeed D315): the station rolls none, leaves the game's picture up, and
   * goes to the break at the change of show. Its lists may be empty; any news still reaches the desk. Optional.
   */
  rolled?: true
}

/** The most of each a station shows, and the longest line. */
export const CREDIT_LIMITS = {
  cast: 12,
  awards: 8,
  stats: 8,
  next: 4,
  news: 3,
  previously: 3,
  text: 48,
  line: 120,
} as const

function textOf(value: unknown, most: number): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this takes out.
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? text.slice(0, most) : null
}

function listOf<T>(
  value: unknown,
  most: number,
  read: (item: Record<string, unknown>) => T | null,
): T[] {
  if (!Array.isArray(value)) return []
  const out: T[] = []
  for (const item of value) {
    if (out.length >= most) break
    if (!item || typeof item !== 'object') continue
    const one = read(item as Record<string, unknown>)
    if (one) out.push(one)
  }
  return out
}

/**
 * Credits from a stranger's message, checked: only strings and numbers, trimmed, and only so many of each. Null when
 * there is nothing to roll. A station reads a game's credits only through this, and writes them as text.
 */
export function creditsOf(data: unknown): Credits | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  const L = CREDIT_LIMITS
  const cast = listOf(d.cast, L.cast, (i) => {
    const role = textOf(i.role, L.text)
    const name = textOf(i.name, L.text)
    return role && name ? { role, name } : null
  })
  const awards = listOf(d.awards, L.awards, (i) => {
    const title = textOf(i.title, L.text)
    const name = textOf(i.name, L.text)
    if (!title || !name) return null
    const value = textOf(i.value, L.text)
    return value ? { title, name, value } : { title, name }
  })
  const stats = listOf(d.stats, L.stats, (i) => {
    const label = textOf(i.label, L.text)
    const value = textOf(i.value, L.text)
    return label && value ? { label, value } : null
  })
  const lines = (value: unknown, most: number): string[] =>
    Array.isArray(value)
      ? value
          .map((n) => textOf(n, L.line))
          .filter((n): n is string => n !== null)
          .slice(0, most)
      : []
  const next = lines(d.next, L.next)
  const news = lines(d.news, L.news)
  const previously = lines(d.previously, L.previously)
  const parts = cast.length + awards.length + stats.length + next.length
  // Credits the game rolled itself are an answer even with nothing in them (D315).
  const rolled = d.rolled === true
  if (parts + news.length + previously.length === 0 && !rolled) return null
  return {
    cast,
    awards,
    stats,
    next,
    ...(news.length > 0 ? { news } : {}),
    ...(previously.length > 0 ? { previously } : {}),
    ...(rolled ? { rolled: true as const } : {}),
  }
}

/** What a station sends the game on air when its credits are about to roll. */
export const CREDITS_ASKED = { megafeed: 1, credits: '?' } as const

/**
 * Answers a station's ask for the credits. `build` runs when asked, so it rolls what the show has done by then. Only the
 * page's own parent is heard, as with `onStationSound`.
 */
export function answerCredits(game: string, build: () => Credits | null): void {
  if (typeof window === 'undefined' || !window.parent || window.parent === window) return
  window.addEventListener('message', (e: MessageEvent | undefined) => {
    if (!e || e.source !== window.parent) return
    const m = e.data as { megafeed?: unknown; credits?: unknown } | null
    if (m?.megafeed !== 1 || m.credits !== '?') return
    const credits = creditsOf(build())
    if (credits) window.parent.postMessage({ megafeed: 1, game, credits }, '*')
  })
}
