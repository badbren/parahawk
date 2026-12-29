import { getAllTimeTopDifficulty, getRouterOrders } from "../data/parasite.js";
import { finishedRounds } from "./pool-blocks.js";

/**
 * The all-time Bravocado ("cado") winners: every miner whose best-ever share is
 * ≥10T. Sourced from the all-time difficulty leaderboard (masked addresses).
 *
 * Parasite masks leaderboard addresses, so a winner links to their wallet page
 * only when getAddressResolver knows who's behind the mask; the rest stay
 * masked. Cached ~10 min.
 */

const TEN_T = 10e12;
const TTL_MS = 10 * 60 * 1000;

export interface CadoWinner {
  /** rank by best difficulty (1 = biggest). */
  rank: number;
  /** masked address exactly as the leaderboard reports it (bc1q…xxxx). */
  maskedAddress: string;
  /** full address when getAddressResolver knows it, else null. */
  fullAddress: string | null;
  /** best-ever share difficulty, in difficulty units. */
  bestDiff: number;
  /** blocks participated in (from the leaderboard), 0 if unknown. */
  blocks: number;
}

export interface CadoWinnersData {
  winners: CadoWinner[];
  total: number;
  /** how many resolved to a full (clickable) address. */
  matched: number;
}

let cache: { at: number; data: CadoWinnersData } | null = null;

export async function getCadoWinners(): Promise<CadoWinnersData> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;

  try {
    const [rows, resolve] = await Promise.all([getAllTimeTopDifficulty(100), getAddressResolver()]);
    const overs = rows.filter((r) => (r.bestDiff ?? 0) >= TEN_T);

    const winners = overs
      .slice()
      .sort((a, b) => (b.bestDiff ?? 0) - (a.bestDiff ?? 0))
      .map((r, i) => {
        const masked = String(r.address);
        return {
          rank: i + 1,
          maskedAddress: masked,
          fullAddress: resolve(masked),
          bestDiff: r.bestDiff ?? 0,
          blocks: r.blocks ?? 0,
        };
      });

    const data: CadoWinnersData = {
      winners,
      total: winners.length,
      matched: winners.filter((w) => w.fullAddress).length,
    };
    cache = { at: Date.now(), data };
    return data;
  } catch {
    return cache?.data ?? { winners: [], total: 0, matched: 0 };
  }
}

/** Just the matched full addresses — used by the poller to snapshot winners. */
export async function getCadoWinnerAddresses(): Promise<string[]> {
  const { winners } = await getCadoWinners();
  return winners.map((w) => w.fullAddress).filter((a): a is string => !!a);
}

/** Finds the full address behind a masked one, or null when we don't know it. */
export type AddressResolver = (masked: string) => string | null;

/** All a masked address ("bc1q...l3kv") shows of the full one. */
const ends = (a: string): string => a.slice(0, 4) + a.slice(-4);

/**
 * Links masked leaderboard entries to their wallet pages. Parasite gives full
 * addresses in two places: everyone who ever rented through the Refinery, and
 * the pool's block finders. A masked address is theirs when exactly one of them
 * fits it. (Checked 2026-12-28 on the 999 biggest miners: 360 fit, and all 360
 * had done exactly the masked miner's work.)
 */
export async function getAddressResolver(): Promise<AddressResolver> {
  const [orders, found] = await Promise.all([getRouterOrders(), finishedRounds(null).catch(() => null)]);
  const byEnds = new Map<string, Set<string>>();
  for (const a of [...orders.map((o) => o.address), ...(found?.finders ?? [])]) {
    if (!a.startsWith("bc1")) continue;
    const known = byEnds.get(ends(a));
    if (known) known.add(a);
    else byEnds.set(ends(a), new Set([a]));
  }
  return (masked) => {
    const fits = byEnds.get(ends(masked));
    return fits?.size === 1 ? [...fits][0]! : null;
  };
}
