/**
 * The pool's miners, ranked — the leaderboards on Overview, and where one miner
 * stands on each (owner, 2026-12-28: "i can see my total work i want to know
 * where i rank compared to the others").
 *
 * Three boards cover the block being mined now (everything since the pool's
 * last found block) and are Parasite's own lists. The fourth, all time, adds up
 * every found block's list plus the live one, miner by miner.
 *
 * What the lists leave out, and what that means for a rank:
 *  - Private accounts are never listed, but Parasite does count them in each
 *    miner's own rank. So a miner's rank on the live block is Parasite's exact
 *    number, and can be a little lower than their place in the list.
 *  - A list stops at 999 miners. A miner below that on some block is missing
 *    that block's work from their all-time total here: at most what #999 did.
 *  - All-time ranks are therefore among public miners, and only claimed as
 *    exact when nobody's missing work could change them (allTimeStanding).
 */
import {
  ROUND_LIST_MAX,
  getMinerRounds,
  getPoolStats,
  getRoundMiners,
  type MinerRounds,
  type RoundMiner,
  type RoundSort,
  type RoundWork,
} from "../data/parasite.js";
import type { PoolStats } from "../data/types.js";
import { finishedRounds, type RoundsSnapshot } from "./pool-blocks.js";

export const BOARDS = ["work", "alltime", "diff", "loyalty"] as const;
export type Board = (typeof BOARDS)[number];
/** The boards for the block being mined now. */
export type LiveBoard = Exclude<Board, "alltime">;

const SORT: Record<LiveBoard, RoundSort> = { work: "work", diff: "difficulty", loyalty: "participation" };

/** The number a live board ranks by. */
export const SCORE: Record<LiveBoard, (m: RoundWork) => number> = {
  work: (m) => m.workDiff,
  diff: (m) => m.bestDiff,
  loyalty: (m) => m.blocks,
};

/** The round being mined now, as pool-stats has it. */
export interface LiveRound {
  /** Height of the pool's last found block, or null when unknown. */
  lastFound: number | null;
  /** The whole pool's work since then, in difficulty units. */
  workDiff: number;
}

export const liveRoundOf = (p: Pick<PoolStats, "lastFoundHeight" | "workSinceLastBlockDiff">): LiveRound => ({
  lastFound: p.lastFoundHeight > 0 ? p.lastFoundHeight : null,
  workDiff: p.workSinceLastBlockDiff ?? 0,
});

// ── All time ─────────────────────────────────────────────────────────────────

export interface AllTimeMiner {
  /** Masked by Parasite: "bc1q...l3kv". */
  address: string;
  /** Every listed block added up, in difficulty units. */
  workDiff: number;
  /** The part done on the block being mined now; null when they're not on its list. */
  liveDiff: number | null;
  /** The most work they could have on top: blocks whose list they're not on. */
  unseenMax: number;
}

export interface AllTime {
  /** Most work first. */
  miners: AllTimeMiner[];
  /** Found blocks counted, besides the live one. */
  found: number;
  /** The whole pool's work over the same blocks. */
  poolDiff: number;
  /** Work of the last miner on the live list, when it's full: anyone not on it did less. 0 = everyone's listed. */
  liveCutoff: number;
  /** The same, for the block where the most could be missing. */
  cutoffMax: number;
  /** The most a miner on none of the lists could have done in all. */
  unseenMax: number;
}

/** A full list hides whoever did less than its last miner. A short one hides nobody. */
const cutoffOf = (list: readonly RoundMiner[]): number =>
  list.length >= ROUND_LIST_MAX ? list[list.length - 1]!.workDiff : 0;

/**
 * Adds up each miner's work over the live block and every found one (lists
 * sorted by work). Miners are matched by masked address, all Parasite gives. Two
 * miners who share one show up as the same label twice on a list, and are kept
 * apart by their order there.
 */
export function sumWork(live: readonly RoundMiner[], found: ReadonlyArray<readonly RoundMiner[]>, poolDiff: number): AllTime {
  const lists = [live, ...found];
  const cutoffs = lists.map(cutoffOf);
  const unseenMax = cutoffs.reduce((a, b) => a + b, 0);
  const byMiner = new Map<string, AllTimeMiner>();
  lists.forEach((list, i) => {
    const twins = new Map<string, number>();
    for (const m of list) {
      const twin = twins.get(m.address) ?? 0;
      twins.set(m.address, twin + 1);
      const key = `${m.address}|${twin}`;
      let row = byMiner.get(key);
      if (!row) byMiner.set(key, (row = { address: m.address, workDiff: 0, liveDiff: null, unseenMax }));
      row.workDiff += m.workDiff;
      row.unseenMax -= cutoffs[i]!;
      if (i === 0) row.liveDiff = m.workDiff;
    }
  });
  return {
    miners: [...byMiner.values()].sort((a, b) => b.workDiff - a.workDiff),
    found: found.length,
    poolDiff,
    liveCutoff: cutoffs[0]!,
    cutoffMax: Math.max(...cutoffs),
    unseenMax,
  };
}

// ── Where one miner stands ───────────────────────────────────────────────────

/** Parasite's masking, so a full address can be found on a list. */
export const maskAddress = (a: string): string => `${a.slice(0, 4)}...${a.slice(-4)}`;

export interface Standing {
  score: number;
  /** 1-based place on the public list, or null when they're not on it. */
  listed: number | null;
  /** The public miner right above them, and by how much. */
  next: { address: string; by: number } | null;
}

/** A list and a miner's own numbers can be a minute apart, so they may differ by this much. */
const DRIFT = 0.02;

/**
 * Finds a miner on a list by masked address. The score has to agree too (give or
 * take work the list can't show, `unseen`), so a stranger with the same mask
 * isn't taken for them.
 */
function standingOn<M extends { address: string }>(
  list: readonly M[],
  scoreOf: (m: M) => number,
  address: string,
  score: number,
  unseen: (m: M) => number = () => 0,
): Standing {
  const label = maskAddress(address);
  let at = -1;
  list.forEach((m, i) => {
    if (m.address !== label) return;
    if (scoreOf(m) > score * (1 + DRIFT) || scoreOf(m) + unseen(m) < score * (1 - DRIFT)) return;
    if (at < 0 || Math.abs(scoreOf(m) - score) < Math.abs(scoreOf(list[at]!) - score)) at = i;
  });
  const above = at > 0 ? list[at - 1]! : null;
  return {
    score,
    listed: at < 0 ? null : at + 1,
    next: above ? { address: above.address, by: Math.max(0, scoreOf(above) - score) } : null,
  };
}

export interface LiveStanding extends Standing {
  /** Parasite's exact rank, out of everyone who worked on this block. */
  rank: number;
  of: number;
}

export function liveStanding(board: LiveBoard, list: readonly RoundMiner[] | null, address: string, me: NonNullable<MinerRounds["current"]>): LiveStanding {
  const rank = { work: me.workRank, diff: me.diffRank, loyalty: me.blocksRank }[board];
  return { ...standingOn(list ?? [], SCORE[board], address, SCORE[board](me)), rank, of: me.participants };
}

export interface AllTimeStanding extends Standing {
  /**
   * Rank among public miners. "exact": no missing work could change it.
   * "about": a few miners close behind might really be ahead. "below": too
   * little work to place — all that's sure is that `rank` miners did more.
   */
  rank: number;
  sure: "exact" | "about" | "below";
}

export function allTimeStanding(all: AllTime, address: string, me: MinerRounds): AllTimeStanding {
  // Their own numbers cover every block, listed or not, so the total is complete.
  const score = (me.current?.workDiff ?? 0) + me.finished.reduce((sum, r) => sum + r.workDiff, 0);
  const s = standingOn(all.miners, (m) => m.workDiff, address, score, (m) => m.unseenMax);
  const others = all.miners.filter((_, i) => i + 1 !== s.listed);
  const ahead = others.filter((m) => m.workDiff > score).length;
  if (score <= all.unseenMax) return { ...s, rank: ahead, sure: "below" };
  const maybeAhead = others.filter((m) => m.workDiff + m.unseenMax > score).length;
  return { ...s, rank: ahead + 1, sure: maybeAhead === ahead ? "exact" : "about" };
}

// ── Fetching ─────────────────────────────────────────────────────────────────

/** Parasite adds the live block up every so often, not on every share: a minute-old list is the same list. */
const LIVE_TTL_MS = 60_000;
/** A found block's work is final. It's still re-read now and then, so a miner who goes private drops off. */
const FOUND_TTL_MS = 60 * 60_000;

/**
 * Keeps one value per key for `ttlMs`. Whoever asks while it loads shares that
 * load, and a reload that fails keeps the last value for the same key.
 */
function keep<K, V>(load: (key: K) => Promise<V>, ttlMs: number, now: () => number, max = 500): (key: K) => Promise<V> {
  const kept = new Map<K, { v: V; at: number }>();
  const loading = new Map<K, Promise<V>>();
  return async (key) => {
    const hit = kept.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.v;
    let p = loading.get(key);
    if (!p) {
      p = load(key)
        .then((v) => {
          if (kept.size >= max) kept.clear();
          kept.set(key, { v, at: now() });
          return v;
        })
        .finally(() => loading.delete(key));
      loading.set(key, p);
    }
    try {
      return await p;
    } catch (err) {
      if (hit) return hit.v;
      throw err;
    }
  };
}

/** Parasite is still adding up a block it just found. */
class StillCounting extends Error {}

export interface MinerRanksDeps {
  roundMiners?: (round: number | "current", sort: RoundSort) => Promise<RoundMiner[] | null>;
  minerRounds?: (address: string) => Promise<MinerRounds | "private">;
  finished?: (lastFound: number | null) => Promise<Omit<RoundsSnapshot, "at"> | null>;
  poolStats?: () => Promise<PoolStats>;
  now?: () => number;
}

export interface MinerRanks {
  live(): Promise<LiveRound>;
  /** A live board's miners, best first. Rejects when Parasite won't say. */
  list(board: LiveBoard, live: LiveRound): Promise<RoundMiner[]>;
  /** Null right after a found block, until Parasite has added it up. */
  allTime(live: LiveRound): Promise<AllTime | null>;
  /** Everyone who has worked on this block, private miners too; null when unknown. */
  participants(live: LiveRound): Promise<number | null>;
  /** Which of the pool's blocks is being mined now (#6 after five finds); null when unknown. */
  blockNo(live: LiveRound): Promise<number | null>;
  miner(address: string): Promise<MinerRounds | "private">;
}

export function createMinerRanks(deps: MinerRanksDeps = {}): MinerRanks {
  const roundMiners = deps.roundMiners ?? getRoundMiners;
  const finished = deps.finished ?? finishedRounds;
  const poolStats = deps.poolStats ?? getPoolStats;
  const now = deps.now ?? Date.now;

  // Keyed by the last found block too, so a new block never shows the old one's miners.
  const lists = keep(async (key: string) => (await roundMiners("current", key.split("|")[0] as RoundSort)) ?? [], LIVE_TTL_MS, now, 12);
  const found = keep(async (height: number) => {
    const list = await roundMiners(height, "work");
    if (!list || list.length === 0) throw new StillCounting(`block ${height}`);
    return list;
  }, FOUND_TTL_MS, now);
  const miner = keep(deps.minerRounds ?? getMinerRounds, LIVE_TTL_MS, now);
  const live = keep(async (_: "live") => liveRoundOf(await poolStats()), LIVE_TTL_MS / 2, now);

  const list = (board: LiveBoard, r: LiveRound) => lists(`${SORT[board]}|${r.lastFound}`);

  /** The found blocks, or null while Parasite's list of them is behind (or ahead of) its own pool-stats. */
  const foundBlocks = async (r: LiveRound) => {
    const f = await finished(r.lastFound);
    return f && f.heights.length > 0 && (r.lastFound === null || Math.max(...f.heights) === r.lastFound) ? f : null;
  };

  return {
    live: () => live("live"),
    list,
    miner,
    async allTime(r) {
      const f = await foundBlocks(r);
      if (!f) return null;
      try {
        const [current, ...rest] = await Promise.all([list("work", r), ...f.heights.map(found)]);
        return sumWork(current!, rest, f.workDiff + r.workDiff);
      } catch (err) {
        if (err instanceof StillCounting) return null;
        throw err;
      }
    },
    async participants(r) {
      // Parasite only gives the count alongside a miner's own numbers, so read it
      // off someone public who's on this block: the pool's block finders.
      for (const finder of (await finished(r.lastFound))?.finders ?? []) {
        const m = await miner(finder); // Parasite being down ends the search; private or idle means try the next
        if (m !== "private" && m.current && m.current.participants > 0) return m.current.participants;
      }
      return null;
    },
    async blockNo(r) {
      const f = await foundBlocks(r);
      return f ? f.heights.length + 1 : null;
    },
  };
}

/** The process's own, so every page and request shares its lists. */
export const minerRanks: MinerRanks = createMinerRanks();

/** One miner's work, block by block, for a page with more on it than this: null when Parasite won't say. */
export function minerOrNull(address: string, ranks: MinerRanks = minerRanks): Promise<MinerRounds | "private" | null> {
  return ranks.miner(address).catch((err: Error) => {
    console.error("[miner ranks] one miner's rounds failed:", err.message);
    return null;
  });
}
