/** Human formatters for the terminal-styled UI. */

export function fmtHashrate(phs: number): string {
  if (phs >= 1000) return `${(phs / 1000).toFixed(2)} EH/s`;
  return `${phs.toFixed(1)} PH/s`;
}

/** Difficulty in T / P / E units. */
export function fmtDiff(d: number): string {
  if (d >= 1e18) return `${(d / 1e18).toFixed(2)}E`;
  if (d >= 1e15) return `${(d / 1e15).toFixed(2)}P`;
  if (d >= 1e12) return `${(d / 1e12).toFixed(2)}T`;
  if (d >= 1e9) return `${(d / 1e9).toFixed(2)}G`;
  return d.toFixed(0);
}

/** Work and difficulty down to a home miner's first shares; fmtDiff stops at G. */
export function fmtWork(d: number): string {
  if (d >= 1e9) return fmtDiff(d);
  return d >= 1e6 ? `${(d / 1e6).toFixed(2)}M` : fmtInt(d);
}

/** How much of a wallet's total work was done on the block being mined now, from a share of 0 to 1. */
export function fmtThisBlock(share: number): string {
  const pct = Math.round(share * 100);
  const part = share >= 1 ? "all" : share <= 0 ? "none" : pct >= 100 ? "over 99%" : pct < 1 ? "under 1%" : `${pct}%`;
  return `${part} of it on this block`;
}

export function fmtSats(n: number): string {
  return `${Math.round(n).toLocaleString("en-US")} sats`;
}

export function fmtUsd(n: number, digits = 2): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function fmtUsd0(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function fmtPct(n: number, digits = 1): string {
  return `${n.toFixed(digits)}%`;
}

export function fmtPhd(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k PHd`;
  if (n >= 10 || !(n > 0)) return `${n.toFixed(0)} PHd`;
  // Small orders and home miners would round down to nothing.
  return n < 0.01 ? "<0.01 PHd" : `${Number(n.toFixed(n < 1 ? 2 : 1))} PHd`;
}

/** Duration from hours → "1d 4h" / "18h" / "45m". */
export function fmtDuration(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  if (hours < 24) return `${hours.toFixed(1)}h`;
  const d = Math.floor(hours / 24);
  const h = Math.round(hours - d * 24);
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

export function potEmoji(verdict: "fresh" | "aging" | "stale"): string {
  return verdict === "fresh" ? "🟢" : verdict === "aging" ? "🟡" : "🔴";
}

export function hashpriceEmoji(verdict: "good" | "normal" | "expensive"): string {
  return verdict === "good" ? "🟢" : verdict === "normal" ? "🟡" : "🔴";
}

/**
 * Serialize a value for safe embedding inside an inline <script> block.
 * JSON.stringify alone does not escape <, >, & or the U+2028/U+2029 line
 * separators, so upstream-controlled strings could break out of the script
 * context. Escape them to their \u form (still valid JSON, parses identically).
 */
export function jsonForScript(v: unknown): string {
  return JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Escape untrusted text for HTML output. */
export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function timeAgo(ms: number | null): string {
  if (ms === null) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}
