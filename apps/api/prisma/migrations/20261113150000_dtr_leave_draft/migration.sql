-- DTR and leave saved on DTR Entry stay drafts, seen only by the employee, until submitted for approval.
ALTER TABLE "dtr_entries" ADD COLUMN     "draft" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "leave_records" ADD COLUMN     "draft" BOOLEAN NOT NULL DEFAULT false;
