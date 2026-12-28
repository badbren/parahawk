import { describe, expect, it, vi } from "vitest";
import type { MinerRounds, RoundMiner, RoundSort } from "../data/parasite.js";
import type { PoolStats } from "../data/types.js";
import { allTimeStanding, createMinerRanks, liveStanding, sumWork, type LiveRound, type MinerRanksDeps } from "./miner-ranks.js";

const T = 1e12, G = 1e9;
const m = (address: string, workDiff: number, bestDiff = 0, blocks = 0): RoundMiner => ({ address, workDiff, bestDiff, blocks });
/** 999 miners, so the list is full and hides whoever did less than `last`. */
const full = (first: RoundMiner[], last: number): RoundMiner[] => [
  ...first,
  ...Array.from({ length: 999 - first.length }, (_, i) => m(`bc1q...f${String(i).padStart(3, "0")}`, last)),
];
/** A miner whose work is all on the live block. */
const ME = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const mine = (workDiff: number, over: Partial<NonNullable<MinerRounds["current"]>> = {}): MinerRounds => ({
  current: { workDiff, bestDiff: 3.68 * T, blocks: 20_489, workRank: 17, diffRank: 59, blocksRank: 1184, participants: 6182, ...over },
  finished: [],
});

describe("sumWork", () => {
  it("adds each miner's work on every found block to the live one", () => {
    const all = sumWork(
      [m("bc1q...3x3j", 35 * T), m("bc1q...6j8q", 25 * T), m("bc1q...f3t4", 5.67 * T)],
      [[m("bc1q...6j8q", 24 * T)], [m("bc1q...6j8q", 11 * T), m("bc1q...ttae", 7 * T)]],
      960 * T,
    );
    expect(all.miners.map((x) => [x.address, x.workDiff / T])).toEqual([
      ["bc1q...6j8q", 60], ["bc1q...3x3j", 35], ["bc1q...ttae", 7], ["bc1q...f3t4", 5.67],
    ]);
    expect(all.miners[0]!.liveDiff).toBe(25 * T);
    expect(all.found).toBe(2);
    expect(all.poolDiff).toBe(960 * T);
  });

  it("keeps two miners who share a masked address apart", () => {
    const all = sumWork([m("bc1q...aaaa", 9 * T), m("bc1q...aaaa", 2 * T)], [[m("bc1q...aaaa", 1 * T)]], 0);
    expect(all.miners.map((x) => x.workDiff / T)).toEqual([10, 2]);
  });

  it("knows how much a full list could be hiding, and that a short one hides nothing", () => {
    const all = sumWork(full([m("bc1q...6j8q", 25 * T)], 19 * G), [full([m("bc1q...ttae", 7 * T)], 5 * G), [m("bc1q...ttae", 1 * T)]], 0);
    expect(all).toMatchObject({ liveCutoff: 19 * G, cutoffMax: 19 * G, unseenMax: 24 * G });
    // On the live list only: could have up to 5G more, on the block whose list they missed.
    expect(all.miners.find((x) => x.address === "bc1q...6j8q")).toMatchObject({ unseenMax: 5 * G, liveDiff: 25 * T });
    expect(all.miners.find((x) => x.address === "bc1q...ttae")).toMatchObject({ unseenMax: 19 * G, liveDiff: null, workDiff: 8 * T });
  });
});

describe("liveStanding", () => {
  const list = [m("bc1q...858s", 7.08 * T, 55 * T, 23_496), m("bc1q...f3t4", 5.67 * T, 3.68 * T, 20_489), m("bc1q...k8s5", 5.46 * T, 14 * T, 1856)];

  it("gives Parasite's exact rank, the row on the list, and the gap to the next miner", () => {
    const s = liveStanding("work", list, ME, mine(5.67 * T).current!);
    expect(s).toMatchObject({ rank: 17, of: 6182, listed: 2, next: { address: "bc1q...858s" } });
    expect(s.next!.by / T).toBeCloseTo(1.41, 6);
  });

  it("ranks each board by its own number", () => {
    const me = mine(5.67 * T).current!;
    expect(liveStanding("diff", list, ME, me)).toMatchObject({ rank: 59, score: 3.68 * T });
    expect(liveStanding("loyalty", list, ME, me)).toMatchObject({ rank: 1184, score: 20_489 });
  });

  it("doesn't take a stranger with the same masked address for you", () => {
    expect(liveStanding("work", list, ME, mine(0.4 * T, { workRank: 151 }).current!)).toMatchObject({ rank: 151, listed: null, next: null });
  });

  it("still ranks you when the list didn't load", () => {
    expect(liveStanding("work", null, ME, mine(5.67 * T).current!)).toMatchObject({ rank: 17, listed: null });
  });
});

describe("allTimeStanding", () => {
  const live = full([m("bc1q...3x3j", 35 * T), m("bc1q...f3t4", 5.67 * T), m("bc1q...near", 0.99 * T)], 19 * G);
  const past = full([m("bc1q...6j8q", 24 * T), m("bc1q...z263", 6.37 * T)], 5 * G);
  const all = sumWork(live, [past], 0);

  it("counts work from earlier blocks ahead of you, and never your own row", () => {
    const s = allTimeStanding(all, ME, mine(5.67 * T));
    expect(s).toMatchObject({ rank: 4, sure: "exact", listed: 4, next: { address: "bc1q...z263" } });
    expect(s.next!.by / T).toBeCloseTo(0.7, 6);
  });

  it("adds up all of a miner's blocks, not just the live one", () => {
    const veteran: MinerRounds = { ...mine(1 * T), finished: [{ height: 958527, workDiff: 2 * T }, { height: 954873, workDiff: 30 * T }] };
    expect(allTimeStanding(all, "bc1q00000000000000000000000000000000000vet", veteran)).toMatchObject({ score: 33 * T, rank: 2 });
  });

  it("says about when work a list can't show might put someone ahead", () => {
    // "near" has 0.99T listed and could have up to 5G more on the block they weren't listed for.
    expect(allTimeStanding(all, "bc1q00000000000000000000000000000000000zzz", mine(0.992 * T))).toMatchObject({ rank: 5, sure: "about" });
    expect(allTimeStanding(all, "bc1q00000000000000000000000000000000000zzz", mine(0.996 * T))).toMatchObject({ rank: 5, sure: "exact" });
  });

  it("doesn't claim a rank for someone too small to place", () => {
    const s = allTimeStanding(all, "bc1q00000000000000000000000000000000000zzz", mine(12 * G));
    expect(s.sure).toBe("below");
    expect(s.rank).toBe(all.miners.filter((x) => x.workDiff > 12 * G).length);
  });
});

describe("createMinerRanks", () => {
  const LIVE: LiveRound = { lastFound: 958527, workDiff: 494.5 * T };
  const FINISHED = { heights: [938713, 945601, 954873, 958212, 958527], finders: ["bc1qnewest", "bc1qolder"], workDiff: 465.9 * T };
  const setup = (over: MinerRanksDeps = {}) => {
    const clock = { t: 0 };
    const roundMiners = vi.fn(async (round: number | "current", _sort: RoundSort) => [m("bc1q...6j8q", round === "current" ? 25 * T : 10 * T)]);
    const deps = {
      roundMiners,
      minerRounds: vi.fn(async (_a: string): Promise<MinerRounds | "private"> => mine(1 * T)),
      finished: async () => FINISHED,
      poolStats: async () => ({ lastFoundHeight: 958527, workSinceLastBlockDiff: 494.5 * T }) as PoolStats,
      now: () => clock.t,
      ...over,
    };
    return { ranks: createMinerRanks(deps), roundMiners, clock };
  };

  it("sums all five found blocks and the live one", async () => {
    const all = await setup().ranks.allTime(LIVE);
    expect(all!.miners).toMatchObject([{ address: "bc1q...6j8q", workDiff: 75 * T, liveDiff: 25 * T }]);
    expect(all!.found).toBe(5);
    expect(all!.poolDiff / T).toBeCloseTo(960.4, 6);
  });

  it("says nothing about all time while Parasite is still adding up a block it just found", async () => {
    const { ranks } = setup();
    // pool-stats already has block 982100; the list of found blocks doesn't.
    expect(await ranks.allTime({ lastFound: 982100, workDiff: 0 })).toBeNull();
    expect(await ranks.blockNo({ lastFound: 982100, workDiff: 0 })).toBeNull();
  });

  it("never leaves a found block out of the sum: it waits for the list, or fails", async () => {
    const without = (list: () => Promise<RoundMiner[] | null>) => setup({ roundMiners: async (r) => (r === 958527 ? list() : [m("bc1q...6j8q", 1 * T)]) }).ranks.allTime(LIVE);
    expect(await without(async () => null)).toBeNull(); // still being added up
    expect(await without(async () => [])).toBeNull();
    await expect(without(async () => { throw new Error("503"); })).rejects.toThrow("503");
  });

  it("shares a list for a minute, then looks again", async () => {
    const { ranks, roundMiners, clock } = setup();
    await Promise.all([ranks.list("work", LIVE), ranks.list("work", LIVE), ranks.allTime(LIVE)]);
    const lives = () => roundMiners.mock.calls.filter(([r]) => r === "current").length;
    expect(lives()).toBe(1);
    clock.t = 59_000; await ranks.list("work", LIVE);
    expect(lives()).toBe(1);
    clock.t = 61_000; await ranks.allTime(LIVE);
    expect(lives()).toBe(2);
    expect(roundMiners).toHaveBeenCalledTimes(2 + 5); // found blocks are kept for an hour
  });

  it("keeps the last list through an outage, but never carries it into the next block", async () => {
    let down = false;
    const { ranks, clock } = setup({ roundMiners: async () => { if (down) throw new Error("down"); return [m("bc1q...6j8q", 25 * T)]; } });
    await ranks.list("work", LIVE);
    down = true; clock.t = 120_000;
    expect(await ranks.list("work", LIVE)).toHaveLength(1);
    await expect(ranks.list("work", { lastFound: 982100, workDiff: 0 })).rejects.toThrow("down");
  });

  it("asks Parasite for each board in its own words", async () => {
    const { ranks, roundMiners } = setup();
    for (const b of ["work", "diff", "loyalty"] as const) await ranks.list(b, LIVE);
    expect(roundMiners.mock.calls).toEqual([["current", "work"], ["current", "difficulty"], ["current", "participation"]]);
  });

  it("reads the number of miners off a block finder, skipping private and idle ones", async () => {
    const minerRounds = vi.fn(async (a: string): Promise<MinerRounds | "private"> => (a === "bc1qnewest" ? "private" : mine(1 * T)));
    expect(await setup({ minerRounds }).ranks.participants(LIVE)).toBe(6182);
    expect(minerRounds.mock.calls.map(([a]) => a)).toEqual(["bc1qnewest", "bc1qolder"]);
    expect(await setup({ minerRounds: async () => ({ current: null, finished: [] }) }).ranks.participants(LIVE)).toBeNull();
    // Down: ask once, not once per finder (each would be another timeout).
    const down = vi.fn(async () => { throw new Error("down"); });
    await expect(setup({ minerRounds: down }).ranks.participants(LIVE)).rejects.toThrow("down");
    expect(down).toHaveBeenCalledTimes(1);
  });

  it("numbers the block being mined", async () => {
    expect(await setup().ranks.blockNo(LIVE)).toBe(6);
    expect(await setup().ranks.live()).toEqual(LIVE);
  });
});
