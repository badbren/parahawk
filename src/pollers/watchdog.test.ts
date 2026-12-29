import { afterEach, describe, expect, it, vi } from "vitest";
import type { RefineryOrder } from "../data/types.js";
import type { Store, WatchSubscription } from "../db/types.js";

const { wallet, alerts } = vi.hoisted(() => ({ wallet: { orders: [] as RefineryOrder[] | null }, alerts: [] as Array<{ kind: string; orderId: string }> }));
vi.mock("../data/parasite.js", () => ({ getUserStats: async () => wallet }));
vi.mock("../events.js", () => ({ bus: { emitWatchAlert: (a: { kind: string; orderId: string }) => { alerts.push(a); } } }));

import { checkWatches } from "./watchdog.js";

const order = (id: string, status: RefineryOrder["status"], progressPercent = 50): RefineryOrder =>
  ({ id, status, requestedPhd: 5, deliveredPhd: 2, hashratePhs: 1, bestShare: 1e9, progressPercent });

/** One watched wallet whose alert memory survives between checks, as in the database. */
function watching() {
  const sub: WatchSubscription = { id: 1, discordUserId: "u", channelId: "c", address: "bc1qwatched" };
  const store = { listWatches: async () => [sub], updateWatchState: async (_: number, p: Partial<WatchSubscription>) => { Object.assign(sub, p); } } as unknown as Store;
  const check = async (orders: RefineryOrder[] | null) => { wallet.orders = orders; alerts.length = 0; await checkWatches(store); return alerts.map((a) => `${a.kind} ${a.orderId}`); };
  return Object.assign((...orders: RefineryOrder[]) => check(orders), { whileDown: () => check(null) });
}
afterEach(() => { vi.useRealTimers(); });

describe("order alerts", () => {
  it("celebrates an order once, when it fills", async () => {
    const check = watching();
    expect(await check(order("9", "active"))).toEqual([]);
    expect(await check(order("9", "fulfilled", 100))).toEqual(["fulfilled 9"]);
    expect(await check(order("9", "fulfilled", 100))).toEqual([]);
  });

  it("doesn't announce a new watch's old orders", async () => {
    const check = watching(), history = Array.from({ length: 31 }, (_, i) => order(String(i), "fulfilled", 100));
    expect(await check(...history)).toEqual([]);
    expect(await check(...history, order("40", "active"))).toEqual([]);
    expect(await check(...history, order("40", "fulfilled", 100))).toEqual(["fulfilled 40"]);
  });

  it("remembers what it knew through an outage: nothing repeated, nothing missed", async () => {
    const check = watching();
    await check(order("1", "active"), order("2", "active"));
    expect(await check(order("1", "fulfilled", 100), order("2", "active"))).toEqual(["fulfilled 1"]);
    expect(await check.whileDown()).toEqual([]);
    expect(await check(order("1", "fulfilled", 100), order("2", "fulfilled", 100))).toEqual(["fulfilled 2"]);
  });

  it("warns once about an order stuck at 0% for over two hours, paid or not", async () => {
    vi.useFakeTimers({ now: 0 });
    const check = watching();
    expect(await check(order("7", "pending", 0), order("8", "active", 0))).toEqual([]);
    vi.setSystemTime(2 * 3_600_000 + 1);
    expect(await check(order("7", "pending", 0), order("8", "active", 0))).toEqual(["stuck 7", "stuck 8"]);
    expect(await check(order("7", "pending", 0), order("8", "active", 3))).toEqual([]);
  });
});
