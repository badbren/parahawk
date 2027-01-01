/**
 * A wallet's pool numbers in a nutshell, for the Profile's Parahawk section —
 * the headline figures of its wallet page (/address/<addr>), from the same
 * sources and the same math (services/round-stake.ts).
 *
 * READ-ONLY on purpose. The wallet page also indexes the wallet (snapshots,
 * tracked address, badges) as a side effect of being viewed; this does none of
 * that, so opening a Profile never writes to the database.
 */
import { getUserStats } from "../data/parasite.js";
import { BADGE_DEFS } from "../data/badges.js";
import { computeOdometer } from "../math/work.js";
import { minerOrNull } from "../services/miner-ranks.js";
import { getOverview } from "../services/overview.js";
import { potMathFromOverview } from "../services/potmath.js";
import { roundStake, workSplit, type RoundStake, type WorkSplit } from "../services/round-stake.js";

export interface PoolHeadline {
  address: string;
  hashratePhs: number;
  bestDifficulty: number;
  /** Best share as a percentage of a block's difficulty. */
  bestDiffBlockPercent: number;
  lifetimePhd: number;
  luckRatio: number;
  cadosWon: number;
  blocksFound: number;
  blocksParticipated: number;
  /** Refinery rentals ever paid for, and how many are running now. */
  refineryOrders: number;
  activeOrders: number;
  /** "Your cut if the pot cracked right now", as on the wallet page: this block's work only. Only means something when `status` is "ok". */
  stake: { sats: number; usd: number; pct: number; status: RoundStake["status"] };
  /** The same, from active rentals alone — null when there are none. */
  rentalStake: { sats: number; usd: number } | null;
  /** All the wallet's work, and the share of it done on this block. */
  work: WorkSplit;
  /** Parasite badges this wallet has earned. */
  parasiteBadges: Array<{ key: string; emoji: string; name: string; count: number }>;
  potAgeHours: number;
  generatedAt: number;
}

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; v: PoolHeadline }>();

export async function getPoolHeadline(address: string, now = Date.now()): Promise<PoolHeadline> {
  const hit = cache.get(address);
  if (hit && now - hit.at < CACHE_MS) return hit.v;

  const [o, u, rounds] = await Promise.all([getOverview(), getUserStats(address), minerOrNull(address)]);
  const pm = potMathFromOverview(o);
  const odo = computeOdometer(u.totalWorkDiff, u.bestDifficulty, o.pool.networkDifficulty);
  const st = roundStake({ rounds, potW: pm.W, potBlocks: o.potAge.blocks, btcUsd: o.pool.btcPriceUsd, orders: u.orders ?? [] });
  const badges = u.badges ?? {};

  const v: PoolHeadline = {
    address,
    hashratePhs: u.hashratePhs,
    bestDifficulty: odo.bestDiff,
    bestDiffBlockPercent: odo.bestDiffBlockPercent,
    lifetimePhd: odo.lifetimePhd,
    luckRatio: odo.luckRatio,
    cadosWon: u.cadosWon ?? 0,
    blocksFound: u.blocksFound ?? 0,
    blocksParticipated: u.blocksParticipated ?? 0,
    refineryOrders: u.refineryOrderCount ?? 0,
    activeOrders: (u.orders ?? []).filter((x) => x.status === "active").length,
    stake: { sats: st.stakeSats, usd: st.stakeUsd, pct: st.roundPct, status: st.status },
    work: workSplit(u.accountWorkDiff, st),
    rentalStake: st.rentalRoundPhd > 0 ? { sats: st.rentalStakeSats, usd: st.rentalStakeUsd } : null,
    parasiteBadges: BADGE_DEFS
      .filter((b) => (badges[b.key] ?? 0) > 0)
      .map((b) => ({ key: b.key, emoji: b.emoji, name: b.name, count: badges[b.key] ?? 0 })),
    potAgeHours: o.potAge.hours,
    generatedAt: now,
  };
  if (cache.size > 500) cache.clear();
  cache.set(address, { at: now, v });
  return v;
}
