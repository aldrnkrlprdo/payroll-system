-- Leave filed on the Timesheet is entered in hours: keep them, and the days they make (hours over
-- the hours of a day) without rounding, e.g. 7.5 hours = 0.9375 days.
ALTER TABLE "leave_records" ALTER COLUMN "days" TYPE DECIMAL(8,4);
ALTER TABLE "leave_records" ADD COLUMN "hours" DECIMAL(5,2);
