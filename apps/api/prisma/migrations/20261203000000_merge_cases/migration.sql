ALTER TYPE "CaseStatus" ADD VALUE 'MERGED';

ALTER TABLE "cases" ADD COLUMN "merged_into_id" UUID;
CREATE INDEX "cases_merged_into_id_idx" ON "cases"("merged_into_id");
ALTER TABLE "cases"
  ADD CONSTRAINT "cases_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "cases"("id") ON DELETE SET NULL ON UPDATE CASCADE;
