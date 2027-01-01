import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PARASITE_BASE_URL = "https://parasite.test";
  process.env.MEMPOOL_BASE_URL = "https://mempool.test/api";
});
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
/** What the lifetime counter says, in T: a little more than the blocks below add up to. 13.3T for the rest. */
const COUNTER: Record<string, number> = { bc1qnewcomer: 5.2, bc1qretired: 7.3 };
/** 5T on this block (1% of the pool's 500T). */
const row = (total_work: number, blocks_participated = 20_489) => ({ rank: 59, blocks_rank: 1184, work_rank: 17, total_participants: 6183, top_diff: 3.68 * T, blocks_participated, total_work });
const EARLIER = [{ block_height: 958527, total_work: 4 * T, is_winner: true }, { block_height: 958212, total_work: 3 * T }, { block_height: 954873, total_work: 0.05 * T }];
/** Every block the pool has found, for someone who was there for all of them. */
const ALL_FIVE = [958527, 958212, 954873, 945601, 938713].map((block_height) => ({ block_height, total_work: T, is_winner: block_height === 954873 }));
/** Their badges name the first three and only count the rest. */
const BADGES = { block: { total: 5, bucket: { count: 2 }, unique: [{ blockheight: 938713 }, { blockheight: 945601 }, { blockheight: 954873 }] }, block_winner: { total: 1, unique: [{ blockheight: 954873 }] } };
/** One running (40 of 100 PHd), one done, one small, and one that was never paid. */
const rental = (id: number, status: string, requested: number, delivered: number) => ({ id, status, username: "bc1qoldtimer.refinery", requested_hash_days: requested * 1e15, delivered_hash_days: delivered * 1e15, hashrate: 0, best_share: 1e9 });
const RENTALS = [rental(9, "active", 100, 40), rental(8, "fulfilled", 60, 60), rental(7, "fulfilled", 0.25, 0.25), rental(6, "expired", 500, 0)];
const WALLETS: Record<string, [status: number, body: unknown]> = {
  bc1qveteran: [200, { current_round: row(5 * T), history: EARLIER }],
  bc1qnewcomer: [200, { current_round: row(5 * T), history: [] }],
  bc1qretired: [200, { current_round: null, history: EARLIER }],
  bc1qoldtimer: [200, { current_round: row(5 * T), history: ALL_FIVE }],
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
  if (p.startsWith("/api/account/")) return json({ account: { total_diff: (COUNTER[p.split("/").at(-1)!] ?? 13.3) * T, metadata: { block_count: 60_000, badges: { types: /oldtimer|hidden/.test(p) ? BADGES : {} } } } });
  const renter = new URL(url).searchParams.get("address");
  if (p === "/api/refinery/orders") return renter === "bc1qnoanswer" ? json({}, 503) : json(renter === "bc1qoldtimer" ? RENTALS : []);
  if (p === "/api/highest-diff") return json([]);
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
    expect(text).toContain("Total Work on parasite.space says 13.30T . That counter runs a little high");
    // What their lifetime 13.3T would have made of it.
    expect(text).not.toContain("5,652,500");
  });

  it("is the same for someone with the same work on this block and nothing before it", async () => {
    const text = await cut("bc1qnewcomer");
    expect(text).toContain("~2,125,000 sats");
    expect(text).not.toContain("left out");
  });

  it("says how much of a wallet's total work was done on this block", async () => {
    const card = async (a: string) => (await renderAddress(a)).split("Lifetime work")[1]!.split('<div class="card">')[0]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(await card("bc1qnewcomer")).toBe("259 PHd 5.20T total work · all of it on this block");
    expect(await card("bc1qveteran")).toBe("662 PHd 13.30T total work · 41% of it on this block"); // 5T of the 12.05T on record
    expect(await card("bc1qretired")).toBe("363 PHd 7.30T total work · none of it on this block");
    for (const a of ["bc1qhidden", "bc1qnoanswer"]) expect(await card(a)).toMatch(/total work$/);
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
    expect(html).not.toContain("rentals running now");
  });

  it("doesn't blame Parasite's counter while a block it just found is still being added up", () => {
    const current = { workDiff: 0.001 * T, bestDiff: 1, blocks: 2, workRank: 1, diffRank: 1, blocksRank: 1, participants: 900 };
    const html = (finished: { height: number; workDiff: number; won: boolean }[]) =>
      stakeSection(roundStake({ rounds: { current, finished }, potW: 0.05, potBlocks: 2, btcUsd: 100_000, orders: [] }), 990_000, 6.08 * T);
    expect(html([])).not.toContain("parasite.space says"); // their 5.85T on it isn't listed yet
    expect(html([{ height: 990_000, workDiff: 5.85 * T, won: false }])).toContain("parasite.space says <strong>6.08T</strong>");
  });

  it("shows what running rentals alone are worth, when there are any", () => {
    const current = { workDiff: 5 * T, bestDiff: 1, blocks: 100, workRank: 1, diffRank: 1, blocksRank: 1, participants: 6_183 };
    const orders = [{ status: "active" as const, requestedPhd: 200, deliveredPhd: 100, progressPercent: 50 }];
    const html = stakeSection(roundStake({ rounds: { current, finished: [] }, potW: 500, potBlocks: 200, btcUsd: 100_000, orders }), 958_527);
    // 100 PHd is 2.01T of the 5T: 0.402% of the pot.
    expect(html.split("From rentals running now")[1]).toContain("~854,250 sats");
    expect(html).toContain("from the <strong>100 PHd</strong> your active Refinery orders have delivered so far");
  });

  it("counts the rentals that were paid for, everywhere, and sets the rest apart", async () => {
    const text = (await renderAddress("bc1qoldtimer")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Rental orders 3 1 active now");
    expect(text).toContain("Work ordered 160 PHd 3 orders · 1 more never paid");
    expect(text).toContain("63 % fill"); // 100.25 of the 160.25 PHd paid for
    expect(text).toContain("7 Refinery fulfilled 0.25 PHd");
    expect(text).toContain("From rentals running now · part of the cut above ~341,700 sats"); // 40 PHd = 0.804T of 500T
    expect(text).toContain("from the 40 PHd your active Refinery orders have delivered so far");
    const p = await getPoolHeadline("bc1qoldtimer");
    expect(p).toMatchObject({ refineryOrders: 3, activeOrders: 1 });
    expect(p.rentalStake!.sats).toBeCloseTo(341_700, 0);
  });

  it("doesn't call it 'no orders' when Parasite just didn't answer", async () => {
    const rentals = async (a: string) => (await renderAddress(a)).split('id="rentals"')[1]!.split("<h2")[0]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const down = await rentals("bc1qnoanswer"), none = await rentals("bc1qnewcomer");
    expect(down).toContain("Parasite didn't share this wallet's orders just now");
    expect(down).not.toMatch(/no orders|0 sats|0 PHd/);
    expect(none).toContain("no orders");
  });

  it("is the same number in the Profile", async () => {
    expect((await getPoolHeadline("bc1qveteran")).stake).toEqual({ sats: 2_125_000, usd: 2_125, pct: 1, status: "ok" });
    expect((await getPoolHeadline("bc1qretired")).stake).toEqual({ sats: 0, usd: 0, pct: 0, status: "ok" });
    expect((await getPoolHeadline("bc1qhidden")).stake.status).toBe("private");
    expect((await getPoolHeadline("bc1qnoanswer")).stake.status).toBe("unknown");
    expect((await getPoolHeadline("bc1qnewcomer")).work).toEqual({ totalDiff: 5.2 * T, thisBlock: 1 });
    expect((await getPoolHeadline("bc1qhidden")).work).toEqual({ totalDiff: 13.3 * T, thisBlock: null });
  });
});

describe("blocks this wallet is in", () => {
  const blocks = async (address: string) => {
    const html = await renderAddress(address), text = (x: string) => x.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return { card: text(html.split("Blocks contributed")[1]!.split('<div class="card">')[0]!), found: text(html.split("Blocks found")[1]!.split('<div class="card">')[0]!), list: text((html.split('id="blocks">')[1] ?? "").split("<h2")[0]!) };
  };

  it("lists every found block they worked on, not just the three their badge names", async () => {
    const b = await blocks("bc1qoldtimer");
    expect(b.list).toContain("Found 1 block outright. Worked on 5 blocks the pool found. Click a height");
    expect(b.list).toContain("#958,527 #958,212 🥇 #954,873 #945,601 #938,713");
    expect(b.card).toMatch(/^5 of the pool's found blocks · mined through 60,000 Bitcoin blocks/);
    expect(b.found).toMatch(/^1 /);
  });

  it("falls back to the badges for a private wallet, and says the list is short", async () => {
    const b = await blocks("bc1qhidden");
    expect(b.list).toContain("Worked on 5 blocks the pool found (Parasite names only the first few).");
    expect(b.list).toContain("🥇 #954,873 #945,601 #938,713");
    expect(b.card).toMatch(/^5 /);
  });

  it("leaves the list out for someone who has only worked on this block", async () => {
    const b = await blocks("bc1qnewcomer");
    expect(b.list).toBe("");
    expect(b.card).toMatch(/^0 of the pool's found blocks/);
  });
});
