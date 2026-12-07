CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TYPE "CaseStatus" AS ENUM (
  'DRAFT', 'NEW', 'NEEDS_INFO', 'ASSIGNED', 'UNDER_INSPECTION',
  'WORK_IN_PROGRESS', 'RESOLUTION_PENDING_VERIFICATION', 'RESOLVED',
  'REJECTED', 'REOPENED', 'EXPIRED'
);
CREATE TYPE "Role" AS ENUM ('citizen', 'officer', 'supervisor', 'admin', 'system');
CREATE TYPE "DraftStatus" AS ENUM ('OPEN', 'CLAIMED', 'EXPIRED');
CREATE TYPE "Channel" AS ENUM ('app', 'telegram', 'whatsapp');

CREATE TABLE "users" (
  "id" UUID NOT NULL,
  "phone" VARCHAR(32) NOT NULL,
  "name" VARCHAR(160),
  "role" "Role" NOT NULL DEFAULT 'citizen',
  "language" VARCHAR(10) NOT NULL DEFAULT 'en',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

CREATE TABLE "cases" (
  "id" UUID NOT NULL,
  "type_key" VARCHAR(80),
  "status" "CaseStatus" NOT NULL DEFAULT 'DRAFT',
  "priority" VARCHAR(30) NOT NULL DEFAULT 'normal',
  "location_lat" DOUBLE PRECISION,
  "location_lng" DOUBLE PRECISION,
  "ward_id" VARCHAR(80),
  "department_id" UUID,
  "assignee_id" UUID,
  "summary" TEXT,
  "linked_count" INTEGER NOT NULL DEFAULT 1,
  "reopen_count" INTEGER NOT NULL DEFAULT 0,
  "sla_due_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "cases_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "cases_status_created_at_idx" ON "cases"("status", "created_at");

CREATE TABLE "drafts" (
  "id" UUID NOT NULL,
  "channel" "Channel" NOT NULL,
  "external_id" VARCHAR(255),
  "claim_token_hash" CHAR(64) NOT NULL,
  "payload" JSONB NOT NULL DEFAULT '{}',
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "status" "DraftStatus" NOT NULL DEFAULT 'OPEN',
  "case_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimed_at" TIMESTAMPTZ(6),
  CONSTRAINT "drafts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "drafts_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "drafts_case_id_key" ON "drafts"("case_id");
CREATE INDEX "drafts_status_expires_at_idx" ON "drafts"("status", "expires_at");

CREATE TABLE "reports" (
  "id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "reporter_id" UUID NOT NULL,
  "description" TEXT NOT NULL,
  "location_lat" DOUBLE PRECISION NOT NULL,
  "location_lng" DOUBLE PRECISION NOT NULL,
  "ai_interpretation" JSONB,
  "duplicate_score" DOUBLE PRECISION,
  "source_channel" "Channel" NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "reports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "reports_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "reports_lat_check" CHECK ("location_lat" >= -90 AND "location_lat" <= 90),
  CONSTRAINT "reports_lng_check" CHECK ("location_lng" >= -180 AND "location_lng" <= 180)
);
CREATE INDEX "reports_case_id_created_at_idx" ON "reports"("case_id", "created_at");
CREATE INDEX "reports_reporter_id_created_at_idx" ON "reports"("reporter_id", "created_at");

CREATE TABLE "evidence" (
  "id" UUID NOT NULL,
  "report_id" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL DEFAULT 'before',
  "url" TEXT NOT NULL,
  "public_id" VARCHAR(255) NOT NULL,
  "uploader_id" UUID NOT NULL,
  "gps_lat" DOUBLE PRECISION NOT NULL,
  "gps_lng" DOUBLE PRECISION NOT NULL,
  "captured_at" TIMESTAMPTZ(6) NOT NULL,
  "checks" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "evidence_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "evidence_lat_check" CHECK ("gps_lat" >= -90 AND "gps_lat" <= 90),
  CONSTRAINT "evidence_lng_check" CHECK ("gps_lng" >= -180 AND "gps_lng" <= 180)
);
CREATE INDEX "evidence_report_id_idx" ON "evidence"("report_id");

CREATE TABLE "audit_log" (
  "id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "actor_id" UUID,
  "actor_role" "Role" NOT NULL,
  "action" VARCHAR(80) NOT NULL,
  "before" JSONB NOT NULL,
  "after" JSONB NOT NULL,
  "reason" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_log_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "audit_log_case_id_created_at_idx" ON "audit_log"("case_id", "created_at");
