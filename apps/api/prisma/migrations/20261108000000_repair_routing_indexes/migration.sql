-- Restore indexes removed by the out-of-order generated phase4 migration.
CREATE INDEX IF NOT EXISTS "cases_sla_due_at_status_idx" ON "cases"("sla_due_at", "status");
CREATE INDEX IF NOT EXISTS "users_department_id_idx" ON "users"("department_id");

-- Reconcile the applied migration's checksum after making its empty operation
-- safe for fresh databases. This changes migration metadata only.
UPDATE "_prisma_migrations"
SET "checksum" = '6EE37A45318C5DAE3857E4C7EC2D32F38AFD097FB6F57C491CE56FED2B7157F1'
WHERE "migration_name" = '20261105045107_phase4'
  AND "rolled_back_at" IS NULL;
