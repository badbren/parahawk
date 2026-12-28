/**
 * The Overview's leaderboard: one window, four tabs (owner, 2026-12-28: "make
 * this just 1 nice window, and instead have tabs of the different things").
 *
 *   Total Work, this block   everyone's work on the block being mined now
 *   Total Work, all time     the same, over every block the pool has found plus this one
 *   Top Diff                 best single share on this block
 *   Top Loyalty              Bitcoin blocks worked through on this block
 *
 * Above the list is you: your rank on the open tab, and how far ahead the next
 * miner is. The page is shared through the CDN, so it can't carry that itself.
 * The browser asks for it (GET /overview/you) by the address typed there, or by
 * the server session: whoever signed in with Xverse is found on their own.
 *
 * The page carries each board's top 100; GET /overview/board/<board> has the
 * rest. The numbers and their limits are explained in services/miner-ranks.ts.
 */
import type { MinerRounds, RoundMiner } from "../data/parasite.js";
import { isPoolAddress } from "../activity/rules.js";
import { canonicalAddress } from "../profile/rules.js";
import {
  BOARDS,
  SCORE,
  allTimeStanding,
  liveStanding,
  maskAddress,
  minerRanks,
  type AllTime,
  type Board,
  type LiveBoard,
  type LiveRound,
  type MinerRanks,
  type Standing,
} from "../services/miner-ranks.js";
import { getAddressResolver, type AddressResolver } from "../services/winners.js";
import { walletCell, walletNames, type WalletNames } from "./addr.js";
import { esc, fmtDiff, fmtInt } from "./format.js";

/** Rows the page itself carries, per board. */
export const TOP = 100;

export const isLiveBoard = (b: unknown): b is LiveBoard => typeof b === "string" && Object.prototype.hasOwnProperty.call(SCORE, b);

// ── Data ─────────────────────────────────────────────────────────────────────

/** Everything the window shows. Null = Parasite didn't answer; that part says so and the rest still shows. */
export interface BoardsView {
  live: LiveRound;
  lists: Record<LiveBoard, RoundMiner[] | null>;
  /** "updating" right after a found block, until Parasite has added it up. */
  allTime: AllTime | "updating" | null;
  /** Everyone who has worked on this block, private miners too. */
  participants: number | null;
  /** The pool's block being mined now: 6 after five finds. */
  blockNo: number | null;
}

/** How long a page waits for a list before showing the rest without it. The next one finds it loaded. */
const WAIT_MS = 5_000;

export async function loadBoards(live: LiveRound, ranks: MinerRanks = minerRanks, waitMs = WAIT_MS): Promise<BoardsView> {
  const orNull = async <T>(what: string, p: Promise<T>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("too slow")), waitMs); })]);
    } catch (err) {
      console.error(`[miner board] ${what}:`, (err as Error).message);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const [work, diff, loyalty, allTime, participants, blockNo] = await Promise.all([
    orNull("work", ranks.list("work", live)),
    orNull("diff", ranks.list("diff", live)),
    orNull("loyalty", ranks.list("loyalty", live)),
    orNull("all time", ranks.allTime(live).then((a) => a ?? ("updating" as const))),
    orNull("participants", ranks.participants(live)),
    orNull("block number", ranks.blockNo(live)),
  ]);
  return { live, lists: { work, diff, loyalty }, allTime, participants, blockNo };
}

/** Every wallet the page's top 100s show, for one batched name lookup. */
export function shownAddresses(v: BoardsView): string[] {
  const all = v.allTime && v.allTime !== "updating" ? v.allTime.miners : [];
  return [v.lists.work, v.lists.diff, v.lists.loyalty, all].flatMap((l) => (l ?? []).slice(0, TOP).map((m) => m.address));
}

// ── Numbers (all return HTML) ────────────────────────────────────────────────

/** Work and difficulty down to a home miner's first shares; fmtDiff stops at G. */
function work(d: number): string {
  if (d >= 1e9) return fmtDiff(d);
  return d >= 1e6 ? `${(d / 1e6).toFixed(2)}M` : fmtInt(d);
}

function share(part: number, whole: number): string {
  if (!(whole > 0)) return "—";
  const p = (part / whole) * 100;
  return p > 0 && p < 0.01 ? "&lt;0.01%" : `${p.toFixed(2)}%`;
}

const blocks = (n: number): string => `${fmtInt(n)} block${n === 1 ? "" : "s"}`;

// ── Tables ───────────────────────────────────────────────────────────────────

const COLUMNS = {
  work: { head: "Total work", cell: (m: RoundMiner) => work(m.workDiff) },
  share: { head: "% of the work", cell: (m: RoundMiner, live: LiveRound) => share(m.workDiff, live.workDiff) },
  diff: { head: "Best diff", cell: (m: RoundMiner) => work(m.bestDiff) },
  loyalty: { head: "Blocks", cell: (m: RoundMiner) => fmtInt(m.blocks) },
};
/** What the board ranks by comes first; narrow windows show only that one. */
const ORDER: Record<LiveBoard, Array<keyof typeof COLUMNS>> = {
  work: ["work", "share", "diff", "loyalty"],
  diff: ["diff", "work", "share", "loyalty"],
  loyalty: ["loyalty", "work", "share", "diff"],
};

function headOf(board: Board, v: BoardsView): string {
  const found = v.allTime && v.allTime !== "updating" ? v.allTime.found : null;
  const cols = board === "alltime"
    ? ["Total work", "% of all work", "This block", `Earlier blocks${found ? ` (${found})` : ""}`]
    : ORDER[board].map((c) => COLUMNS[c].head);
  return `<tr><th>#</th><th>Address</th>${cols.map((c, i) => `<th${i ? ' class="x"' : ""}>${c}</th>`).join("")}</tr>`;
}

function row(rank: number, address: string, cells: string[], resolve?: AddressResolver, names?: WalletNames): string {
  return `<tr data-a="${esc(address)}"><td class="dim">${fmtInt(rank)}</td><td>${walletCell(address, resolve, names)}</td>${cells
    .map((c, i) => `<td${i ? ' class="x"' : ""}>${c}</td>`)
    .join("")}</tr>`;
}

/** Rows of a live board, best first. */
export function liveRows(board: LiveBoard, list: readonly RoundMiner[], live: LiveRound, resolve?: AddressResolver, names?: WalletNames): string {
  return list.map((m, i) => row(i + 1, m.address, ORDER[board].map((c) => COLUMNS[c].cell(m, live)), resolve, names)).join("");
}

/** The all-time top 100. */
export function allTimeRows(all: AllTime, resolve?: AddressResolver, names?: WalletNames): string {
  return all.miners.slice(0, TOP).map((m, i) => {
    const earlier = m.workDiff - (m.liveDiff ?? 0);
    // Not on a full list isn't the same as no work: it's less than the last miner on it did.
    const live = m.liveDiff !== null ? work(m.liveDiff) : all.liveCutoff > 0 ? `&lt;${work(all.liveCutoff)}` : "—";
    return row(i + 1, m.address, [work(m.workDiff), share(m.workDiff, all.poolDiff), live, earlier > 0 ? work(earlier) : "—"], resolve, names);
  }).join("");
}

function bodyOf(board: Board, v: BoardsView, resolve?: AddressResolver, names?: WalletNames): string {
  const say = (text: string) => `<tr><td colspan="6" class="dim">${text}</td></tr>`;
  const data = board === "alltime" ? v.allTime : v.lists[board];
  if (data === null) return say("Parasite didn't answer just now. This list tries again every 30 seconds.");
  if (data === "updating") return say("The pool just found a block! All-time work is back as soon as Parasite has added it up.");
  if (!Array.isArray(data)) return allTimeRows(data, resolve, names);
  return data.length === 0 ? say("No work on this block yet.") : liveRows(board as LiveBoard, data.slice(0, TOP), v.live, resolve, names);
}

// ── The window ───────────────────────────────────────────────────────────────

const TAB: Record<Board, string> = {
  work: `⛏ Total Work <small>this block</small>`,
  alltime: `∑ Total Work <small>all time</small>`,
  diff: `🥑 Top Diff`,
  loyalty: `🏆 Top Loyalty`,
};

function captionOf(board: Board, v: BoardsView): string {
  const thisBlock = v.blockNo ? `block #${v.blockNo}` : "this block";
  const miners = v.participants ? ` ${fmtInt(v.participants)} miners so far.` : "";
  const found = v.allTime && v.allTime !== "updating" ? v.allTime.found : 0;
  switch (board) {
    case "work": return `Everyone's work on ${thisBlock}, the one the pool is mining now.${miners}`;
    case "alltime": return found
      ? `Everything each miner has done: the pool's ${found} found block${found === 1 ? "" : "s"}, plus ${thisBlock} so far.`
      : "Everything each miner has done, on every block the pool has found plus this one.";
    case "diff": return `Each miner's best single share on ${thisBlock}.${miners}`;
    case "loyalty": return `How many Bitcoin blocks each miner has mined through since the pool's last find.${miners}`;
  }
}

function footOf(board: Board, v: BoardsView): string {
  if (board === "alltime") {
    const all = v.allTime;
    if (!all || all === "updating") return "";
    const missing = all.cutoffMax > 0
      ? ` A miner outside a block's top 999 is missing that block's work, which is never more than ${work(all.cutoffMax)}.`
      : "";
    return `<p class="muted-note">Added up from the miners Parasite lists for each block. Private miners aren't listed.${missing}</p>`;
  }
  const list = v.lists[board];
  const more = list && list.length > TOP ? `<button type="button" class="mbmore" data-all>Show all ${fmtInt(list.length)}</button>` : "";
  const cado = board === "diff" ? ` <a href="/board">Full Bravocado board →</a>` : "";
  return `${more}<p class="muted-note">Parasite lists the top 999 and leaves out private miners. Your own rank counts everyone, so it can be a little lower than your row here.${cado}</p>`;
}

export function minerBoardCard(v: BoardsView, resolve?: AddressResolver, names?: WalletNames): string {
  const tabs = BOARDS.map((b, i) =>
    `<button type="button" role="tab" id="mbt-${b}" data-board="${b}" aria-controls="mbp-${b}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${TAB[b]}</button>`).join("");
  const panels = BOARDS.map((b, i) => `
  <div role="tabpanel" id="mbp-${b}" aria-labelledby="mbt-${b}"${i === 0 ? "" : " hidden"}>
    <p class="mbcap">${captionOf(b, v)}</p>
    <div class="mbscroll" tabindex="0"><table><thead>${headOf(b, v)}</thead><tbody>${bodyOf(b, v, resolve, names)}</tbody></table></div>
    <div class="mbfoot">${footOf(b, v)}</div>
  </div>`).join("");
  return `<section class="card mb" id="mb" aria-label="Leaderboard">
<div class="mbtabs" role="tablist" aria-label="Rank miners by">${tabs}</div>
<div class="mbbody">
  <div class="mbyou" id="mbyou">Checking your rank…</div>${panels}
</div>
</section>`;
}

// ── You ──────────────────────────────────────────────────────────────────────

/** Who "you" is: an address, something typed that isn't one, or nobody yet. */
export type Who = { address: string } | { typo: string } | null;

/** Any address the pool can pay: bc1… with a valid checksum, or an older 1… / 3…. */
const isMinerAddress = (a: string): boolean => isPoolAddress(a) || /^[13][a-km-zA-HJ-NP-Z1-9]{25,39}$/.test(a);

/** What they typed wins; otherwise whoever is signed in. */
export async function whoIs(typed: string, signedIn: () => Promise<string | null>): Promise<Who> {
  const t = canonicalAddress(typed);
  if (t) return isMinerAddress(t) ? { address: t } : { typo: typed.trim().slice(0, 100) };
  const address = await signedIn();
  return address ? { address } : null;
}

function form(open: boolean, typo = ""): string {
  return `<form class="mbask"${open ? "" : " hidden"}>
  <label for="mbaddr">Where do you rank?</label>
  <input id="mbaddr" name="address" type="text" placeholder="the address you mine to (bc1…)" value="${esc(typo)}" autocomplete="off" spellcheck="false"/>
  <button type="submit">Show my rank</button>${typo ? `<span class="red" role="alert">That isn't a full bitcoin address. Check for a typo and paste the whole thing.</span>` : ""}
</form>`;
}

/** "1.41T behind bc1q...858s" — or in the lead, or level. */
function gap(s: Standing, rank: number, fmt: (n: number) => string): string {
  if (rank === 1) return `<span class="green">in the lead</span>`;
  if (!s.next) return "";
  return `<span>${s.next.by > 0 ? `${fmt(s.next.by)} behind` : "level with"} ${esc(s.next.address)}</span>`;
}

/** Your line on one tab. `at` is your row on the list the page can show. */
function part(board: Board, at: number | null, rank: string, ...bits: string[]): string {
  return `<div class="mbpart" data-for="${board}"${at ? ` data-at="${at}"` : ""}><b>${rank}</b>${bits.join("")}${
    at ? `<button type="button" data-find>Show me in the list</button>` : ""
  }</div>`;
}

/** The strip above the list, for one address. `rounds` null = Parasite didn't answer. */
export function youStrip(address: string, rounds: MinerRounds | "private" | null, v: BoardsView): string {
  const label = maskAddress(address);
  const me = (body: string, open = false) =>
    `<div class="mbme" data-me="${esc(label)}"><span class="mbwho">You <span title="${esc(address)}">${esc(label)}</span>${
      open ? "" : ` <button type="button" class="mblink" data-change>change</button>`
    }</span>${body}</div>${form(open)}`;

  if (rounds === null) return me("<span>Parasite didn't answer just now. Trying again in a minute.</span>");
  if (rounds === "private") return me("<span>This account is private on Parasite, so the pool doesn't share its numbers or its rank.</span>");
  if (!rounds.current && rounds.finished.length === 0) {
    return me("<span>No work from this address yet. Mine to a different one?</span>", true);
  }

  const { current } = rounds;
  const none = (board: Board) => `<div class="mbpart" data-for="${board}"><span>No work on this block yet.</span></div>`;
  const live = (board: LiveBoard, fmt: (n: number) => string, ...bits: (string | null)[]) => {
    if (!current) return none(board);
    const s = liveStanding(board, v.lists[board], address, current);
    return part(board, s.listed, `#${fmtInt(s.rank)}`, `<span>of ${fmtInt(s.of)} miners</span>`, `<em>${fmt(s.score)}</em>`,
      ...bits.filter((b): b is string => b !== null).map((b) => `<span>${b}</span>`), gap(s, s.rank, fmt));
  };

  const allTime = (() => {
    const all = v.allTime;
    if (!all || all === "updating") return `<div class="mbpart" data-for="alltime"><span>Your all-time rank is back as soon as the list is.</span></div>`;
    const s = allTimeStanding(all, address, rounds);
    const earlier = s.score - (current?.workDiff ?? 0);
    const rank = s.sure === "below" ? `below #${fmtInt(s.rank)}` : `${s.sure === "about" ? "≈ " : ""}#${fmtInt(s.rank)}`;
    const split = !current ? "none of it on this block" : earlier > 0 ? `${work(current.workDiff)} on this block, ${work(earlier)} before it` : "all of it on this block";
    return part("alltime", s.listed && s.listed <= TOP ? s.listed : null, rank, "<span>among public miners</span>",
      `<em>${work(s.score)}</em>`, `<span>${split}</span>`, s.sure === "below" ? "" : gap(s, s.rank, work));
  })();

  return me([
    live("work", work, current ? `${share(current.workDiff, v.live.workDiff)} of the pool's work` : null),
    allTime,
    live("diff", work),
    live("loyalty", blocks),
  ].join(""));
}

// ── Routes' answers ──────────────────────────────────────────────────────────

/** GET /overview/board/<board>: every row Parasite lists. */
export async function renderBoardRows(board: LiveBoard, ranks: MinerRanks = minerRanks): Promise<string> {
  const live = await ranks.live();
  const [list, resolve] = await Promise.all([
    ranks.list(board, live),
    getAddressResolver().catch(() => (() => null) as AddressResolver),
  ]);
  return liveRows(board, list, live, resolve, await walletNames(list.map((m) => m.address), resolve));
}

/** GET /overview/you: the strip for one person. */
export async function renderYou(who: Who, ranks: MinerRanks = minerRanks): Promise<string> {
  if (who === null) return form(true);
  if ("typo" in who) return form(true, who.typo);
  const [view, rounds] = await Promise.all([
    ranks.live().then((live) => loadBoards(live, ranks)),
    ranks.miner(who.address).catch((err: Error) => {
      console.error("[miner board] one miner's rounds failed:", err.message);
      return null;
    }),
  ]);
  return youStrip(who.address, rounds, view);
}

// ── Look and behaviour ───────────────────────────────────────────────────────

export const MINER_BOARD_CSS = `
.mb{padding:0}
.mb [hidden]{display:none !important}
.mbtabs{display:flex;background:#050505;border-bottom:1px solid var(--line)}
.mbtabs button{background:none;color:var(--dim);border-right:1px solid var(--line);padding:17px 26px 15px;font-size:16px;font-weight:400;letter-spacing:1px}
.mbtabs button:hover{background:#0d0d0d;color:var(--fg)}
.mbtabs button[aria-selected="true"]{background:#0a0a0a;color:var(--hi);box-shadow:inset 0 2px 0 var(--green),0 1px 0 #0a0a0a}
.mbtabs small{color:var(--dim);font-size:14px;letter-spacing:.2px;text-transform:none;margin-left:4px}
.mbbody{padding:20px 22px 22px}
.mbyou{min-height:66px;display:flex;flex-wrap:wrap;align-items:center;gap:12px 18px;border:1px solid #33501f;background:#0d1408;padding:12px 18px;margin-bottom:18px;font-size:17px;color:var(--dim)}
.mbme,.mbpart{display:flex;flex-wrap:wrap;align-items:center;gap:6px 20px}
.mbme{flex:1 1 auto}
.mbpart{flex:1 1 auto}
.mbwho{color:var(--green)}
.mbwho>span{color:var(--dim)}
.mbpart b{color:var(--hi);font-size:32px;font-weight:400;line-height:1}
.mbpart em{color:var(--hi);font-style:normal}
.mbpart button,.mbmore{background:none;color:var(--green);border:1px solid #33501f;padding:7px 14px;font-size:14px;font-weight:400;letter-spacing:.5px;text-transform:none}
.mbpart button{margin-left:auto}
.mbpart button:hover,.mbmore:hover{background:#0f1a09;color:#c7f59a}
.mblink{background:none;color:var(--dim);padding:0;font-size:14px;font-weight:400;letter-spacing:.2px;text-transform:none;border-bottom:1px dotted #4a5a33}
.mblink:hover{background:none;color:#c7f59a}
.mbask{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;flex:1 1 100%}
.mbask label{color:var(--hi)}
.mbask input{flex:1 1 320px;width:auto;max-width:560px;padding:9px 12px;font-size:16px}
.mbask button{padding:10px 18px;font-size:14px}
.mbcap{margin:0 0 12px;font-size:16px;color:var(--dim)}
.mbscroll{max-height:620px;overflow:auto;border:1px solid var(--line);scrollbar-color:#3a3a3a #0a0a0a}
.mbscroll table{margin:0;table-layout:fixed}
.mbscroll th:first-child{width:7%}
.mbscroll th:nth-child(2){width:27%}
.mbscroll thead th{position:sticky;top:0;background:#0d0d0d;z-index:1}
.mbscroll tr:last-child td{border-bottom:0}
.mb td.x{color:var(--dim)}
.mb tr.me td{background:#0d1408;color:var(--hi)}
.mb tr.me td:first-child{box-shadow:inset 3px 0 0 var(--green)}
.mb tr.me td:nth-child(2) .dim{color:var(--hi)}
.mb tr.me td:nth-child(2)::after{content:"you";color:#04120a;background:var(--green);font-size:12px;padding:1px 7px;margin-left:10px;vertical-align:middle}
.mbfoot{margin-top:12px}
.mbfoot .muted-note{margin:12px 0 0;max-width:none}
@media(max-width:760px){
  .mbtabs{display:grid;grid-template-columns:1fr 1fr}
  .mbtabs button{padding:12px 8px;font-size:13px;letter-spacing:.3px;border-bottom:1px solid var(--line)}
  .mbtabs small{display:block;margin:2px 0 0;font-size:12px}
  .mbbody{padding:14px 12px 16px}
  .mbyou{padding:12px;font-size:15px}
  .mbpart b{font-size:26px}
  .mbpart button{margin-left:0}
  .mb table{display:table}
  .mbscroll th:first-child{width:15%}
  .mbscroll th:nth-child(2){width:48%}
  .mb .x{display:none}
  .mbscroll{max-height:70vh}
}
`;

/**
 * Tabs, the "you" strip and the longer lists. New numbers arrive as an
 * "ov:fresh" event carrying the re-fetched page (pages/overview.ts), and only
 * the rows are swapped, so the open tab and your place in the list stay put.
 */
export const MINER_BOARD_JS = `
(function(){
  var mb=document.getElementById("mb"), you=document.getElementById("mbyou");
  if(!mb||!you) return;
  var tabs=[].slice.call(mb.querySelectorAll('[role="tab"]')), open="work", whole={}, ADDR="ph.miner", TAB="ph.minerTab";

  // Storage can be blocked; then nothing is remembered.
  function recall(where,key){ try{ return window[where].getItem(key)||""; }catch(e){ return ""; } }
  function remember(where,key,v){ try{ if(v) window[where].setItem(key,v); else window[where].removeItem(key); }catch(e){} }
  function panel(b){ return document.getElementById("mbp-"+b); }
  function body(b){ return panel(b).querySelector("tbody"); }
  function get(url){
    return fetch(url,{cache:"no-store",credentials:"same-origin"}).then(function(r){ if(!r.ok) throw new Error(String(r.status)); return r.text(); });
  }

  // Your line for the open tab, and your row on each list.
  function mark(){
    var me=you.querySelector("[data-me]");
    you.querySelectorAll("[data-for]").forEach(function(p){ p.hidden=p.dataset.for!==open; });
    mb.querySelectorAll("tr.me").forEach(function(r){ r.classList.remove("me"); });
    you.querySelectorAll("[data-at]").forEach(function(p){
      var at=Number(p.dataset.at), mine=null;
      [].forEach.call(body(p.dataset.for).rows,function(r){
        if(r.dataset.a===me.dataset.me&&(!mine||Math.abs(r.rowIndex-at)<Math.abs(mine.rowIndex-at))) mine=r;
      });
      if(mine) mine.classList.add("me");
    });
  }

  function all(b){
    return get("/overview/board/"+b).then(function(rows){
      body(b).innerHTML=rows; whole[b]=true;
      var more=panel(b).querySelector("[data-all]"); if(more) more.remove();
      mark();
    });
  }

  function show(b){
    open=b;
    tabs.forEach(function(t){
      var on=t.dataset.board===b;
      t.setAttribute("aria-selected",String(on)); t.tabIndex=on?0:-1; panel(t.dataset.board).hidden=!on;
    });
    mark();
    if(whole[b]) all(b).catch(function(){});
  }

  function find(){
    var row=body(open).querySelector("tr.me");
    if(!row){ if(!whole[open]) all(open).then(find).catch(function(){}); return; }
    var box=row.closest(".mbscroll");
    box.scrollTop+=row.getBoundingClientRect().top-box.getBoundingClientRect().top-box.clientHeight/2;
  }

  // asked: they pressed the button. Otherwise it's a background check, which never touches a box in use.
  function ask(address,asked){
    return get("/overview/you"+(address?"?address="+encodeURIComponent(address):"")).then(function(html){
      var box=you.querySelector("input");
      if(!asked&&box&&(box.value||box===document.activeElement)) return;
      you.innerHTML=html;
      if(asked&&(!address||you.querySelector("[data-me]"))) remember("localStorage",ADDR,address);
      mark();
    }).catch(function(){
      if(asked||!you.firstElementChild) you.innerHTML="<span>Couldn't check your rank just now. Trying again in a minute.</span>";
    });
  }
  function check(){ ask(recall("localStorage",ADDR),false); }

  mb.addEventListener("click",function(ev){
    var t=ev.target.closest("button"); if(!t) return;
    if(t.dataset.board){ show(t.dataset.board); remember("sessionStorage",TAB,open); }
    else if("find" in t.dataset) find();
    else if("all" in t.dataset){
      t.disabled=true; t.textContent="Loading…";
      all(open).catch(function(){ t.disabled=false; t.textContent="Couldn't load the rest. Try again"; });
    }
    else if("change" in t.dataset){
      var f=you.querySelector("form"); f.hidden=!f.hidden;
      if(!f.hidden) f.elements.address.focus();
    }
  });
  mb.querySelector('[role="tablist"]').addEventListener("keydown",function(ev){
    var i=tabs.indexOf(document.activeElement), to={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:tabs.length-1}[ev.key];
    if(i<0||to===undefined) return;
    ev.preventDefault();
    var t=tabs[(to+tabs.length)%tabs.length]; t.focus(); t.click();
  });
  you.addEventListener("submit",function(ev){
    ev.preventDefault();
    var b=ev.target.querySelector("button"); b.disabled=true; b.textContent="Checking…";
    ask(ev.target.elements.address.value.trim(),true);
  });

  document.addEventListener("ov:fresh",function(ev){
    tabs.forEach(function(t){
      var b=t.dataset.board, now=panel(b), next=ev.detail.getElementById("mbp-"+b);
      if(!next) return;
      [".mbcap","thead"].concat(whole[b]?[]:["tbody",".mbfoot"]).forEach(function(sel){ now.querySelector(sel).innerHTML=next.querySelector(sel).innerHTML; });
    });
    if(whole[open]) all(open).catch(function(){}); else mark();
  });
  setInterval(function(){ if(!document.hidden&&!you.querySelector("form:not([hidden])")) check(); },60000);
  // Signed in with Xverse since? Look again when they come back to this window.
  addEventListener("focus",function(){ if(!you.querySelector("[data-me]")) check(); });

  var last=recall("sessionStorage",TAB);
  show(last&&panel(last)?last:open);
  check();
})();
`;
