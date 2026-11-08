import { prisma } from "./db.js";
import { notifyDashboard } from "./events.js";
import type { CliEvent } from "./cli/types.js";

export async function persistSessionEvent(taskId: string, event: CliEvent) {
  const data = { taskId, sourceId: event.eventId, type: event.type, text: event.text.slice(-80_000),
    at: Number.isFinite(Date.parse(event.at)) ? new Date(event.at) : new Date(), role: event.role,
    itemId: event.itemId, status: event.status, toolName: event.toolName, turnId: event.turnId };
  if (event.eventId) await prisma.sessionEvent.upsert({ where: { sourceId: event.eventId }, create: data, update: {} });
  else await prisma.sessionEvent.create({ data });
  notifyDashboard();
}
