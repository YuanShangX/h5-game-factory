import { EventEmitter } from "node:events";
import { redis } from "./queue.js";

export const liveEvents = new EventEmitter();
liveEvents.setMaxListeners(100);

export function notifyDashboard() {
  const event = { at: new Date().toISOString() };
  liveEvents.emit("update", event);
  void redis.publish("h5-game-production:dashboard", JSON.stringify(event)).catch((error) => console.error("dashboard publish failed", error.message));
}

export async function subscribeDashboardEvents() {
  const subscriber = redis.duplicate();
  await subscriber.subscribe("h5-game-production:dashboard");
  subscriber.on("message", (_channel, payload) => {
    try { liveEvents.emit("update", JSON.parse(payload)); } catch { /* Ignore invalid notifications. */ }
  });
  return subscriber;
}
