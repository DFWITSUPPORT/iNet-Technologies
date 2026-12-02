/**
 * Fixed-window-ish sliding log limiter, in memory. Good enough for one small site: each Autoscale
 * instance keeps its own counts, so the effective limit is per instance.
 */
export interface RateLimiter {
  /** Records a hit. Returns 0 if allowed, otherwise seconds until the oldest hit expires. */
  hit(key: string): number;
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
