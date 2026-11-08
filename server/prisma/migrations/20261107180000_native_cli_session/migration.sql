-- Keep legacy session IDs for traceability; only native sessions bind this field.
ALTER TABLE "GameTask" ADD COLUMN "sessionRuntime" TEXT;
