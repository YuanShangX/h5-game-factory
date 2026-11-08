ALTER TABLE "GameTask" ADD COLUMN "interactiveTurnId" TEXT, ADD COLUMN "rebuildRequested" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "SessionTurn" (
  "id" TEXT NOT NULL, "taskId" TEXT NOT NULL, "provider" TEXT NOT NULL,
  "sessionId" TEXT, "workerNumber" INTEGER, "prompt" TEXT NOT NULL, "model" TEXT, "reasoningEffort" TEXT,
  "status" TEXT NOT NULL DEFAULT 'QUEUED', "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SessionTurn_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SessionTurn_taskId_createdAt_idx" ON "SessionTurn"("taskId", "createdAt");
CREATE INDEX "SessionTurn_status_idx" ON "SessionTurn"("status");
CREATE TABLE "SessionEvent" (
  "id" SERIAL NOT NULL, "taskId" TEXT NOT NULL, "sourceId" TEXT,
  "type" TEXT NOT NULL, "text" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "role" TEXT, "itemId" TEXT, "status" TEXT, "toolName" TEXT, "turnId" TEXT,
  CONSTRAINT "SessionEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SessionEvent_sourceId_key" ON "SessionEvent"("sourceId");
CREATE INDEX "SessionEvent_taskId_id_idx" ON "SessionEvent"("taskId", "id");
