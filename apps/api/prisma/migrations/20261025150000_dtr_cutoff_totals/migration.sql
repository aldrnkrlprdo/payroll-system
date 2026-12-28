-- A Zen Hours upload records a guard's hours per category for the whole cut-off, as on the
-- client's billing summary, without times. Such entries have no time in or out.
ALTER TABLE "dtr_entries" ALTER COLUMN "time_in" DROP NOT NULL,
ALTER COLUMN "time_out" DROP NOT NULL;
