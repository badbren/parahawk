import { describe, expect, it, vi } from "vitest";

const { orders } = vi.hoisted(() => ({ orders: [] as Array<{ address: string }> }));
vi.mock("../data/parasite.js", async (original) => ({ ...(await original<object>()), getRouterOrders: async () => orders }));
vi.mock("./pool-blocks.js", () => ({ finishedRounds: async () => ({ finders: ["bc1qfinder00000000000006j8q", "bc1qrenter1111111111111l3kv"] }) }));

import { getAddressResolver } from "./winners.js";

describe("getAddressResolver", () => {
  it("links a masked miner to the renter or block finder it fits", async () => {
    orders.splice(0, Infinity, { address: "bc1qrenter1111111111111l3kv" }, { address: "bc1qrenter1111111111111l3kv" });
    const resolve = await getAddressResolver();
    expect(resolve("bc1q...l3kv")).toBe("bc1qrenter1111111111111l3kv");
    expect(resolve("bc1q…l3kv")).toBe("bc1qrenter1111111111111l3kv");
    expect(resolve("bc1q...6j8q")).toBe("bc1qfinder00000000000006j8q");
    expect(resolve("bc1q...zzzz")).toBeNull();
  });

  it("doesn't guess: two that fit, or a different kind of address, stay masked", async () => {
    orders.splice(0, Infinity, { address: "bc1qoneoneoneoneoneone0abcd" }, { address: "bc1qtwotwotwotwotwotwo0abcd" }, { address: "bc1pthree000000000000000efgh" }, { address: "3legacyAddress000000000wxyz" });
    const resolve = await getAddressResolver();
    expect(resolve("bc1q...abcd")).toBeNull();
    expect(resolve("bc1q...efgh")).toBeNull();
    expect(resolve("bc1p...efgh")).toBe("bc1pthree000000000000000efgh");
    expect(resolve("3leg...wxyz")).toBeNull(); // no wallet page for these
  });
});
