import { stakeValue } from "../math/potmath.js";
import { PHD_TO_DIFF } from "../math/constants.js";
import type { MinerRounds } from "../data/parasite.js";
import type { RefineryOrder } from "../data/types.js";

/**
 * A wallet's stake in the CURRENT pot — "your cut if the pot cracked right now"
 * on the wallet page (src/web/pages/address.ts), and the same number in the
 * Profile's Parahawk section. Pure: the caller fetches the inputs.
 *
 * When the pool finds this block it pays everyone who worked on THIS block, so
 *
 *   stake = (your work on this block / the pool's work on this block) × pot
 *
 * "This block" is everything since the pool's last find. Both halves are
 * Parasite's own per-block records. Work on blocks already found never counts
 * (owner, 2026-12-28).
 *
 * The lifetime counter (total_diff) can't stand in for it. It lumps every block
 * together, and it runs about 10% above the per-block records even for wallets
 * that have only ever worked on one, so it doesn't measure against the pool's
 * total. When a wallet's work on this block can't be had, it gets no number.
 */
export interface RoundStakeInput {
  /** The wallet's work, block by block (minerOrNull); null when Parasite didn't answer. */
  rounds: MinerRounds | "private" | null;
  /** The pool's work on this block so far W, in T (potMath W). */
  potW: number;
  /** Bitcoin blocks since the pool's last find (overview potAge.blocks). */
  potBlocks: number;
  btcUsd: number;
  orders: ReadonlyArray<Pick<RefineryOrder, "status" | "deliveredPhd" | "requestedPhd" | "progressPercent">>;
}

export interface RoundStake {
  /**
   * "ok": the numbers below are this wallet's. "private": it's hidden on
   * Parasite. "unknown": Parasite didn't answer, or hasn't caught up with a
   * block it just found. Without "ok" the numbers are zeros that mean nothing.
   */
  status: "ok" | "private" | "unknown";
  /** The pool's work on this block, in difficulty units. */
  wDiff: number;
  /** This wallet's work on this block, in difficulty units. */
  roundWorkDiff: number;
  /** That work's share of the pool's, in percent. */
  roundPct: number;
  stakeSats: number;
  stakeUsd: number;
  /** What's left out: this wallet's work on blocks already found, in difficulty units. */
  earlierWorkDiff: number;
  /** Rented work on this block (ACTIVE Refinery orders), and the stake it alone is worth. */
  rentalRoundPhd: number;
  rentalStakeSats: number;
  rentalStakeUsd: number;
}

/** Our own count of Bitcoin blocks can be a little old; two hours' worth is let through. */
const BLOCKS_SLACK = 12;

export function roundStake(i: RoundStakeInput): RoundStake {
  const wDiff = i.potW * 1e12;
  const rounds = i.rounds === "private" ? null : i.rounds;
  const live = rounds?.current ?? null;

  // Right after a find the pool's total starts over, and a miner's own numbers
  // may still be the last block's for a while. Held against the new total they'd
  // read as a huge cut, so numbers that can't be this block's aren't used: more
  // work than the whole pool, or more Bitcoin blocks than have gone by.
  const leftover = live !== null && (live.workDiff > wDiff || live.blocks > i.potBlocks + BLOCKS_SLACK);

  const status = i.rounds === "private" ? "private" : rounds === null || leftover ? "unknown" : "ok";
  const roundWorkDiff = status === "ok" ? (live?.workDiff ?? 0) : 0;

  // Rentals running now. One that was already running at the last find did part
  // of its work for that block, so it counts for no more than the wallet's whole.
  const rentedPhd = i.orders
    .filter((ord) => ord.status === "active")
    .reduce((s, ord) => s + (ord.deliveredPhd ?? (ord.requestedPhd * ord.progressPercent) / 100), 0);
  const rentalRoundPhd = Math.min(rentedPhd, roundWorkDiff / PHD_TO_DIFF);

  const toUsd = (sats: number) => (i.btcUsd > 0 ? (sats / 1e8) * i.btcUsd : 0);
  const stakeSats = stakeValue(roundWorkDiff / 1e9, i.potW);
  const rentalStakeSats = stakeValue((rentalRoundPhd * PHD_TO_DIFF) / 1e9, i.potW);

  return {
    status,
    wDiff,
    roundWorkDiff,
    roundPct: wDiff > 0 ? (roundWorkDiff / wDiff) * 100 : 0,
    stakeSats,
    stakeUsd: toUsd(stakeSats),
    earlierWorkDiff: (rounds?.finished ?? []).reduce((s, r) => s + r.workDiff, 0),
    rentalRoundPhd,
    rentalStakeSats,
    rentalStakeUsd: toUsd(rentalStakeSats),
  };
}
