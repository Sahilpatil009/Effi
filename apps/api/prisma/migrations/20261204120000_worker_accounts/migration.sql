ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'worker';

ALTER TABLE "cases"
  ADD COLUMN "assigned_worker_id" UUID;

ALTER TABLE "cases"
  ADD CONSTRAINT "cases_assigned_worker_id_fkey"
  FOREIGN KEY ("assigned_worker_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "cases_assigned_worker_id_status_idx"
  ON "cases"("assigned_worker_id", "status");
