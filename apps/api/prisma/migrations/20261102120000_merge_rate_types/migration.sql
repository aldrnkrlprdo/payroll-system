-- "Above minimum wage" and "Fixed daily rate" become one: a daily rate of the employee's own.
UPDATE "employee_rates" SET "rate_type" = 'FIXED_DAILY' WHERE "rate_type" = 'ABOVE_MINIMUM';

ALTER TYPE "RateType" RENAME TO "RateType_old";
CREATE TYPE "RateType" AS ENUM ('AREA_MINIMUM', 'FIXED_DAILY');
ALTER TABLE "employee_rates" ALTER COLUMN "rate_type" TYPE "RateType" USING "rate_type"::text::"RateType";
DROP TYPE "RateType_old";
