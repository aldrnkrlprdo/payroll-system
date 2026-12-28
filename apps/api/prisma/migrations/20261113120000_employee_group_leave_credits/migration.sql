-- CreateEnum
CREATE TYPE "EmployeeGroup" AS ENUM ('GUARD', 'HEAD_OFFICE');

-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "employee_group" "EmployeeGroup" NOT NULL DEFAULT 'GUARD',
ADD COLUMN     "sl_credits" DECIMAL(5,2),
ADD COLUMN     "vl_credits" DECIMAL(5,2);

-- Staff not on timekeeping (the officers) are head office staff.
UPDATE "employees" SET "employee_group" = 'HEAD_OFFICE' WHERE "fixed_pay_days" IS NOT NULL;
