import { prisma } from "./db.js";
import { redis } from "./queue.js";
import { config } from "./config.js";

export async function acquireApiCall(provider: string) {
  const setting = await prisma.setting.findUnique({ where: { key: "requestPerMinute" } });
  const limit = Math.max(1, Number(setting?.value || config.requestLimit));
  while (true) {
    const windowId = Math.floor(Date.now() / 60_000);
    const key = `h5f:rate:${provider}:${windowId}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 65);
    if (count <= limit) return;
    const waitMs = 60_000 - (Date.now() % 60_000) + 50;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
