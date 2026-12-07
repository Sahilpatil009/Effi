ALTER TYPE "Role" ADD VALUE 'ward_admin' AFTER 'supervisor';

CREATE TABLE "user_ward_assignments" (
  "user_id" UUID NOT NULL,
  "ward_id" VARCHAR(80) NOT NULL,
  "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_ward_assignments_pkey" PRIMARY KEY ("user_id", "ward_id"),
  CONSTRAINT "user_ward_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "user_ward_assignments_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "service_areas"("ward_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "user_ward_assignments_ward_id_idx" ON "user_ward_assignments"("ward_id");
