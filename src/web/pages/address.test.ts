import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Nothing here may reach a real database: opening a wallet page records the visit.
vi.mock("../../db/index.js", async () => {
  const { MemoryStore } = await import("../../db/memory.js");
  const store = new MemoryStore();
  return { getStore: () => store };
});
vi.mock("../../profile/names.js", async (original) => ({ ...(await original<object>()), publicNamesFor: async () => new Map<string, string>() }));

import { getPoolHeadline } from "../../activity/pool.js";
import { roundStake } from "../../services/round-stake.js";
import { renderAddress, stakeSection } from "./address.js";

const T = 1e12;
/** 5T on this block (1% of the pool's 500T); the lifetime counter says 13.3T. */
const row = (total_work: number, blocks_participated = 20_489) => ({ rank: 59, blocks_rank: 1184, work_rank: 17, total_participants: 6183, top_diff: 3.68 * T, blocks_participated, total_work });
const EARLIER = [{ block_height: 958527, total_work: 4 * T }, { block_height: 958212, total_work: 3 * T }, { block_height: 954873, total_work: 0.05 * T }];
const WALLETS: Record<string, [status: number, body: unknown]> = {
  bc1qveteran: [200, { current_round: row(5 * T), history: EARLIER }],
  bc1qnewcomer: [200, { current_round: row(5 * T), history: [] }],
  bc1qretired: [200, { current_round: null, history: EARLIER }],
  bc1qhidden: [403, { error: "This user profile is private" }],
  bc1qnoanswer: [503, {}],
};

function answer(url: string): Response {
  const { pathname: p } = new URL(url);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const rounds = /^\/api\/user\/([^/]+)\/rounds$/.exec(p);
  // Like the real one, it doesn't know an address in capitals.
  if (rounds) { const [status, body] = WALLETS[rounds[1]!] ?? [200, { current_round: null, history: [] }]; return json(body, status); }
  if (p === "/api/pool-stats") return json({ hashrate: 99e15, lastBlockTime: "958527", highestDifficulty: "104T", users: 900, workers: 2000, workSinceLastBlock: 500 * T });
  if (p === "/api/pool-stats/historical") return json([]);
  if (p.startsWith("/api/user/")) return json({ hashrate: 1e15, workers: 1, bestDifficulty: "3.68T", uptime: "9d", workerData: [] });
  if (p.startsWith("/api/account/")) return json({ account: { total_diff: 13.3 * T, metadata: { block_count: 60_000, badges: { types: {} } } } });
  if (p === "/api/highest-diff" || p.endsWith("/orders")) return json([]);
  if (p.endsWith("/blocks/tip/height")) return new Response("982087");
  if (p.endsWith("/blocks")) return json([{ height: 982087, difficulty: 127 * T }]);
  if (p.endsWith("/prices")) return json({ USD: 100_000 });
  return json({}, 404);
}

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => answer(String(url))));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The "Your stake in this pot" part of a wallet's page, as text. */
async function cut(address: string): Promise<string> {
  const html = await renderAddress(address);
  return html.split("Your stake in this pot")[1]!.split("<h2")[0]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("your cut", () => {
  it("counts this block only, for someone who worked on three earlier ones", async () => {
    const text = await cut("bc1qveteran");
    expect(text).toContain("~2,125,000 sats ≈ $2,125.00");
    expect(text).toContain("your work on this block, 5.00T , is 1.00% of everyone's (500.00T), so that's your share of the pot.");
    expect(text).toContain("Counts only work done after the pool's last block, #958,527 . The 7.05T this wallet did before that is left out.");
    // What their lifetime 13.3T would have made of it.
    expect(text).not.toContain("5,652,500");
  });

  it("is the same for someone with the same work on this block and nothing before it", async () => {
    const text = await cut("bc1qnewcomer");
    expect(text).toContain("~2,125,000 sats");
    expect(text).not.toContain("left out");
  });

  it("is zero for someone who stopped before this block", async () => {
    const text = await cut("bc1qretired");
    expect(text).toContain("0 sats no work on this block yet.");
    expect(text).toContain("The 7.05T this wallet did before that is left out.");
  });

  it("shows no number at all when Parasite won't give one, and the rest of the page still works", async () => {
    const hidden = await cut("bc1qhidden"), noAnswer = await cut("bc1qnoanswer");
    expect(hidden).toContain("hidden this wallet is private on Parasite");
    expect(noAnswer).toContain("aren't in right now");
    for (const text of [hidden, noAnswer]) expect(text).not.toMatch(/\d sats/);
    expect(await renderAddress("bc1qnoanswer")).toContain("13.30T total work");
  });

  it("finds a wallet typed in capitals", async () => {
    expect(await cut("BC1QVETERAN")).toContain("~2,125,000 sats");
  });

  it("doesn't round a home miner's first shares down to nothing", () => {
    const current = { workDiff: 12_345_678, bestDiff: 1, blocks: 2, workRank: 6_000, diffRank: 1, blocksRank: 1, participants: 6_183 };
    const html = stakeSection(roundStake({ rounds: { current, finished: [] }, potW: 500, potBlocks: 9, btcUsd: 100_000, orders: [] }), 0);
    expect(html).toContain("<strong>12.35M</strong>, is <strong>&lt;0.01%</strong> of everyone's");
    expect(html).toContain("after the pool's last block.</p>");
    expect(html).not.toContain("Rental-based");
  });

  it("shows what running rentals alone are worth, when there are any", () => {
    const current = { workDiff: 5 * T, bestDiff: 1, blocks: 100, workRank: 1, diffRank: 1, blocksRank: 1, participants: 6_183 };
    const orders = [{ status: "active" as const, requestedPhd: 200, deliveredPhd: 100, progressPercent: 50 }];
    const html = stakeSection(roundStake({ rounds: { current, finished: [] }, potW: 500, potBlocks: 200, btcUsd: 100_000, orders }), 958_527);
    // 100 PHd is 2.01T of the 5T: 0.402% of the pot.
    expect(html.split("Rental-based estimate")[1]).toContain("~854,250 sats");
    expect(html).toContain("the part of your cut that comes from <strong>100 PHd</strong> of rented work on this block");
  });

  it("is the same number in the Profile", async () => {
    expect((await getPoolHeadline("bc1qveteran")).stake).toEqual({ sats: 2_125_000, usd: 2_125, pct: 1, status: "ok" });
    expect((await getPoolHeadline("bc1qretired")).stake).toEqual({ sats: 0, usd: 0, pct: 0, status: "ok" });
    expect((await getPoolHeadline("bc1qhidden")).stake.status).toBe("private");
    expect((await getPoolHeadline("bc1qnoanswer")).stake.status).toBe("unknown");
  });
});
