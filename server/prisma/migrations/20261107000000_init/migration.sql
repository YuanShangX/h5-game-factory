-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('RUNNING', 'PAUSED', 'COMPLETED', 'NEEDS_ATTENTION');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('QUEUED', 'DEVELOPING', 'ASSET_GENERATION', 'BUILDING', 'AUDITING', 'REPAIRING', 'PASSED', 'FAILED', 'NEEDS_ATTENTION', 'PAUSED', 'CANCELLED');

-- CreateTable
CREATE TABLE "Batch" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" "BatchStatus" NOT NULL DEFAULT 'RUNNING',
    "targetCount" INTEGER NOT NULL,
    "completedCount" INTEGER NOT NULL DEFAULT 0,
    "passedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "Batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GameTask" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "gameNumber" INTEGER NOT NULL,
    "ideaId" TEXT NOT NULL,
    "ideaDescription" TEXT NOT NULL,
    "styleIndex" INTEGER,
    "status" "TaskStatus" NOT NULL DEFAULT 'QUEUED',
    "stage" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "workerNumber" INTEGER,
    "sessionId" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "repairAttempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "workspacePath" TEXT NOT NULL,
    "artifactPath" TEXT,
    "reviewStatus" TEXT,
    "runtimeMode" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GameTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdeaReservation" (
    "ideaId" TEXT NOT NULL,
    "sourcePath" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "gameTaskId" TEXT NOT NULL,
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IdeaReservation_pkey" PRIMARY KEY ("ideaId")
);

-- CreateTable
CREATE TABLE "Worker" (
    "number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'idle',
    "currentTaskId" TEXT,
    "currentStage" TEXT,
    "startedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Worker_pkey" PRIMARY KEY ("number")
);

-- CreateTable
CREATE TABLE "ActivityLog" (
    "id" TEXT NOT NULL,
    "batchId" TEXT,
    "taskId" TEXT,
    "workerNumber" INTEGER,
    "category" TEXT NOT NULL,
    "stage" TEXT,
    "level" TEXT NOT NULL DEFAULT 'info',
    "message" TEXT NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ActivityLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetGeneration" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "outputPath" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AssetGeneration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowControl" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WorkflowControl_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "Batch_code_key" ON "Batch"("code");
CREATE INDEX "GameTask_status_createdAt_idx" ON "GameTask"("status", "createdAt");
CREATE INDEX "GameTask_ideaId_idx" ON "GameTask"("ideaId");
CREATE UNIQUE INDEX "GameTask_batchId_gameNumber_key" ON "GameTask"("batchId", "gameNumber");
CREATE INDEX "ActivityLog_createdAt_idx" ON "ActivityLog"("createdAt");
CREATE INDEX "ActivityLog_batchId_taskId_workerNumber_stage_idx" ON "ActivityLog"("batchId", "taskId", "workerNumber", "stage");
CREATE INDEX "AssetGeneration_taskId_createdAt_idx" ON "AssetGeneration"("taskId", "createdAt");

-- AddForeignKey
ALTER TABLE "GameTask" ADD CONSTRAINT "GameTask_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "GameTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
