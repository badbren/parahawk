import { afterEach, describe, expect, it, vi } from "vitest";
import { getMinerRounds, getRoundMiners } from "./parasite.js";

const answer = (status: number, body: unknown) => {
  const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
afterEach(() => { vi.unstubAllGlobals(); });

describe("getRoundMiners", () => {
  it("asks for the whole list and keeps Parasite's order", async () => {
    const fetch = answer(200, [
      { rank: 1, address: "bc1q...3x3j", claimed: false, top_diff: 11653025449246.053, blocks_participated: 10943, total_work: 35486058766887 },
      { rank: 2, address: "bc1q...gwss", claimed: false, top_diff: 29198758482059.44, blocks_participated: 23533, total_work: 29331436579720 },
    ]);
    expect(await getRoundMiners("current", "work")).toEqual([
      { address: "bc1q...3x3j", workDiff: 35486058766887, bestDiff: 11653025449246.053, blocks: 10943 },
      { address: "bc1q...gwss", workDiff: 29331436579720, bestDiff: 29198758482059.44, blocks: 23533 },
    ]);
    expect(fetch.mock.calls[0]![0]).toMatch(/\/api\/rounds\/current\?type=work&limit=999$/);
  });

  it("has no list while Parasite is still adding a round up (202), and doesn't call it empty", async () => {
    answer(202, { status: "pending" });
    expect(await getRoundMiners(958527, "work")).toBeNull();
    answer(503, {});
    await expect(getRoundMiners(958527, "work")).rejects.toThrow("HTTP 503");
  });
});

describe("getMinerRounds", () => {
  it("reads the live block's exact ranks and the work on earlier blocks", async () => {
    answer(200, {
      current_round: { rank: 19, blocks_rank: 28, work_rank: 3, total_participants: 6182, top_diff: 19691396781284.13, blocks_participated: 23513, total_work: 27316706203980 },
      history: [{ block_height: 958527, work_rank: 1, total_work: 2830104052742, is_winner: true }, { block_height: 958212, work_rank: 2, total_work: 4189586175830, is_winner: false }],
    });
    expect(await getMinerRounds("bc1qexample")).toEqual({
      current: { workDiff: 27316706203980, bestDiff: 19691396781284.13, blocks: 23513, workRank: 3, diffRank: 19, blocksRank: 28, participants: 6182 },
      finished: [{ height: 958527, workDiff: 2830104052742, won: true }, { height: 958212, workDiff: 4189586175830, won: false }],
    });
  });

  it("asks for a bc1 address in lower case: Parasite says anyone in capitals never mined", async () => {
    const fetch = answer(200, { current_round: null, history: [] });
    await getMinerRounds("BC1QEXAMPLE");
    expect(fetch.mock.calls[0]![0]).toContain("/api/user/bc1qexample/rounds");
  });

  it("has no live round for someone who hasn't worked on this block", async () => {
    answer(200, { current_round: null, history: [] });
    expect(await getMinerRounds("bc1qexample")).toEqual({ current: null, finished: [] });
  });

  it("tells a private account (403) from Parasite being down", async () => {
    answer(403, { error: "This user profile is private" });
    expect(await getMinerRounds("bc1qexample")).toBe("private");
    answer(503, {});
    await expect(getMinerRounds("bc1qexample")).rejects.toThrow("HTTP 503");
  });
});
