import { config } from "../config.js";
import { Cached, HttpError, fetchJson, keep } from "./cache.js";
import { canonicalAddress } from "../profile/rules.js";
import type {
  PoolStats,
  UserStats,
  RefineryState,
  RefineryOrder,
  OrderStatus,
  Freshness,
  HitEvent,
  HitTier,
  Leaderboard,
  LeaderboardEntry,
} from "./types.js";

/**
 * Adapter over Parasite Pool's real API (parasite.space).
 *
 * Confirmed endpoints (2026-07):
 *   GET /api/pool-stats                         → hashrate(H/s), lastBlockTime(height),
 *                                                 highestDifficulty("63.3T"), users, workers,
 *                                                 workSinceLastBlock(diff units)
 *   GET /api/pool-stats/historical?period&interval → [{timestamp, hashrate15m/1hr/6hr/1d/7d, ...}]
 *   GET /api/highest-diff?limit=25              → [{block_height, top_diff_address(masked),
 *                                                 difficulty, block_timestamp}]
 *   GET /api/leaderboard?type=difficulty|loyalty&limit&round=current
 *   GET /api/rounds/<height|current>?type=work|difficulty|participation&limit
 *                                               → a round's miners (masked), max 999, no private ones
 *   GET /api/user/<addr>/rounds?limit           → that miner's work + exact ranks per round (403 = private)
 *   GET /api/refinery/orders?address&kind=bucket&limit&cursor
 *                                               → Refinery orders ever placed, newest first (FULL
 *                                                 addresses), max 500 a call; cursor = "ids below this"
 *   GET /api/user/<addr> , /api/account/<addr>  → per-address stats
 *   GET /api/highest-diff?address=<addr>&type=user-diffs&limit → that address's diffs
 * Network difficulty + BTC price come from mempool.space (see mempool.ts); the
 * hashprice is computed from difficulty + block subsidy (see math/hashprice.ts).
 */

const H_PER_PH = 1e15;
const poolCache = new Cached<PoolStats>();
const refineryCache = new Cached<RefineryState>();
const leaderboardCache = new Cached<Leaderboard>();
const historicalCache = new Cached<HistoricalRow[]>(5 * 60 * 1000);

function base(): string {
  return config.parasite.baseUrl.replace(/\/$/, "");
}

/** Parse Parasite diff strings like "63.3T", "554G", "309M" → numeric diff. */
export function parseDiffStr(s: string | number): number {
  if (typeof s === "number") return s;
  const m = /^([\d.]+)\s*([KMGTPE]?)/i.exec(s.trim());
  if (!m) return Number(s) || 0;
  const n = Number(m[1]);
  const mult: Record<string, number> = { "": 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };
  return n * (mult[(m[2] || "").toUpperCase()] ?? 1);
}

function tierFor(difficulty: number): HitTier {
  if (difficulty >= 21e12) return "21T";
  if (difficulty >= 10e12) return "10T";
  return "sub";
}

// ── pool stats ───────────────────────────────────────────────────────────────

interface HistoricalRow {
  timestamp: number;
  hashrate15m?: number;
}

async function getHistorical(): Promise<HistoricalRow[]> {
  const cached = historicalCache.get();
  if (cached && !historicalCache.freshness().stale) return cached;
  try {
    const rows = await fetchJson<HistoricalRow[]>(
      `${base()}/api/pool-stats/historical?period=30d&interval=30m`,
    );
    historicalCache.set(rows);
    return rows;
  } catch {
    return cached ?? [];
  }
}

/** Mean of hashrate15m (H/s → PH/s) over the last `days` of historical rows. */
function avgOverDays(rows: HistoricalRow[], days: number): number {
  if (rows.length === 0) return 0;
  const latest = rows[rows.length - 1]!.timestamp;
  const cutoff = latest - days * 86_400;
  const vals = rows.filter((r) => r.timestamp >= cutoff && r.hashrate15m).map((r) => r.hashrate15m!);
  if (vals.length === 0) return 0;
  return vals.reduce((a, b) => a + b, 0) / vals.length / H_PER_PH;
}

async function mapPoolStats(raw: Record<string, any>): Promise<PoolStats> {
  const rows = await getHistorical();
  return {
    poolHashratePhs: Number(raw.hashrate ?? 0) / H_PER_PH,
    avg1dPhs: avgOverDays(rows, 1),
    avg6dPhs: avgOverDays(rows, 6),
    avg9dPhs: avgOverDays(rows, 9),
    lastFoundHeight: parseInt(String(raw.lastBlockTime ?? raw.lastBlock ?? 0), 10),
    highestDiffSinceBlock: parseDiffStr(raw.highestDifficulty ?? 0),
    networkDifficulty: 0, // filled from mempool in the overview service
    users: Number(raw.users ?? 0),
    workers: Number(raw.workers ?? 0),
    btcPriceUsd: 0, // filled from mempool in the overview service
    hashpriceSatsPerPhd: 0, // computed from difficulty in the overview service
    workSinceLastBlockDiff: Number(raw.workSinceLastBlock ?? 0),
  };
}

export async function getPoolStats(): Promise<PoolStats> {
  try {
    const raw = await fetchJson<Record<string, any>>(`${base()}/api/pool-stats`);
    const s = await mapPoolStats(raw);
    poolCache.set(s);
    return s;
  } catch (err) {
    poolCache.markFailure();
    const last = poolCache.get();
    if (last) return last;
    throw err;
  }
}

// ── pool stats time series (for the /history per-chart timeframe toggles) ──────

export type PoolWindow = "1h" | "4h" | "1d" | "1w";

export interface SeriesPoint {
  t: number; // unix ms
  v: number;
}

export interface PoolSeries {
  hashrate: SeriesPoint[]; // PH/s
  users: SeriesPoint[];
  workers: SeriesPoint[];
}

/** Full historical row (all fields we chart). hashrateXX are H/s. */
interface HistoricalRowFull {
  timestamp: number; // unix SECONDS
  users?: number;
  workers?: number;
  hashrate15m?: number;
}

/**
 * Historical hashrate / users / workers over a selectable window.
 *   1H → last 12 pts of period=1d&interval=5m   (5-min resolution)
 *   4H → last 48 pts of period=1d&interval=5m
 *   1D → all 288 pts of period=1d&interval=5m
 *   1W → period=7d&interval=1h                   (168 hourly pts)
 * Hashrate uses hashrate15m (H/s → PH/s). Timestamps seconds → ms.
 */
export async function getPoolStatsSeries(window: PoolWindow): Promise<PoolSeries> {
  const isWeek = window === "1w";
  const period = isWeek ? "7d" : "1d";
  const interval = isWeek ? "1h" : "5m";
  let rows = await fetchJson<HistoricalRowFull[]>(
    `${base()}/api/pool-stats/historical?period=${period}&interval=${interval}`,
  );
  if (!Array.isArray(rows)) rows = [];

  const tail = window === "1h" ? 12 : window === "4h" ? 48 : 0;
  if (tail > 0 && rows.length > tail) rows = rows.slice(-tail);

  const map = (sel: (r: HistoricalRowFull) => number | undefined): SeriesPoint[] =>
    rows
      .filter((r) => r && r.timestamp)
      .map((r) => ({ t: r.timestamp * 1000, v: Number(sel(r) ?? 0) }));

  return {
    hashrate: map((r) => (r.hashrate15m !== undefined ? r.hashrate15m / H_PER_PH : undefined)),
    users: map((r) => r.users),
    workers: map((r) => r.workers),
  };
}

// ── hits (highest-diff feed) ──────────────────────────────────────────────────

interface HighestDiffRow {
  block_height: number;
  top_diff_address: string;
  difficulty: number;
  block_timestamp: number;
}

export async function getRecentHits(_sinceMs?: number): Promise<HitEvent[]> {
  // The upstream feed returns the latest highest-diff shares; it isn't range
  // filtered, so _sinceMs is accepted for call-site compatibility but unused.
  try {
    const rows = await fetchJson<HighestDiffRow[]>(`${base()}/api/highest-diff?limit=50`);
    return (Array.isArray(rows) ? rows : []).map((r) => ({
      id: `blk_${r.block_height}`,
      ts: r.block_timestamp * 1000,
      address: r.top_diff_address ?? "unknown",
      difficulty: Number(r.difficulty ?? 0),
      tier: tierFor(Number(r.difficulty ?? 0)),
      orderId: null,
      worker: null,
    }));
  } catch {
    return [];
  }
}

/** Top Parasite diff share per bitcoin block height (address is masked upstream). */
export interface TopDiff {
  address: string;
  difficulty: number;
}

export async function getTopDiffByBlock(limit = 50): Promise<Map<number, TopDiff>> {
  const map = new Map<number, TopDiff>();
  try {
    const rows = await fetchJson<HighestDiffRow[]>(`${base()}/api/highest-diff?limit=${limit}`);
    for (const r of Array.isArray(rows) ? rows : []) {
      const h = Number(r.block_height);
      if (!h) continue;
      map.set(h, { address: r.top_diff_address ?? "", difficulty: Number(r.difficulty ?? 0) });
    }
  } catch {
    /* leave map empty — strip just omits the top-diff line */
  }
  return map;
}

// ── leaderboard ───────────────────────────────────────────────────────────────

interface LbRow {
  id: number;
  address: string;
  diff?: number;
  total_blocks?: number;
  blocks?: number;
}

function mapLbEntry(r: LbRow): LeaderboardEntry {
  return {
    rank: r.id,
    address: r.address,
    bestDiff: r.diff !== undefined ? Number(r.diff) : undefined,
    blocks: Number(r.total_blocks ?? r.blocks ?? 0) || undefined,
  };
}

/**
 * All-time top-difficulty leaderboard (NO round filter) — masked addresses with
 * each miner's best-ever share difficulty and blocks participated. The entries
 * ≥10T are exactly the Bravocado ("cado") winners.
 */
export async function getAllTimeTopDifficulty(limit = 100): Promise<LeaderboardEntry[]> {
  try {
    const rows = await fetchJson<LbRow[]>(`${base()}/api/leaderboard?type=difficulty&limit=${limit}`);
    return (Array.isArray(rows) ? rows : []).map(mapLbEntry);
  } catch {
    return [];
  }
}

export async function getLeaderboard(): Promise<Leaderboard> {
  try {
    const [diff, loyalty] = await Promise.all([
      fetchJson<LbRow[]>(`${base()}/api/leaderboard?type=difficulty&limit=100&round=current`),
      fetchJson<LbRow[]>(`${base()}/api/leaderboard?type=loyalty&limit=25&round=current`),
    ]);
    const lb = {
      difficulty: (diff ?? []).map(mapLbEntry),
      loyalty: (loyalty ?? []).map(mapLbEntry),
    };
    leaderboardCache.set(lb);
    return lb;
  } catch {
    return leaderboardCache.get() ?? { difficulty: [], loyalty: [] };
  }
}

// ── Refinery orders (/api/refinery/orders) ───────────────────────────────────

interface RouterOrder {
  id: number;
  status: string;
  username: string; // "<address>.refinery", or a worker name the buyer picked
  requested_hash_days: number | null;
  hashrate: number; // H/s
  delivered_hash_days: number;
  best_share: number | null;
}

/** Parasite's statuses → ours. */
const ORDER_STATUS: Record<string, OrderStatus> = {
  pending: "pending",
  in_mempool: "pending",
  active: "active",
  fulfilled: "fulfilled",
  expired: "expired",
  cancelled: "cancelled",
  disconnected: "cancelled",
};
/** Still going, so what we last read of it may be out of date. */
const isOpen = (o: RouterOrder): boolean => !["fulfilled", "expired", "cancelled", "disconnected"].includes(o.status);

/** The bc1… address is everything before the first "." in the username. */
export function addressFromRouterUsername(username: string): string {
  const u = username || "";
  const dot = u.indexOf(".");
  return dot === -1 ? u : u.slice(0, dot);
}

/**
 * Delivery route from the username suffix. We only label "Refinery" when we're
 * certain the order came through parasite.space's Refinery (the ".refinery"
 * suffix). Anything else (other rental proxies, KMH, direct) is unknowable from
 * public data, so it's "UNKNOWN".
 */
export function providerFromRouterUsername(username: string): string {
  const u = username || "";
  const dot = u.indexOf(".");
  if (dot === -1) return "UNKNOWN";
  return u.slice(dot + 1).toLowerCase() === "refinery" ? "Refinery" : "UNKNOWN";
}

/** An order and the wallet it mines for, by full address. */
export type WalletOrder = RefineryOrder & { address: string };

function mapRouterOrder(o: RouterOrder): WalletOrder {
  const requested = Number(o.requested_hash_days ?? 0);
  const delivered = Number(o.delivered_hash_days ?? 0);
  const progress = requested > 0 ? Math.min(100, (delivered / requested) * 100) : 0;
  return {
    id: String(o.id),
    status: ORDER_STATUS[o.status] ?? "pending",
    requestedPhd: requested / H_PER_PH,
    deliveredPhd: delivered / H_PER_PH,
    hashratePhs: Number(o.hashrate ?? 0) / H_PER_PH,
    bestShare: Number(o.best_share ?? 0),
    progressPercent: Math.round(progress),
    provider: providerFromRouterUsername(o.username),
    address: addressFromRouterUsername(o.username),
  };
}

/** The most orders Parasite gives per call. */
const ORDERS_PAGE = 500;
const ORDERS_WAIT_MS = 5_000;

/**
 * Up to 500 orders, newest first: the ones with an id below `before`, and only
 * `address`'s when given. "bucket" is what people rent; the few others are the
 * pool's own, with no size and no buyer.
 */
async function ordersPage(before?: number, address?: string): Promise<RouterOrder[]> {
  const rows = await fetchJson<RouterOrder[]>(
    `${base()}/api/refinery/orders?kind=bucket&limit=${ORDERS_PAGE}` +
      (before === undefined ? "" : `&cursor=${before}`) +
      (address === undefined ? "" : `&address=${encodeURIComponent(address)}`),
    ORDERS_WAIT_MS,
  );
  if (!Array.isArray(rows)) throw new Error("refinery orders: not a list");
  return rows;
}

/**
 * Reads every order ever placed, newest first. There are thousands, but a
 * finished one never changes: after the first read, only the newest page is read
 * again, and further back only while an order there was still open.
 */
export function orderBookReader(): () => Promise<WalletOrder[]> {
  const book = new Map<number, RouterOrder>();
  return async () => {
    let latest = 0;
    let oldestOpen = Infinity;
    for (const o of book.values()) {
      latest = Math.max(latest, o.id);
      if (isOpen(o)) oldestOpen = Math.min(oldestOpen, o.id);
    }
    const from = Math.min(latest, oldestOpen); // nothing read yet: 0, all the way back
    const newest = await ordersPage();
    // A page is 500 orders, so it covers at least the 500 ids below its cursor.
    const cursors: number[] = [];
    if (newest.length === ORDERS_PAGE) for (let c = newest.at(-1)!.id; c > from; c -= ORDERS_PAGE) cursors.push(c);
    const older = await Promise.all(cursors.map((c) => ordersPage(c)));
    for (const o of [...older.flat(), ...newest]) book.set(o.id, o);
    return [...book.values()].sort((a, b) => b.id - a.id).map(mapRouterOrder);
  };
}

/** One read for everything on a page that needs it: links, names, Order Books. */
const orderBook = keep(orderBookReader(), 30_000);

/** Every Refinery order with its wallet, newest first. Empty when Parasite won't say. */
export function getRouterOrders(): Promise<WalletOrder[]> {
  return orderBook("all").catch((err: Error) => {
    console.error("[refinery orders]", err.message);
    return [];
  });
}

/** Someone's money went into it: not still waiting, and not run out unpaid. */
export const wasPaid = (o: Pick<RefineryOrder, "status">): boolean => o.status !== "pending" && o.status !== "expired";

/** One wallet's Refinery orders, all of them, newest first. */
export async function getWalletOrders(address: string): Promise<RefineryOrder[]> {
  const rows: RouterOrder[] = [];
  let page: RouterOrder[];
  do {
    page = await ordersPage(rows.at(-1)?.id, address);
    rows.push(...page);
  } while (page.length === ORDERS_PAGE);
  return rows.map(mapRouterOrder).map(({ address: _a, ...order }) => order);
}

export async function getRefineryState(): Promise<RefineryState> {
  try {
    const orders = await getRouterOrders();
    const s: RefineryState = { hashpriceSatsPerPhd: 0, orders };
    refineryCache.set(s);
    return s;
  } catch (err) {
    refineryCache.markFailure();
    const last = refineryCache.get();
    if (last) return last;
    throw err;
  }
}

// ── completed rounds (found blocks) ─────────────────────────────────────────

interface RoundRow {
  block_height: number;
  total_work: number;
  winner_username?: string | null;
  coinbase_value?: number | null;
}
export interface CompletedRound {
  height: number;
  /** total pool work banked in that round, in difficulty units. */
  totalWorkDiff: number;
  /** the winning miner's username (may carry a masked address), if reported. */
  winner: string | null;
}

/**
 * Recently completed pot cycles from `/api/rounds` — each a found block with the
 * round's total work. Only ~6 rounds are returned, but that's enough to backfill
 * the Pool page's luck index / pot-length / hall of fame with real history
 * (Parahawk then extends it as it observes new blocks). Skips the in-progress
 * round (block_height 0).
 */
export async function getRounds(): Promise<CompletedRound[]> {
  try {
    const rows = await fetchJson<RoundRow[]>(`${base()}/api/rounds?limit=100`);
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => Number(r.block_height) > 0 && Number(r.total_work) > 0)
      .map((r) => ({
        height: Number(r.block_height),
        totalWorkDiff: Number(r.total_work),
        winner: r.winner_username ?? null,
      }));
  } catch {
    return [];
  }
}

// ── who worked on a round ─────────────────────────────────────────────────────

/** What Parasite can rank a round's miners by. */
export type RoundSort = "work" | "difficulty" | "participation";

/** Parasite lists at most this many miners per round, whatever `limit` asks for. */
export const ROUND_LIST_MAX = 999;

interface RoundMinerRow {
  address?: string;
  total_work?: number;
  top_diff?: number;
  blocks_participated?: number;
}

/** What one miner did in one round. */
export interface RoundWork {
  /** Work done, in difficulty units. */
  workDiff: number;
  /** Best single share. */
  bestDiff: number;
  /** Bitcoin blocks they worked through. */
  blocks: number;
}

export interface RoundMiner extends RoundWork {
  /** Masked by Parasite: "bc1q...l3kv". */
  address: string;
}

const roundWork = (r: RoundMinerRow): RoundWork => ({
  workDiff: Number(r.total_work ?? 0),
  bestDiff: Number(r.top_diff ?? 0),
  blocks: Number(r.blocks_participated ?? 0),
});

/**
 * A round's miners, best first: a found block's height, or "current" for the
 * block being mined now. Private accounts are left out by Parasite. Null while
 * Parasite is still adding up a round that just ended (it answers 202, with no
 * list), so "not ready" never reads as "nobody mined". Throws when it's down.
 */
export async function getRoundMiners(round: number | "current", sort: RoundSort): Promise<RoundMiner[] | null> {
  const rows = await fetchJson<RoundMinerRow[]>(`${base()}/api/rounds/${round}?type=${sort}&limit=${ROUND_LIST_MAX}`);
  if (!Array.isArray(rows)) return null;
  return rows.map((r) => ({ address: String(r.address ?? ""), ...roundWork(r) }));
}

interface MinerRoundRow extends RoundMinerRow {
  block_height?: number;
  rank?: number;
  work_rank?: number;
  blocks_rank?: number;
  total_participants?: number;
  is_winner?: boolean;
}

export interface MinerRounds {
  /** The block being mined now; null when this address hasn't worked on it. Ranks count everyone, private miners too. */
  current: (RoundWork & { workRank: number; diffRank: number; blocksRank: number; participants: number }) | null;
  /** Their work on each block already found (only the ones they worked on), and whether theirs was the winning share. */
  finished: Array<{ height: number; workDiff: number; won: boolean }>;
}

/** Pages show a miner's rounds next to other things, so a slow answer isn't waited for as long as usual. */
const MINER_ROUNDS_WAIT_MS = 5_000;

/** One miner's own rounds, by full address. "private" when they've hidden their account on Parasite. */
export async function getMinerRounds(address: string): Promise<MinerRounds | "private"> {
  try {
    // In capitals (as QR codes have it), Parasite takes a bc1 address for someone who never mined.
    const r = await fetchJson<{ current_round?: MinerRoundRow | null; history?: MinerRoundRow[] }>(
      `${base()}/api/user/${encodeURIComponent(canonicalAddress(address))}/rounds?limit=100`,
      MINER_ROUNDS_WAIT_MS,
    );
    const c = r.current_round;
    return {
      current: c
        ? {
            ...roundWork(c),
            workRank: Number(c.work_rank ?? 0),
            diffRank: Number(c.rank ?? 0),
            blocksRank: Number(c.blocks_rank ?? 0),
            participants: Number(c.total_participants ?? 0),
          }
        : null,
      finished: (r.history ?? []).map((h) => ({ height: Number(h.block_height ?? 0), workDiff: Number(h.total_work ?? 0), won: h.is_winner === true })),
    };
  } catch (err) {
    if (err instanceof HttpError && err.status === 403) return "private";
    throw err;
  }
}

// ── per-address ───────────────────────────────────────────────────────────────

interface UserApi {
  hashrate?: number; // H/s
  workers?: number;
  bestDifficulty?: string | number;
  uptime?: string;
  workerData?: Array<{ name?: string; hashrate?: string | number; bestDifficulty?: string | number }>;
}
interface BadgeType {
  total?: number;
  bucket?: { count?: number };
  unique?: Array<{ blockheight?: number }>;
}
interface AccountApi {
  account?: {
    total_diff?: number;
    ln_address?: string;
    metadata?: {
      block_count?: number;
      badges?: { types?: Record<string, BadgeType> };
    };
  } | null;
}

/**
 * Short-TTL cache for /address lookups. Each getUserStats() call fans out to 4
 * upstream endpoints, so we memoize per-address for a few seconds to stop a
 * refresh/scrape from multiplying that fan-out. TTL is deliberately small so the
 * page still feels live.
 */
const USER_STATS_TTL_MS = 45_000;
const userStatsCache = new Map<string, { v: UserStats; exp: number }>();

export async function getUserStats(address: string): Promise<UserStats> {
  const now = Date.now();
  const cachedUser = userStatsCache.get(address);
  if (cachedUser && cachedUser.exp > now) return cachedUser.v;

  // Confirmed real shapes (parasite.space):
  //   /api/user/<addr>            → hashrate(H/s), workers, bestDifficulty("906G"), workerData[]
  //   /api/account/<addr>         → account.total_diff (Total Work), metadata.block_count
  //   /api/highest-diff?address=… → this address's per-block best shares
  //   /api/refinery/orders?address=… → its Refinery orders
  const encoded = encodeURIComponent(address);
  const [user, account, diffs, orders] = await Promise.all([
    fetchJson<UserApi>(`${base()}/api/user/${encoded}`).catch(() => ({}) as UserApi),
    fetchJson<AccountApi>(`${base()}/api/account/${encoded}`).catch(() => ({}) as AccountApi),
    fetchJson<HighestDiffRow[]>(
      `${base()}/api/highest-diff?address=${encoded}&type=user-diffs&limit=100`,
    ).catch(() => [] as HighestDiffRow[]),
    getWalletOrders(address).catch((err: Error) => {
      console.error("[wallet orders]", err.message);
      return null;
    }),
  ]);

  const diffsMax = (diffs ?? []).reduce((m, d) => Math.max(m, Number(d.difficulty ?? 0)), 0);
  const bestDifficulty = Math.max(parseDiffStr(user.bestDifficulty ?? 0), diffsMax);
  const accountWorkDiff = account.account?.total_diff === undefined ? null : Number(account.account.total_diff);
  const totalWorkDiff = accountWorkDiff || diffsMax;
  const rigs = (user.workerData ?? [])
    .map((w) => ({
      name: String(w.name ?? "?"),
      hashratePhs: Number(w.hashrate ?? 0) / H_PER_PH,
      bestDiff: parseDiffStr(w.bestDifficulty ?? 0),
    }))
    .sort((a, b) => b.hashratePhs - a.hashratePhs);

  const badgeTypes = account.account?.metadata?.badges?.types ?? {};
  const badgeCount = (b: BadgeType | undefined): number =>
    b ? Number(b.total ?? b.bucket?.count ?? 0) || 0 : 0;
  const badgeTotal = (k: string): number | undefined =>
    badgeTypes[k] ? badgeCount(badgeTypes[k]) : undefined;
  const badges: Record<string, number> = {};
  for (const [k, v] of Object.entries(badgeTypes)) {
    const n = badgeCount(v);
    if (n > 0) badges[k] = n;
  }
  const heightsOf = (k: string): number[] =>
    (badgeTypes[k]?.unique ?? []).map((u) => Number(u.blockheight ?? 0)).filter((h) => h > 0).sort((a, b) => b - a);
  // Parasite's block_winner badge `total` over-reports (many wallets carry it);
  // the authoritative signal is the actual solved-block heights it lists under
  // `unique`. Use that count so Block Finder = the blocks a wallet TRULY solved.
  const blockWinnerHeights = heightsOf("block_winner");
  if (blockWinnerHeights.length > 0) badges.block_winner = blockWinnerHeights.length;
  else delete badges.block_winner;
  const diffHistory = (diffs ?? [])
    .map((d) => ({ height: Number(d.block_height ?? 0), diff: Number(d.difficulty ?? 0), ts: Number(d.block_timestamp ?? 0) * 1000 }))
    .filter((d) => d.height > 0)
    .sort((a, b) => b.height - a.height);

  const result: UserStats = {
    address,
    hashratePhs: Number(user.hashrate ?? 0) / H_PER_PH,
    bestDifficulty,
    totalWorkDiff,
    accountWorkDiff,
    orders,
    workers: user.workers,
    rigs,
    blockCount: account.account?.metadata?.block_count,
    uptime: user.uptime,
    cadosWon: badgeTotal("bravocado"),
    blocksFound: blockWinnerHeights.length,
    blocksParticipated: badgeTotal("block"),
    // The badge counts finished orders only, so it just stands in when the orders can't be read.
    refineryOrderCount: orders ? orders.filter(wasPaid).length : badgeTotal("refinery"),
    lnAddress: account.account?.ln_address,
    diffHistory,
    badges,
    blockHeights: heightsOf("block"),
    blockWinnerHeights,
  };
  userStatsCache.set(address, { v: result, exp: now + USER_STATS_TTL_MS });
  return result;
}

// ── freshness ─────────────────────────────────────────────────────────────────

export function poolFreshness(): Freshness {
  return poolCache.freshness();
}
