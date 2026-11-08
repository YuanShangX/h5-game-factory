export type SupervisedTask = {
  gameNumber: number;
  status: string;
  developedAt: Date | null;
};

const reviewableStatuses = new Set(["READY_FOR_REVIEW", "AUDITING", "REPAIRING"]);
const developedStatuses = new Set(["READY_FOR_REVIEW", "AUDITING", "REPAIRING", "PASSED", "NEEDS_ATTENTION"]);

export function isDevelopmentComplete(targetCount: number, tasks: SupervisedTask[]) {
  return targetCount > 0
    && tasks.length === targetCount
    && tasks.every((task) => task.developedAt !== null && developedStatuses.has(task.status));
}

export function canArchiveBatch(targetCount: number, tasks: Array<{ status: string }>) {
  return targetCount > 0 && tasks.length === targetCount && tasks.every((task) => task.status === "PASSED");
}

export function nextReviewTask<T extends SupervisedTask>(tasks: T[]) {
  return [...tasks]
    .sort((left, right) => left.gameNumber - right.gameNumber)
    .find((task) => reviewableStatuses.has(task.status));
}

export function recoverInterruptedReview(status: string) {
  return status === "AUDITING" || status === "REPAIRING" ? "READY_FOR_REVIEW" : status;
}

export function recoverExpiredTask(status: string, developed: boolean) {
  if (developed && ["AUDITING", "REPAIRING"].includes(status)) return "READY_FOR_REVIEW";
  if (!developed && ["DEVELOPING", "ASSET_GENERATION", "BUILDING"].includes(status)) return "QUEUED";
  return status;
}
