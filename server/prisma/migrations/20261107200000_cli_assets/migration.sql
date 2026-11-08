ALTER TABLE "GameTask" ADD COLUMN "regenerateAssetId" TEXT;

-- Native CLI inherits its own provider credentials and model defaults.
INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES
  ('agentRuntime', '"codex-cli"'::jsonb, CURRENT_TIMESTAMP),
  ('agentModel', '""'::jsonb, CURRENT_TIMESTAMP),
  ('agentReasoningEffort', '""'::jsonb, CURRENT_TIMESTAMP),
  ('agentCliPath', '""'::jsonb, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO UPDATE SET "value"=EXCLUDED."value", "updatedAt"=EXCLUDED."updatedAt";
DELETE FROM "Setting" WHERE "key" IN ('agentBaseUrl', 'imageGenMode', 'imageGenModel');
