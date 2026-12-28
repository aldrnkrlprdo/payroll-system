-- Leave marked in an uploaded DTR Summary ("VL", "SL 4" in a day's RG cell): staged with the
-- import, and filed for approval when it is committed.
ALTER TABLE "dtr_imports" ADD COLUMN "leave_rows" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "leave_records" ADD COLUMN "import_id" INTEGER;
ALTER TABLE "leave_records" ADD CONSTRAINT "leave_records_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "dtr_imports"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "leave_records_import_id_idx" ON "leave_records"("import_id");
