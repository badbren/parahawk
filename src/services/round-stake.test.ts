import { describe, expect, it } from "vitest";
import type { MinerRounds } from "../data/parasite.js";
import { PHD_TO_DIFF } from "../math/constants.js";
import { roundStake, type RoundStakeInput } from "./round-stake.js";

const T = 1e12;
/** What a block leaves for the miners: 3.125 BTC less the finder's 1 BTC. */
const POT_SATS = 212_500_000;

/** A miner with `now` of work on this block, and `before` on each earlier one. */
const miner = (now: number, before: number[] = [], blocks = 1_000): MinerRounds => ({
  current: now > 0 ? { workDiff: now, bestDiff: now, blocks, workRank: 1, diffRank: 1, blocksRank: 1, participants: 6_183 } : null,
  finished: before.map((workDiff, k) => ({ height: 938_713 + k, workDiff })),
});
const input = (over: Partial<RoundStakeInput> = {}): RoundStakeInput => ({
  rounds: miner(5 * T), potW: 500, potBlocks: 23_560, btcUsd: 100_000, orders: [], ...over,
});

/** A small seeded PRNG so the cases are the same every run. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

describe("roundStake", () => {
  it("is this block's work over the pool's work on this block, times the pot", () => {
    // 5T of the pool's 500T is 1% of the pot.
    expect(roundStake(input())).toMatchObject({ status: "ok", roundWorkDiff: 5 * T, wDiff: 500 * T, roundPct: 1, stakeSats: POT_SATS / 100, stakeUsd: 2_125 });
  });

  it("leaves out work on earlier blocks, and says how much that was", () => {
    // The same 5T on this block, plus three earlier blocks: the same cut, to the sat.
    const s = roundStake(input({ rounds: miner(5 * T, [4 * T, 3 * T, 0.05 * T]) }));
    expect(s).toMatchObject({ status: "ok", stakeSats: POT_SATS / 100, roundPct: 1, earlierWorkDiff: 7.05 * T });
  });

  it("gives the same cut whatever came before, for 500 random miners", () => {
    const r = rng(958_527);
    for (let k = 0; k < 500; k++) {
      const now = r() * 20 * T;
      const past = Array.from({ length: Math.floor(r() * 6) }, () => r() * 60 * T);
      const fresh = roundStake(input({ rounds: miner(now) }));
      const veteran = roundStake(input({ rounds: miner(now, past) }));
      expect({ ...veteran, earlierWorkDiff: 0 }).toEqual(fresh);
      expect(veteran.earlierWorkDiff).toBe(past.reduce((s, w) => s + w, 0));
    }
  });

  it("pays out the whole pot: everyone who worked on this block adds up to exactly it", () => {
    const r = rng(6_183);
    const pool = Array.from({ length: 6_183 }, () => ({ now: r() ** 8 * 10 * T, past: r() < 0.4 ? [r() * 30 * T] : [] }));
    const potW = pool.reduce((s, m) => s + m.now, 0) / T;
    const paid = pool.reduce((s, m) => s + roundStake(input({ rounds: miner(m.now, m.past), potW })).stakeSats, 0);
    expect(paid).toBeCloseTo(POT_SATS, 0);
  });

  it("is zero for someone who only worked on earlier blocks", () => {
    const s = roundStake(input({ rounds: miner(0, [24 * T]) }));
    expect(s).toMatchObject({ status: "ok", roundWorkDiff: 0, roundPct: 0, stakeSats: 0, stakeUsd: 0, earlierWorkDiff: 24 * T });
  });

  it("gives no number when the work can't be had: a private wallet, or Parasite not answering", () => {
    expect(roundStake(input({ rounds: "private" }))).toMatchObject({ status: "private", stakeSats: 0, roundPct: 0 });
    expect(roundStake(input({ rounds: null }))).toMatchObject({ status: "unknown", stakeSats: 0, roundPct: 0 });
  });

  it("doesn't hold old work against a block that has only just started", () => {
    // The pool found a block 2 blocks ago and its total started over; this miner's numbers haven't yet.
    const justFound = { potW: 0.03, potBlocks: 2 };
    expect(roundStake(input({ ...justFound, rounds: miner(5 * T, [], 20_489) })).status).toBe("unknown");
    // Too little to be more than the whole pool, but nobody worked through 20,489 blocks since then.
    expect(roundStake(input({ ...justFound, rounds: miner(0.001 * T, [], 20_489) })).status).toBe("unknown");
    // Once they're this block's own numbers, they count.
    expect(roundStake(input({ ...justFound, rounds: miner(0.003 * T, [5 * T], 2) }))).toMatchObject({ status: "ok", roundPct: 10 });
    // No pool total at all is no basis for a cut either.
    expect(roundStake(input({ potW: 0 })).status).toBe("unknown");
  });

  it("puts up with our own block count being a couple of hours old", () => {
    expect(roundStake(input({ rounds: miner(5 * T, [], 23_570), potBlocks: 23_560 })).status).toBe("ok");
  });

  it("counts only running rentals, and never for more than the wallet did on this block", () => {
    const order = (status: "active" | "fulfilled", deliveredPhd: number) => ({ status, deliveredPhd, requestedPhd: 500, progressPercent: 50 });
    const some = roundStake(input({ orders: [order("active", 100), order("fulfilled", 400)] }));
    expect(some.rentalRoundPhd).toBeCloseTo(100, 6);
    expect(some.rentalStakeSats).toBeCloseTo((100 * PHD_TO_DIFF) / (500 * T) * POT_SATS, 0);
    // 1,000 PHd is 20T, but only 5T of this wallet's work was on this block.
    const older = roundStake(input({ orders: [order("active", 1_000)] }));
    expect(older.rentalStakeSats).toBeCloseTo(older.stakeSats, 6);
    expect(roundStake(input({ rounds: "private", orders: [order("active", 100)] })).rentalRoundPhd).toBe(0);
  });

  it("leaves the dollars out when there's no price", () => {
    expect(roundStake(input({ btcUsd: 0 }))).toMatchObject({ stakeSats: POT_SATS / 100, stakeUsd: 0, rentalStakeUsd: 0 });
  });
});
