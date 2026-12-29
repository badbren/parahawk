import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.PARASITE_BASE_URL = "https://parasite.test"; });

import { getWalletOrders, orderBookReader } from "./parasite.js";

interface Row { id: number; status: string; username: string; requested_hash_days: number | null; delivered_hash_days: number; hashrate: number; best_share: number | null }
const row = (id: number, over: Partial<Row> = {}): Row => ({
  id, status: "fulfilled", username: `bc1qwallet${id % 7}.refinery`, requested_hash_days: 2e15, delivered_hash_days: 2e15, hashrate: 0, best_share: 5e9, ...over,
});

/** A stand-in for Parasite's feed: newest first, 500 a call, `cursor` = ids below it. Records what was asked. */
function feed(rows: Row[]) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    asked.push(q.get("cursor") ?? "newest");
    expect(q.get("kind")).toBe("bucket");
    const below = Number(q.get("cursor") ?? Infinity), who = q.get("address");
    const page = [...rows].sort((a, b) => b.id - a.id).filter((r) => r.id < below && (!who || r.username.split(".")[0] === who)).slice(0, Number(q.get("limit")));
    return new Response(JSON.stringify(page));
  }));
  return asked;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("the order book", () => {
  // 4,300 orders with gaps in the ids, as the real one has.
  const history = () => Array.from({ length: 4_800 }, (_, i) => i + 1).filter((id) => id % 10 !== 3).map((id) => row(id));

  it("reads the whole history once, every order in it, newest first", async () => {
    const rows = history();
    const asked = feed(rows);
    const book = await orderBookReader()();
    expect(book.map((o) => Number(o.id))).toEqual(rows.map((r) => r.id).reverse());
    expect(asked[0]).toBe("newest");
    expect(asked.length).toBeLessThanOrEqual(11);
  });

  it("after that re-reads only the newest page, and still sees what changed", async () => {
    const rows = history();
    rows.find((r) => r.id === 4_799)!.status = "active";
    const asked = feed(rows), read = orderBookReader();
    await read();
    asked.length = 0;
    rows.find((r) => r.id === 4_799)!.status = "fulfilled";
    rows.push(row(4_801, { status: "active" }));
    const book = await read();
    expect(asked).toEqual(["newest"]);
    expect(book).toHaveLength(rows.length);
    expect(book.slice(0, 3).map((o) => [o.id, o.status])).toEqual([["4801", "active"], ["4800", "fulfilled"], ["4799", "fulfilled"]]);
  });

  it("reads back to an order that was still running, however far that is", async () => {
    const rows = history();
    const old = rows.find((r) => r.id === 3_900)!;
    old.status = "active";
    const asked = feed(rows), read = orderBookReader();
    await read();
    asked.length = 0;
    old.status = "cancelled";
    expect((await read()).find((o) => o.id === "3900")!.status).toBe("cancelled");
    expect(asked.length).toBeLessThanOrEqual(3);
    asked.length = 0;
    await read(); // finished now, so nothing that far back is read again
    expect(asked).toEqual(["newest"]);
  });

  it("names the wallet, and doesn't count an unpaid or stopped order as running", async () => {
    feed([
      row(5, { status: "active", username: "bc1qrenter.refinery", requested_hash_days: 10e15, delivered_hash_days: 4e15, hashrate: 12e15 }),
      row(4, { status: "in_mempool", username: "bc1qrenter.garage", delivered_hash_days: 0 }),
      row(3, { status: "expired", delivered_hash_days: 0 }),
      row(2, { status: "disconnected" }),
      row(1, { status: "something new" }),
    ]);
    const book = await orderBookReader()();
    expect(book[0]).toEqual({ id: "5", address: "bc1qrenter", status: "active", requestedPhd: 10, deliveredPhd: 4, hashratePhs: 12, bestShare: 5e9, progressPercent: 40, provider: "Refinery" });
    expect(book.map((o) => o.status)).toEqual(["active", "pending", "expired", "cancelled", "pending"]);
    expect(book[1]!.address).toBe("bc1qrenter");
  });

  it("fails as a whole when a page is missing, rather than pass off part of it as everything", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url.includes("cursor=") ? new Response("{}", { status: 502 }) : new Response(JSON.stringify(Array.from({ length: 500 }, (_, i) => row(2_000 - i))))));
    await expect(orderBookReader()()).rejects.toThrow("HTTP 502");
  });
});

describe("getWalletOrders", () => {
  it("gets one wallet's orders, all of them, even past one page", async () => {
    const mine = Array.from({ length: 1_203 }, (_, i) => row(i * 2 + 1, { username: "bc1qbig.refinery" }));
    feed([...mine, row(2_500)]);
    const orders = await getWalletOrders("bc1qbig");
    expect(orders).toHaveLength(1_203);
    expect(new Set(orders.map((o) => o.id)).size).toBe(1_203);
    expect(orders[0]).not.toHaveProperty("address");
  });
});
