CREATE TABLE "departments" (
  "id" UUID NOT NULL,
  "name" VARCHAR(160) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "departments_name_key" ON "departments"("name");

CREATE TABLE "report_types" (
  "key" VARCHAR(80) NOT NULL,
  "label" VARCHAR(160) NOT NULL,
  "evidence_rules" JSONB NOT NULL DEFAULT '{}',
  "priority_rules" JSONB NOT NULL DEFAULT '{}',
  "default_priority" VARCHAR(30) NOT NULL DEFAULT 'normal',
  "sla_hours" INTEGER NOT NULL DEFAULT 72,
  "default_department_id" UUID,
  CONSTRAINT "report_types_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "report_types_sla_hours_check" CHECK ("sla_hours" > 0),
  CONSTRAINT "report_types_default_department_id_fkey" FOREIGN KEY ("default_department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "report_types_default_department_id_idx" ON "report_types"("default_department_id");

CREATE TABLE "service_areas" (
  "id" UUID NOT NULL,
  "ward_id" VARCHAR(80) NOT NULL,
  "department_id" UUID NOT NULL,
  "boundary" JSONB NOT NULL,
  CONSTRAINT "service_areas_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "service_areas_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "service_areas_ward_id_key" ON "service_areas"("ward_id");
CREATE INDEX "service_areas_department_id_idx" ON "service_areas"("department_id");

ALTER TABLE "users" ADD COLUMN "department_id" UUID;
ALTER TABLE "users" ADD CONSTRAINT "users_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "users_department_id_idx" ON "users"("department_id");

ALTER TABLE "cases" ADD COLUMN "sla_level" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "cases" ADD COLUMN "escalated_at" TIMESTAMPTZ(6);
ALTER TABLE "cases" ADD CONSTRAINT "cases_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "cases_sla_due_at_status_idx" ON "cases"("sla_due_at", "status");
