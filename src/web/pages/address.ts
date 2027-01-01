import { renderPage } from "../layout.js";
import { getUserStats, wasPaid } from "../../data/parasite.js";
import { getOverview } from "../../services/overview.js";
import { getStore } from "../../db/index.js";
import { computeOdometer } from "../../math/work.js";
import { oddsForWork } from "../../math/odds.js";
import { potMathFromOverview } from "../../services/potmath.js";
import { getBravocadoFloor } from "../../services/bravocado.js";
import { minerOrNull } from "../../services/miner-ranks.js";
import { roundStake, workSplit, type RoundStake } from "../../services/round-stake.js";
import { BADGE_DEFS } from "../../data/badges.js";
import { profilePath, walletNames } from "../addr.js";
import {
  fmtHashrate,
  fmtDiff,
  fmtPhd,
  fmtPct,
  fmtInt,
  fmtUsd,
  fmtSats,
  fmtThisBlock,
  fmtWork,
  jsonForScript,
  esc,
} from "../format.js";
import type { AddressSnapshot } from "../../db/types.js";

function isBc1(addr: string): boolean {
  return /^bc1[0-9a-z]{6,87}$/i.test(addr);
}

function pct(p: number): string {
  const v = p * 100;
  if (v >= 99.99) return "≈100%";
  if (v > 0 && v < 0.01) return "<0.01%";
  return `${v.toFixed(v < 1 ? 2 : 1)}%`;
}

function orderRows(
  orders: { id: string; status: string; requestedPhd: number; deliveredPhd?: number; hashratePhs: number; bestShare: number; progressPercent: number; provider?: string }[] | null,
): string {
  if (!orders) return `<tr><td colspan="6" class="dim">Parasite didn't share this wallet's orders just now. Try again in a minute.</td></tr>`;
  if (orders.length === 0) return `<tr><td colspan="6" class="dim">no orders</td></tr>`;
  return orders
    .slice()
    .sort((a, b) => b.requestedPhd - a.requestedPhd)
    .map((o) => {
      const statusColor = o.status === "fulfilled" ? "green" : o.status === "expired" || o.status === "cancelled" ? "red" : "amber";
      const prov = o.provider ?? "UNKNOWN";
      return `<tr>
        <td>${esc(o.id)}</td>
        <td class="${prov === "Refinery" ? "green" : "dim"}">${esc(prov)}</td>
        <td class="${statusColor}">${o.status}</td>
        <td>${fmtPhd(o.requestedPhd)}</td>
        <td>${fmtDiff(o.bestShare)}</td>
        <td><div class="bar"><span style="width:${Math.min(100, o.progressPercent)}%"></span></div> ${o.progressPercent}%</td>
      </tr>`;
    })
    .join("");
}

/**
 * "Your cut if the pot cracked right now", from this wallet's work on the block
 * being mined now and nothing earlier (services/round-stake.ts). `lastFound` is
 * the height of the pool's last found block, 0 when unknown. `counter` is
 * Parasite's own total for the wallet: where it doesn't match the work counted
 * here, the note says why.
 */
export function stakeSection(st: RoundStake, lastFound: number, counter: number | null = null): string {
  const share = st.roundPct > 0 && st.roundPct < 0.01 ? "&lt;0.01%" : `${st.roundPct.toFixed(2)}%`;
  const usd = (n: number, size: number) => (n > 0 ? ` <span class="dim" style="font-size:${size}px">≈ ${fmtUsd(n)}</span>` : "");
  const [value, sub] =
    st.status === "private"
      ? [`<span class="dim">hidden</span>`, `this wallet is private on Parasite, so its work on this block isn't public. If it's yours, put the number from your parasite.space dashboard into the <a href="/potmath#calc">calculator</a>.`]
      : st.status === "unknown"
        ? [`<span class="dim">–</span>`, "Parasite's numbers for this wallet aren't in right now. Try again in a minute."]
        : st.roundWorkDiff > 0
          ? [`~${fmtInt(st.stakeSats)} sats${usd(st.stakeUsd, 20)}`, `your work on this block, <strong>${fmtWork(st.roundWorkDiff)}</strong>, is <strong>${share}</strong> of everyone's (${fmtDiff(st.wDiff)}), so that's your share of the pot.`]
          : ["0 sats", "no work on this block yet."];
  const note = st.status !== "ok" ? "" : `
<p class="muted-note">Counts only work done after the pool's last block${lastFound > 0 ? `, <strong>#${fmtInt(lastFound)}</strong>` : ""}.${
    st.earlierWorkDiff > 0 ? ` The <strong>${fmtWork(st.earlierWorkDiff)}</strong> this wallet did before that is left out.` : ""
  }${
    counter !== null && workSplit(counter, st).thisBlock && counter > (st.roundWorkDiff + st.earlierWorkDiff) * 1.01
      ? ` Total Work on parasite.space says <strong>${fmtWork(counter)}</strong>. That counter runs a little high, so this goes by Parasite's block-by-block records, yours and everyone's.`
      : ""
  }</p>`;
  const rental = !(st.rentalRoundPhd > 0) ? "" : `
<div class="card" style="margin-top:12px"><div class="k">🏭 From rentals running now <span class="dim">· part of the cut above</span></div><div class="v">~${fmtInt(st.rentalStakeSats)} sats${usd(st.rentalStakeUsd, 18)}</div><div class="sub">from the <strong>${fmtPhd(st.rentalRoundPhd)}</strong> your active Refinery orders have delivered so far.</div></div>`;
  return `
<h2>Your stake in this pot <span class="dim" style="font-size:13px">· this block only</span></h2>
<div class="card" style="border-color:#33501f;background:#0d1408">
  <div class="k green">💰 Your cut if the pot cracked right now</div>
  <div class="v green">${value}</div>
  <div class="sub">${sub}</div>
</div>${note}${rental}`;
}

export async function renderAddress(addressRaw: string): Promise<string> {
  const address = addressRaw.trim();
  if (!isBc1(address)) {
    return renderPage({
      title: "Wallet",
      active: "",
      body: `<h1>Wallet stats</h1><p class="lead">"${esc(address)}" doesn't look like a bc1 address.</p><p>Paste a full <code>bc1…</code> address in the search box, or open one from the <a href="/board">Bravocados board →</a></p>`,
    });
  }

  const [o, u, rounds, hits, snaps, floor, names] = await Promise.all([
    getOverview(),
    getUserStats(address),
    minerOrNull(address),
    getStore().getHitsForAddress(address, 25).catch(() => []),
    getStore().getAddressSnapshots(address, 500).catch(() => [] as AddressSnapshot[]),
    getBravocadoFloor().catch(() => null),
    // The owner's Parahawk name, when they made a profile and left privacy off.
    walletNames([address]),
  ]);
  const ownerName = names.get(address) ?? null;

  // Record a snapshot of this visit so the hashrate timeline builds up over time
  // (Parasite has no historical per-address hashrate endpoint), and index this
  // wallet's badges for the /badges tab. Fire-and-forget.
  const store = getStore();
  void store.trackAddresses([address]).catch(() => {}); // index it from now on
  void store
    .insertAddressSnapshot({
      address,
      ts: Date.now(),
      hashrate: u.hashratePhs,
      bestDifficulty: u.bestDifficulty,
      totalWork: u.totalWorkDiff,
    })
    .catch(() => {});
  if (u.badges && Object.keys(u.badges).length > 0) {
    void store.upsertAccountBadges({ address, badges: u.badges, updatedAt: Date.now() }).catch(() => {});
  }

  const odo = computeOdometer(u.totalWorkDiff, u.bestDifficulty, o.pool.networkDifficulty);
  const odds = oddsForWork(odo.lifetimePhd);
  const pm = potMathFromOverview(o);
  const btc = o.pool.btcPriceUsd;

  // Value of this wallet's cados at the live Bravocado ordinal floor (Satflow).
  const cadosWon = u.cadosWon ?? 0;
  const cadoValueBtc = floor && cadosWon > 0 ? cadosWon * floor.floorBtc : 0;
  const cadoValueUsd = btc > 0 ? cadoValueBtc * btc : 0;
  const cadoSub =
    cadosWon > 0 && floor
      ? `≈ ${cadoValueBtc.toFixed(4)} BTC${cadoValueUsd > 0 ? ` (~${fmtUsd(cadoValueUsd)})` : ""} at ${floor.floorBtc} BTC floor`
      : "10T+ shares that earned a Bravocado";

  // Your stake in the CURRENT pot. The math lives in services/round-stake.ts,
  // which the Profile's Parahawk section shares.
  const stake = roundStake({ rounds, potW: pm.W, potBlocks: o.potAge.blocks, btcUsd: btc, orders: u.orders ?? [] });
  const thisBlock = u.accountWorkDiff === null ? null : workSplit(u.accountWorkDiff, stake).thisBlock;
  const luck = odo.luckRatio >= 1.1 ? "🍀 luckier than expected" : odo.luckRatio <= 0.9 ? "🥲 below expectation" : "≈ on expectation";
  const luckClass = odo.luckRatio >= 1.1 ? "green" : odo.luckRatio <= 0.9 ? "red" : "amber";

  // ── achievements row ─────────────────────────────────────────────────────────
  // Earned badges that have detail on this page link to it (click to view).
  const BADGE_LINK: Record<string, string> = {
    refinery: "#rentals",
    block: "#blocks",
    block_winner: "#blocks",
    bravocado: "#hits",
  };
  const badges = u.badges ?? {};
  const badgeCells = BADGE_DEFS.map((b) => {
    const n = badges[b.key] ?? 0;
    const earned = n > 0;
    const href = earned ? BADGE_LINK[b.key] : undefined;
    const inner = `
      <div class="badge-ic">${b.emoji}</div>
      <div class="badge-nm">${esc(b.name)}</div>
      <div class="badge-ct">${earned ? (n > 1 ? `×${fmtInt(n)}` : "✓") : "—"}${href ? ` <span class="badge-go">view →</span>` : ""}</div>`;
    const cls = `badge ${earned ? "on" : "off"}${href ? " link" : ""}`;
    const title = `${esc(b.name)} — ${esc(b.howto)}`;
    return href
      ? `<a class="${cls}" href="${href}" title="${title}">${inner}</a>`
      : `<div class="${cls}" title="${title}">${inner}</div>`;
  }).join("");

  // The pool's found blocks this wallet worked on, from Parasite's per-block
  // records. Its badges stand in for a private wallet, or when Parasite doesn't
  // answer; they name only a wallet's first three blocks.
  const worked = rounds && rounds !== "private" ? rounds.finished.filter((r) => r.workDiff > 0) : null;
  const blockWinner = worked ? worked.filter((r) => r.won).map((r) => r.height) : (u.blockWinnerHeights ?? []);
  const blockPart = worked ? worked.map((r) => r.height) : (u.blockHeights ?? []);
  const blocksIn = worked ? worked.length : (u.blocksParticipated ?? blockPart.length);
  const winnerSet = new Set(blockWinner);
  const allBlocks = [...new Set([...blockWinner, ...blockPart])].sort((a, b) => b - a);
  const blocksSection =
    allBlocks.length > 0
      ? `
<h2 id="blocks">🧱 Blocks this wallet is in</h2>
<p class="muted-note">${blockWinner.length ? `🥇 Found <strong>${blockWinner.length}</strong> block${blockWinner.length === 1 ? "" : "s"} outright. ` : ""}Worked on <strong>${fmtInt(blocksIn)}</strong> block${blocksIn === 1 ? "" : "s"} the pool found${allBlocks.length < blocksIn ? " (Parasite names only the first few)" : ""}. Click a height to open it on mempool.space.</p>
<div class="blockchips">${allBlocks
          .map(
            (h) =>
              `<a class="bchip${winnerSet.has(h) ? " won" : ""}" href="https://mempool.space/block/${h}" target="_blank" rel="noopener">${winnerSet.has(h) ? "🥇 " : ""}#${fmtInt(h)}</a>`,
          )
          .join("")}</div>`
      : "";

  // ── rental spend ─────────────────────────────────────────────────────────────
  const hashprice = o.pool.hashpriceSatsPerPhd || 0;
  const delivered = (ord: { deliveredPhd?: number; requestedPhd: number; progressPercent: number }) =>
    ord.deliveredPhd ?? (ord.requestedPhd * ord.progressPercent) / 100;
  const orders = u.orders ?? [];
  const totalDeliveredPhd = orders.reduce((s, ord) => s + delivered(ord), 0);
  const totalRequestedPhd = orders.filter(wasPaid).reduce((s, ord) => s + ord.requestedPhd, 0);
  const neverPaid = orders.filter((x) => x.status === "expired").length;
  const spendSats = totalDeliveredPhd * hashprice;
  const spendUsd = btc > 0 ? (spendSats / 1e8) * btc : 0;
  const activeOrders = orders.filter((x) => x.status === "active").length;
  const lifetimeOrders = u.refineryOrderCount ?? 0;

  // ── charts data ──────────────────────────────────────────────────────────────
  const since14d = Date.now() - 14 * 86_400_000;
  const hrPoints = snaps
    .filter((s) => s.ts >= since14d)
    .sort((a, b) => a.ts - b.ts)
    .map((s) => ({ t: s.ts, v: Math.round(s.hashrate * 100) / 100 }));
  // include the live reading as the latest point
  hrPoints.push({ t: Date.now(), v: Math.round(u.hashratePhs * 100) / 100 });
  const diffPoints = (u.diffHistory ?? [])
    .slice()
    .sort((a, b) => a.ts - b.ts)
    .map((d) => ({ t: d.ts, v: d.diff }));
  const chartData = jsonForScript({ hr: hrPoints, diff: diffPoints });
  const haveHrHistory = hrPoints.length >= 3;

  const shortAddr = `${address.slice(0, 14)}…${address.slice(-8)}`;

  const body = `
<div class="wallethead">
  <div class="wh-l">
    <div class="k">Wallet · Parasite mining stats</div>
    <h1 style="margin:4px 0 6px">${esc(shortAddr)}${ownerName ? ` <span class="pname-h">(${esc(ownerName)})</span>` : ""}</h1>
    <div class="addr" style="word-break:break-all">${esc(address)}</div>
    ${u.lnAddress ? `<div class="muted-note" style="margin-top:4px">⚡ ${esc(u.lnAddress)}</div>` : ""}
  </div>
  <div class="wh-r">
    ${ownerName ? `<a class="chip" href="${esc(profilePath(address))}" data-ph-open="${esc(profilePath(address))}">👤 View ${esc(ownerName)}'s profile →</a>` : ""}
    ${u.uptime ? `<span class="chip">up ${esc(u.uptime)}</span>` : ""}
    ${u.workers ? `<span class="chip">${fmtInt(u.workers)} workers</span>` : ""}
    <span class="chip ${u.hashratePhs > 0 ? "green" : "dim"}">${u.hashratePhs > 0 ? `${fmtHashrate(u.hashratePhs)} live` : "idle"}</span>
  </div>
</div>

<h2>🏆 Achievements</h2>
<div class="badges">${badgeCells}</div>
<p class="muted-note">Parasite badges this wallet has earned. Highlighted = earned (with count); dim = not yet. <a href="/board">See who holds the most →</a></p>

<div class="grid statrow" style="margin-top:22px">
  <div class="card"><div class="k">🥑 Cados won</div><div class="v green">${fmtInt(cadosWon)}</div><div class="sub">${cadoSub}</div></div>
  <div class="card"><div class="k">🥇 Blocks found</div><div class="v">${fmtInt(blockWinner.length)}</div><div class="sub">shares that solved a block</div></div>
  <div class="card"><div class="k">⛏️ Blocks contributed</div><div class="v">${fmtInt(blocksIn)}</div><div class="sub">of the pool's found blocks${u.blockCount ? ` · mined through ${fmtInt(u.blockCount)} Bitcoin blocks` : ""}</div></div>
  <div class="card"><div class="k">🏭 Rental orders</div><div class="v">${fmtInt(lifetimeOrders)}</div><div class="sub">${activeOrders ? `${activeOrders} active now` : "lifetime Refinery orders"}</div></div>
</div>

<div class="grid statrow">
  <div class="card"><div class="k">Lifetime work</div><div class="v">${fmtPhd(odo.lifetimePhd)}</div><div class="sub">${fmtDiff(odo.totalWorkDiff)} total work${thisBlock === null ? "" : ` · ${fmtThisBlock(thisBlock)}`}</div></div>
  <div class="card"><div class="k">Best difficulty</div><div class="v">${fmtDiff(odo.bestDiff)}</div><div class="sub">${fmtPct(odo.bestDiffBlockPercent, 3)} of a block</div></div>
  <div class="card"><div class="k">Live hashrate</div><div class="v">${fmtHashrate(u.hashratePhs)}</div></div>
  <div class="card"><div class="k">Luck</div><div class="v ${luckClass}">${odo.luckRatio.toFixed(2)}×</div><div class="sub">${luck}</div></div>
</div>

${stakeSection(stake, pm.lastBlockFoundHeight, u.accountWorkDiff)}

${blocksSection}

<h2>📈 Hashrate — last 14 days</h2>
<div class="card">
  ${haveHrHistory
    ? `<div style="position:relative;height:240px"><canvas id="c_hr"></canvas></div>`
    : `<p class="muted-note" style="margin:6px 0">⏳ Parahawk is building this wallet's hashrate timeline from here on — Parasite doesn't publish per-wallet history, so it fills in as the wallet is polled. Check back. Live now: <span class="green">${fmtHashrate(u.hashratePhs)}</span>.</p>`}
</div>

<h2>⚡ Best share per block <span class="dim" style="font-size:13px">· recent</span></h2>
<div class="card">
  ${diffPoints.length >= 2
    ? `<div style="position:relative;height:240px"><canvas id="c_diff"></canvas></div>
       <p class="muted-note" style="margin:10px 0 0">Each point is this wallet's best share in a recent block (difficulty units). The 10T line is the Bravocado threshold.</p>`
    : `<p class="muted-note" style="margin:6px 0">No recent per-block shares reported for this wallet.</p>`}
</div>

<h2 id="rentals">🏭 Rental history &amp; spend</h2>
${u.orders ? `<div class="grid statrow">
  <div class="card"><div class="k">Estimated spend</div><div class="v">${fmtSats(spendSats)}</div><div class="sub">${spendUsd > 0 ? `≈ ${fmtUsd(spendUsd)} · ` : ""}~${Math.round(totalDeliveredPhd).toLocaleString("en-US")} PHd delivered @ live hashprice</div></div>
  <div class="card"><div class="k">Work ordered</div><div class="v">${Math.round(totalRequestedPhd).toLocaleString("en-US")}<small class="dim" style="font-size:15px"> PHd</small></div><div class="sub">${fmtInt(lifetimeOrders)} order${lifetimeOrders === 1 ? "" : "s"}${neverPaid ? ` · ${fmtInt(neverPaid)} more never paid` : ""}</div></div>
  <div class="card"><div class="k">Delivered</div><div class="v">${totalRequestedPhd > 0 ? Math.round((totalDeliveredPhd / totalRequestedPhd) * 100) : 0}<small class="dim" style="font-size:15px">% fill</small></div><div class="sub">${activeOrders} active now</div></div>
</div>` : ""}
<div class="tscroll" style="margin-top:12px"><table>
  <thead><tr><th>ID</th><th>Via</th><th>Status</th><th>Requested</th><th>Best share</th><th>Progress</th></tr></thead>
  <tbody>${orderRows(u.orders)}</tbody>
</table></div>
<p class="muted-note">Spend is an estimate: delivered PHd × the live Refinery hashprice (${fmtInt(hashprice)} sats/PHd) — Parasite doesn't publish the price each order actually paid.</p>

${
  u.rigs && u.rigs.length > 0
    ? `<h2>⛏️ Rigs${u.workers ? ` (${u.workers} workers` : ""}${u.uptime ? ` · up ${esc(u.uptime)}` : ""}${u.workers ? ")" : ""}</h2>
       <div class="tscroll"><table>
         <thead><tr><th>Worker</th><th>Hashrate</th><th>Best diff</th></tr></thead>
         <tbody>${u.rigs
           .map(
             (r) => `<tr>
               <td>${esc(r.name)}</td>
               <td class="${r.hashratePhs > 0 ? "" : "dim"}">${r.hashratePhs > 0 ? fmtHashrate(r.hashratePhs) : "idle"}</td>
               <td>${fmtDiff(r.bestDiff)}</td>
             </tr>`,
           )
           .join("")}</tbody>
       </table></div>`
    : ""
}

<h2 id="hits">🔴 10T+ hits <span class="dim" style="font-size:13px">· observed by Parahawk</span></h2>
${
  hits.length === 0
    ? `<p class="muted-note">No 10T+ hits recorded live for this wallet yet — the Cados-won badge above is the authoritative all-time count.</p>`
    : `<div class="tscroll"><table>
        <thead><tr><th>When</th><th>Tier</th><th>Difficulty</th><th>Worker</th></tr></thead>
        <tbody>${hits
          .map(
            (x) => `<tr>
              <td class="dim">${esc(new Date(x.ts).toLocaleString("en-US"))}</td>
              <td class="${x.tier === "21T" ? "amber" : x.tier === "10T" ? "red" : "dim"}">${esc(x.tier)}</td>
              <td>${fmtDiff(x.difficulty)}</td>
              <td class="dim">${x.worker ? esc(x.worker) : "—"}</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table></div>`
}

<h2>Badge odds at this much work</h2>
<div class="grid statrow">
  <div class="card"><div class="k">🥑 10T (Bravocado)</div><div class="v green">${pct(odds.tenTChance)}</div><div class="sub">P(≥1) at this much work</div></div>
  <div class="card"><div class="k">🏠 21T (homeminers)</div><div class="v amber">${pct(odds.twentyOneTChance)}</div><div class="sub">P(≥1) at this much work</div></div>
  <div class="card"><div class="k">🎰 Block</div><div class="v red">${pct(odds.blockChance)}</div><div class="sub">P(≥1) at this much work</div></div>
</div>
<p class="muted-note">Expected best difficulty for this much work: ~${fmtDiff(odo.expectedBestDiffMin)} – ${fmtDiff(odo.expectedBestDiffMax)} (1–1.5× total work). Observed best is ${odo.luckRatio.toFixed(2)}× the midpoint.</p>

<p class="muted-note" style="margin-top:18px">Public on-chain Parasite mining stats, best-effort. Achievement counts come straight from Parasite's account badges. Not financial advice.</p>

<style>
.wallethead{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;align-items:flex-start;border:1px solid var(--line);background:#0a0a0a;padding:20px 22px;margin-bottom:8px}
.wallethead .k{color:var(--dim);font-size:14px;text-transform:uppercase;letter-spacing:1.5px}
.wallethead .addr{color:var(--green);font-size:15px}
.wh-r{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.chip{border:1px solid var(--line);background:#0d0d0d;padding:5px 12px;font-size:14px;color:var(--dim);white-space:nowrap}
a.chip{color:var(--green);border-color:#33501f;text-decoration:none}
a.chip:hover{background:#0d1408;color:#c7f59a}
.pname-h{color:var(--green);font-size:.62em;font-weight:400;vertical-align:middle;white-space:nowrap}
.chip.green{color:var(--green);border-color:#33501f}
.badges{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px}
.badge{border:1px solid var(--line);background:#0a0a0a;padding:14px 10px;text-align:center}
.badge.on{border-color:#33501f;background:#0d1408}
.badge.off{opacity:.4}
.badge-ic{font-size:34px;line-height:1}
.badge.off .badge-ic{filter:grayscale(1)}
.badge-nm{font-size:13px;color:#b7c9a6;margin-top:6px}
.badge.off .badge-nm{color:var(--dim)}
.badge-ct{font-size:15px;color:#fff;margin-top:2px}
.badge.off .badge-ct{color:var(--dim)}
.badge.link{cursor:pointer;text-decoration:none;display:block}
.badge.link:hover{border-color:var(--green);background:#0f1a09}
.badge-go{color:var(--green);font-size:11px;white-space:nowrap}
.blockchips{display:flex;flex-wrap:wrap;gap:8px;margin-top:6px}
.bchip{border:1px solid var(--line);background:#0a0a0a;color:#b7c9a6;padding:5px 10px;font-size:13px;text-decoration:none}
.bchip:hover{border-color:var(--green);color:#fff}
.bchip.won{border-color:#33501f;color:var(--green)}
.statrow{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
.statrow .card .v{font-size:34px}
.tscroll{max-height:520px;overflow:auto;border:1px solid var(--line)}
.tscroll table{margin:0}
.tscroll thead th{position:sticky;top:0;background:#0d0d0d;z-index:1}
</style>
${
  haveHrHistory || diffPoints.length >= 2
    ? `<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js"></script>
<script>
const AD = ${chartData};
const GREEN="#8fd14f", DIM="#8a8a8a", LINE="#222", RED="#ff5c5c";
if (window.Chart) {
  Chart.defaults.color=DIM; Chart.defaults.borderColor=LINE; Chart.defaults.font.family="Consolas, monospace";
  const fmtT = (v)=> v>=1e12? (v/1e12).toFixed(1)+"T" : v>=1e9? (v/1e9).toFixed(0)+"G" : v;
  const hr = document.getElementById("c_hr");
  if (hr && AD.hr.length>=3) new Chart(hr, {
    type:"line",
    data:{ labels:AD.hr.map(p=>new Date(p.t).toLocaleDateString("en-US",{month:"short",day:"numeric"})),
      datasets:[{ data:AD.hr.map(p=>p.v), borderColor:GREEN, backgroundColor:"rgba(143,209,79,.08)", fill:true, tension:.25, pointRadius:0 }]},
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{display:false}}, scales:{ x:{ ticks:{maxTicksLimit:8}, grid:{color:LINE} }, y:{ title:{display:true,text:"PH/s"}, grid:{color:LINE}, beginAtZero:true } } }
  });
  const df = document.getElementById("c_diff");
  if (df && AD.diff.length>=2) new Chart(df, {
    type:"line",
    data:{ labels:AD.diff.map(p=>new Date(p.t).toLocaleDateString("en-US",{month:"short",day:"numeric"})),
      datasets:[{ data:AD.diff.map(p=>p.v), borderColor:GREEN, backgroundColor:"rgba(143,209,79,.08)", fill:true, tension:.2, pointRadius:2, pointBackgroundColor:GREEN }]},
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{display:false}}, scales:{ x:{ ticks:{maxTicksLimit:8}, grid:{color:LINE} }, y:{ ticks:{callback:fmtT}, grid:{color:LINE}, beginAtZero:true, suggestedMax: 10e12 } } }
  });
}
</script>`
    : ""
}
`;

  return renderPage({ title: `Wallet ${address.slice(0, 10)}…`, active: "", body });
}
