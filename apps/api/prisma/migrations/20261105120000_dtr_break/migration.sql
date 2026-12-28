-- Unpaid break of a DTR entry's shift (Settings → Shifts), left out of its hours.
ALTER TABLE "dtr_entries" ADD COLUMN "break_minutes" INTEGER NOT NULL DEFAULT 0;
