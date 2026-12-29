import type { Freshness } from "./types.js";

/**
 * Holds the last-good value for a data source and tracks freshness so the UI
 * can show a "stale since <ts>" banner instead of crashing when upstream fails.
 */
export class Cached<T> {
  private value: T | null = null;
  private lastSuccess: number | null = null;
  private failing = false;

  constructor(private readonly staleAfterMs: number = 5 * 60 * 1000) {}

  set(value: T): void {
    this.value = value;
    this.lastSuccess = Date.now();
    this.failing = false;
  }

  markFailure(): void {
    this.failing = true;
  }

  get(): T | null {
    return this.value;
  }

  freshness(): Freshness {
    const age = this.lastSuccess === null ? Infinity : Date.now() - this.lastSuccess;
    return {
      ok: this.value !== null,
      lastSuccess: this.lastSuccess,
      stale: this.failing || age > this.staleAfterMs,
    };
  }
}

/**
 * Keeps one value per key for `ttlMs`. Whoever asks while it loads shares that
 * load, and a reload that fails keeps the last value for the same key.
 */
export function keep<K, V>(load: (key: K) => Promise<V>, ttlMs: number, now: () => number = Date.now, max = 500): (key: K) => Promise<V> {
  const kept = new Map<K, { v: V; at: number }>();
  const loading = new Map<K, Promise<V>>();
  return async (key) => {
    const hit = kept.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.v;
    let p = loading.get(key);
    if (!p) {
      p = load(key)
        .then((v) => {
          if (kept.size >= max) kept.clear();
          kept.set(key, { v, at: now() });
          return v;
        })
        .finally(() => loading.delete(key));
      loading.set(key, p);
    }
    try {
      return await p;
    } catch (err) {
      if (hit) return hit.v;
      throw err;
    }
  };
}

/** A non-2xx answer. `status` lets a caller tell "not allowed" from "down". */
export class HttpError extends Error {
  constructor(readonly status: number, url: string) {
    super(`${url} → HTTP ${status}`);
  }
}

/** fetch JSON with a timeout; throws on non-2xx (HttpError) or timeout. */
export async function fetchJson<T>(url: string, timeoutMs = 8000): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!res.ok) throw new HttpError(res.status, url);
    return (await res.json()) as T;
  } finally {
    clearTimeout(t);
  }
}

/** fetch a plain-text body (e.g. mempool tip height) with a timeout. */
export async function fetchText(url: string, timeoutMs = 8000): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    return (await res.text()).trim();
  } finally {
    clearTimeout(t);
  }
}
