import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { publicNamesFor } = vi.hoisted(() => ({ publicNamesFor: vi.fn(async (_: readonly string[]) => new Map<string, string>()) }));
vi.mock("../profile/names.js", async (original) => ({ ...(await original<object>()), publicNamesFor }));
vi.mock("../services/winners.js", async (original) => ({ ...(await original<object>()), getAddressResolver: async () => () => null }));

import type { MinerRounds, RoundMiner } from "../data/parasite.js";
import { sumWork, type LiveRound, type MinerRanks } from "../services/miner-ranks.js";
import { isLiveBoard, loadBoards, minerBoardCard, renderBoardRows, renderYou, shownAddresses, whoIs } from "./miner-board.js";

const T = 1e12, G = 1e9;
const ME = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const LIVE: LiveRound = { lastFound: 958527, workDiff: 494.52 * T };
const m = (address: string, workDiff: number, bestDiff = 1 * T, blocks = 100): RoundMiner => ({ address, workDiff, bestDiff, blocks });

const WORK = [m("bc1q...858s", 7.08 * T, 55.27 * T, 23_496), m("bc1q...f3t4", 5.67 * T, 3.68 * T, 20_489)];
const PAST = [m("bc1q...6j8q", 24 * T), m("bc1q...858s", 0.5 * T)];
const mine: MinerRounds = {
  current: { workDiff: 5.67 * T, bestDiff: 3.68 * T, blocks: 20_489, workRank: 17, diffRank: 59, blocksRank: 1184, participants: 6182 },
  finished: [],
};
const ranks = (over: Partial<MinerRanks> = {}): MinerRanks => ({
  live: async () => LIVE,
  list: async () => WORK,
  allTime: async () => sumWork(WORK, [PAST], 530 * T),
  participants: async () => 6182,
  blockNo: async () => 6,
  miner: async () => mine,
  ...over,
});
const card = async (r = ranks()) => minerBoardCard(await loadBoards(LIVE, r));
/** One panel's HTML. */
const panel = (html: string, board: string) => html.split(`id="mbp-${board}"`)[1]!.split("role=\"tabpanel\"")[0]!;
/** Your line for one tab, as text. */
const line = (html: string, board: string) =>
  (html.split(`data-for="${board}"`)[1] ?? "").split('class="mbpart"')[0]!.split("</div>")[0]!.replace(/^[^>]*>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("the window", () => {
  it("opens on total work for this block, with the other three a tab away", async () => {
    const html = await card();
    expect(html.match(/role="tab" id="mbt-(\w+)"/g)).toHaveLength(4);
    expect(html).toContain(`data-board="work" aria-controls="mbp-work" aria-selected="true"`);
    expect(html.match(/role="tabpanel"[^>]* hidden>/g)).toHaveLength(3);
    expect(panel(html, "work")).toContain("block #6");
    expect(panel(html, "work")).toContain("6,182 miners so far");
    expect(panel(html, "work")).toContain(`<td>7.08T</td><td class="x">1.43%</td><td class="x">55.27T</td><td class="x">23,496</td>`);
  });

  it("adds earlier blocks to the all-time tab and shows which part is which", async () => {
    const html = panel(await card(), "alltime");
    expect(html).toContain("the pool's 1 found block, plus block #6 so far");
    // 858s: 7.08T now + 0.5T before. 6j8q did nothing on this block, f3t4 nothing before it.
    expect(html).toContain(`<td>7.58T</td><td class="x">1.43%</td><td class="x">7.08T</td><td class="x">500.00G</td>`);
    expect(html).toContain(`<td>24.00T</td><td class="x">4.53%</td><td class="x">—</td><td class="x">24.00T</td>`);
    expect(html).toContain(`<td>5.67T</td><td class="x">1.07%</td><td class="x">5.67T</td><td class="x">—</td>`);
  });

  it("doesn't call it zero when a miner is only below a full list", async () => {
    const live = [...WORK, ...Array.from({ length: 997 }, (_, i) => m(`bc1q...f${i}`, 19.08 * G))];
    const html = panel(await card(ranks({ allTime: async () => sumWork(live, [PAST], 530 * T) })), "alltime");
    expect(html).toContain(`<td>24.00T</td><td class="x">4.53%</td><td class="x">&lt;19.08G</td>`);
    expect(html).toContain("never more than 19.08G");
  });

  it("carries the top 100 and offers the rest", async () => {
    const list = Array.from({ length: 250 }, (_, i) => m(`bc1q...${1000 + i}`, (300 - i) * G));
    const html = await card(ranks({ list: async () => list }));
    expect(panel(html, "work").match(/<tr data-a=/g)).toHaveLength(100);
    expect(panel(html, "work")).toContain("Show all 250");
    expect(panel(await card(), "work")).not.toContain("Show all");
    expect((await renderBoardRows("work", ranks({ list: async () => list }))).match(/<tr data-a=/g)).toHaveLength(250);
  });

  it("says so in the one tab that failed, and shows the rest", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await card(ranks({ list: async (b) => { if (b === "diff") throw new Error("503"); return WORK; } }));
    expect(panel(html, "diff")).toContain("Parasite didn't answer");
    expect(panel(html, "work")).toContain("7.08T");
    // Slow counts as failed: one stuck list can't hold the page up.
    const v = await loadBoards(LIVE, ranks({ allTime: () => new Promise(() => {}) }), 20);
    expect(v.allTime).toBeNull();
    expect(v.lists.work).toEqual(WORK);
    quiet.mockRestore();
  });

  it("explains the gaps right after a block is found", async () => {
    const html = await card(ranks({ allTime: async () => null, blockNo: async () => null, participants: async () => null, list: async () => [] }));
    expect(panel(html, "alltime")).toContain("just found a block");
    expect(panel(html, "work")).toContain("No work on this block yet");
    expect(panel(html, "work")).toContain("Everyone's work on this block");
  });

  it("escapes whatever Parasite sends as an address", async () => {
    const html = await card(ranks({ list: async () => [m(`"><img src=x>`, 1 * T)] }));
    expect(html).not.toContain("<img");
  });

  it("looks up names only for the rows it shows", async () => {
    const v = await loadBoards(LIVE, ranks());
    expect(new Set(shownAddresses(v))).toEqual(new Set(["bc1q...858s", "bc1q...f3t4", "bc1q...6j8q"]));
  });
});

describe("you", () => {
  it("gives your exact rank on every tab, and who's right above you", async () => {
    const html = await renderYou({ address: ME }, ranks());
    expect(html).toContain(`data-me="bc1q...f3t4"`);
    expect(line(html, "work")).toBe("#17 of 6,182 miners 5.67T 1.15% of the pool's work 1.41T behind bc1q...858s Show me in the list");
    expect(line(html, "alltime")).toBe("#3 among public miners 5.67T all of it on this block 1.91T behind bc1q...858s Show me in the list");
    expect(line(html, "diff")).toContain("#59 of 6,182 miners 3.68T");
    expect(line(html, "loyalty")).toContain("#1,184 of 6,182 miners 20,489 blocks 3,007 blocks behind bc1q...858s");
  });

  it("splits a veteran's total, and leads with the leader", async () => {
    const html = await renderYou({ address: ME }, ranks({ miner: async () => ({ ...mine, current: { ...mine.current!, workRank: 1 }, finished: [{ height: 958527, workDiff: 30 * T }] }) }));
    expect(line(html, "work")).toContain("in the lead");
    expect(line(html, "alltime")).toContain("35.67T 5.67T on this block, 30.00T before it");
  });

  it("shows a home miner's small numbers without claiming an all-time rank it can't know", async () => {
    const live = [...WORK, ...Array.from({ length: 997 }, (_, i) => m(`bc1q...f${i}`, 19 * G))];
    const html = await renderYou({ address: ME }, ranks({
      list: async () => live,
      allTime: async () => sumWork(live, [PAST], 530 * T),
      miner: async () => ({ ...mine, current: { ...mine.current!, workDiff: 412.5e6, workRank: 4021 } }),
    }));
    expect(line(html, "work")).toBe("#4,021 of 6,182 miners 412.50M &lt;0.01% of the pool's work");
    expect(line(html, "alltime")).toBe("below #1,000 among public miners 412.50M all of it on this block");
  });

  it("is honest when there's nothing to rank", async () => {
    expect(await renderYou({ address: ME }, ranks({ miner: async () => "private" }))).toContain("private on Parasite");
    const never = await renderYou({ address: ME }, ranks({ miner: async () => ({ current: null, finished: [] }) }));
    expect(never).toContain("No work from this address yet");
    expect(never).toMatch(/<form class="mbask">/);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await renderYou({ address: ME }, ranks({ miner: async () => { throw new Error("503"); } }))).toContain("didn't answer");
    quiet.mockRestore();
  });

  it("keeps an all-time rank for someone who's sitting this block out", async () => {
    const html = await renderYou({ address: ME }, ranks({ miner: async () => ({ current: null, finished: [{ height: 958527, workDiff: 9 * T }] }) }));
    expect(line(html, "work")).toBe("No work on this block yet.");
    expect(line(html, "alltime")).toContain("#2 among public miners 9.00T none of it on this block");
  });

  it("asks a guest for their address", async () => {
    expect(await renderYou(null)).toMatch(/<form class="mbask">[\s\S]*Where do you rank\?/);
    const typo = await renderYou({ typo: `bc1q...f3t4"><img src=x>` });
    expect(typo).toContain("That isn't a full bitcoin address");
    expect(typo).toContain(`value="bc1q...f3t4&quot;&gt;&lt;img src=x&gt;"`); // still there to fix
  });
});

describe("whoIs", () => {
  const nobody = async () => null;
  it("takes any address the pool pays, and catches typos", async () => {
    expect(await whoIs(` ${ME.toUpperCase()} `, nobody)).toEqual({ address: ME });
    expect(await whoIs("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy", nobody)).toEqual({ address: "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy" });
    for (const typo of [ME.replace("w508", "w509"), "bc1q...f3t4", "<script>"]) expect(await whoIs(typo, nobody)).toEqual({ typo });
  });
  it("falls back to whoever is signed in", async () => {
    expect(await whoIs("", async () => ME)).toEqual({ address: ME });
    expect(await whoIs("", nobody)).toBeNull();
  });
});

describe("routes", () => {
  let server: Server, base = "";
  beforeAll(async () => {
    const { createServer } = await import("./server.js");
    server = createServer().listen(0);
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("never lets a cache keep one person's rank", async () => {
    const res = await fetch(`${base}/overview/you`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).toContain("Where do you rank?");
  });

  it("only has rows for the boards Parasite lists", async () => {
    expect(["work", "diff", "loyalty"].every(isLiveBoard)).toBe(true);
    expect(["alltime", "toString", "", undefined].some(isLiveBoard)).toBe(false);
    expect((await fetch(`${base}/overview/board/alltime`)).status).toBe(404);
  });
});
