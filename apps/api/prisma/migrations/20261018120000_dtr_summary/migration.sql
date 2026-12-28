-- The client's DTR Summary records RG and OT hours per day under a Day or Night shift.

-- When each detachment's Day and Night shifts start; a day's hours are counted from there.
ALTER TABLE "detachments" ADD COLUMN "day_shift_start" TEXT NOT NULL DEFAULT '06:00',
ADD COLUMN "night_shift_start" TEXT NOT NULL DEFAULT '18:00';

-- Keep the recorded RG/OT split when hours are recomputed.
ALTER TABLE "dtr_entries" ADD COLUMN "regular_minutes" INTEGER;
