ALTER TYPE "TaskStatus" ADD VALUE IF NOT EXISTS 'READY_FOR_REVIEW';

ALTER TABLE "Batch"
    ADD COLUMN "pipelineStage" TEXT NOT NULL DEFAULT 'development',
    ADD COLUMN "supervisorStatus" TEXT NOT NULL DEFAULT 'idle',
    ADD COLUMN "supervisorOwner" TEXT,
    ADD COLUMN "supervisorLeaseUntil" TIMESTAMP(3),
    ADD COLUMN "supervisorHeartbeatAt" TIMESTAMP(3),
    ADD COLUMN "supervisorAttempt" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "reviewCursor" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "supervisorLastError" TEXT;

ALTER TABLE "GameTask" ADD COLUMN "developedAt" TIMESTAMP(3);
ALTER TABLE "GameTask" ADD COLUMN "auditAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "GameTask"
    ADD COLUMN "heartbeatAt" TIMESTAMP(3),
    ADD COLUMN "leaseUntil" TIMESTAMP(3);
