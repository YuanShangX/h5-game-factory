import { Redis } from "ioredis";

export function bridgeRedis(url: string, blocking = false) {
  const redis = new Redis(url, { maxRetriesPerRequest: blocking ? null : 1, connectTimeout: 5000, ...(blocking ? {} : { commandTimeout: 5000 }), retryStrategy: (times) => Math.min(times * 250, 2000) });
  redis.on("error", () => { /* Callers expose errors as host status or task failures. */ });
  return redis;
}
