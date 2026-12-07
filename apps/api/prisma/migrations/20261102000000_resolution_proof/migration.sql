CREATE TABLE "resolution_proofs" (
  "id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "submitted_by" UUID NOT NULL,
  "url" TEXT NOT NULL,
  "public_id" VARCHAR(255) NOT NULL,
  "gps_lat" DOUBLE PRECISION NOT NULL,
  "gps_lng" DOUBLE PRECISION NOT NULL,
  "captured_at" TIMESTAMPTZ(6) NOT NULL,
  "notes" TEXT NOT NULL,
  "decision" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ(6),
  "review_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "resolution_proofs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "resolution_proofs_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "resolution_proofs_lat_check" CHECK ("gps_lat" >= -90 AND "gps_lat" <= 90),
  CONSTRAINT "resolution_proofs_lng_check" CHECK ("gps_lng" >= -180 AND "gps_lng" <= 180),
  CONSTRAINT "resolution_proofs_decision_check" CHECK ("decision" IN ('PENDING', 'APPROVED', 'REJECTED'))
);
CREATE INDEX "resolution_proofs_case_id_created_at_idx" ON "resolution_proofs"("case_id", "created_at");
