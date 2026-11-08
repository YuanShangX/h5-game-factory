import { prisma } from "./db.js";
import { notifyDashboard } from "./events.js";

export async function addLog(input: {
  category: string;
  message: string;
  batchId?: string | null;
  taskId?: string | null;
  workerNumber?: number | null;
  stage?: string | null;
  level?: string;
  details?: unknown;
}) {
  const log = await prisma.activityLog.create({ data: {
    category: input.category,
    message: input.message,
    batchId: input.batchId ?? undefined,
    taskId: input.taskId ?? undefined,
    workerNumber: input.workerNumber ?? undefined,
    stage: input.stage ?? undefined,
    level: input.level ?? "info",
    details: input.details as object | undefined,
  } });
  notifyDashboard();
  return log;
}
