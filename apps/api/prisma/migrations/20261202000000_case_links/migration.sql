CREATE TABLE "case_links" (
  "id" UUID NOT NULL,
  "report_id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "linked_by" UUID NOT NULL,
  "match_score" DOUBLE PRECISION NOT NULL,
  "linked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "split_at" TIMESTAMPTZ(6),
  CONSTRAINT "case_links_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "case_links_case_id_linked_at_idx" ON "case_links"("case_id", "linked_at");
CREATE INDEX "case_links_report_id_linked_at_idx" ON "case_links"("report_id", "linked_at");

ALTER TABLE "case_links"
  ADD CONSTRAINT "case_links_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "case_links"
  ADD CONSTRAINT "case_links_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "case_links"
  ADD CONSTRAINT "case_links_linked_by_fkey" FOREIGN KEY ("linked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
