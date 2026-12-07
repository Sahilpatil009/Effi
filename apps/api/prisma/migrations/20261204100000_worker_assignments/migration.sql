ALTER TABLE "cases"
  ADD COLUMN "assigned_worker_name" VARCHAR(160),
  ADD COLUMN "assigned_worker_phone" VARCHAR(32),
  ADD COLUMN "assigned_worker_at" TIMESTAMPTZ(6);
