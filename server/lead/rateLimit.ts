/**
 * Fixed-window-ish sliding log limiter, in memory. Good enough for one small site: each Autoscale
 * instance keeps its own counts, so the effective limit is per instance.
 */
export interface RateLimiter {
  /** Records a hit. Returns 0 if allowed, otherwise seconds until the oldest hit expires. */
  hit(key: string): number;
}

/**
 * Rate-limit key for a client IP. IPv4 as-is; IPv6 collapsed to its /64, since one subscriber
 * typically owns a whole /64 and could otherwise rotate addresses for free.
 */
export function rateKey(ip: string): string {
  const addr = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "").split("%")[0];
  if (!addr.includes(":")) return addr;

  let groups: string[];
  let tail = addr;
  // Embedded IPv4 tail (e.g. 64:ff9b::192.0.2.1) -> two hextets.
  const v4 = tail.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    tail = tail.slice(0, -v4[0].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  if (tail.includes("::")) {
    const [head, rest] = tail.split("::");
    const h = head ? head.split(":") : [];
    const r = rest ? rest.split(":") : [];
    groups = [...h, ...Array(Math.max(0, 8 - h.length - r.length)).fill("0"), ...r];
  } else {
    groups = tail.split(":");
  }
  return `${groups
    .slice(0, 4)
    .map((g) => (parseInt(g || "0", 16) || 0).toString(16))
    .join(":")}::/64`;
}

export function createRateLimiter(
  max: number,
  windowMs: number,
  now: () => number = Date.now,
): RateLimiter {
  const hits = new Map<string, number[]>();

  // Drop idle keys so the map can't grow without bound.
  const sweep = setInterval(() => {
    const cutoff = now() - windowMs;
    hits.forEach((times, key) => {
      if (times[times.length - 1] <= cutoff) hits.delete(key);
    });
  }, windowMs);
  sweep.unref();

  return {
    hit(key) {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return Math.max(1, Math.ceil((recent[0] + windowMs - t) / 1000));
      }
      recent.push(t);
      hits.set(key, recent);
      return 0;
    },
  };
}
