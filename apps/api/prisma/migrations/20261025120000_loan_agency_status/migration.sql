-- Loans: the fixed loan types become an agency plus a loan type name (listed in Settings),
-- and loans get a status. Existing loans and payroll deductions keep their meaning.

-- CreateEnum
CREATE TYPE "GovAgency" AS ENUM ('SSS', 'PAGIBIG');

-- CreateEnum
CREATE TYPE "LoanStatus" AS ENUM ('ACTIVE', 'ON_HOLD', 'PAID', 'INACTIVE');

-- AlterTable
ALTER TABLE "employee_loans" ADD COLUMN "agency" "GovAgency",
ADD COLUMN "status" "LoanStatus" NOT NULL DEFAULT 'ACTIVE',
ALTER COLUMN "type" SET DATA TYPE TEXT USING "type"::text;

-- AlterTable
ALTER TABLE "payroll_line_deductions" ADD COLUMN "agency" "GovAgency",
ALTER COLUMN "type" SET DATA TYPE TEXT USING "type"::text;

-- Old type → agency and loan type name. The emergency loan is SSS's.
UPDATE "employee_loans" SET
  "agency" = CASE WHEN "type" IN ('PAGIBIG', 'PAGIBIG_CALAMITY') THEN 'PAGIBIG'::"GovAgency" ELSE 'SSS'::"GovAgency" END,
  "type" = CASE "type"
    WHEN 'SSS' THEN 'Salary loan'
    WHEN 'SSS_CALAMITY' THEN 'Calamity loan'
    WHEN 'EMERGENCY' THEN 'Emergency loan'
    WHEN 'PAGIBIG' THEN 'Multi-purpose loan'
    WHEN 'PAGIBIG_CALAMITY' THEN 'Calamity loan'
  END;

UPDATE "payroll_line_deductions" SET
  "agency" = CASE WHEN "type" IN ('PAGIBIG', 'PAGIBIG_CALAMITY') THEN 'PAGIBIG'::"GovAgency" ELSE 'SSS'::"GovAgency" END,
  "type" = CASE "type"
    WHEN 'SSS' THEN 'Salary loan'
    WHEN 'SSS_CALAMITY' THEN 'Calamity loan'
    WHEN 'EMERGENCY' THEN 'Emergency loan'
    WHEN 'PAGIBIG' THEN 'Multi-purpose loan'
    WHEN 'PAGIBIG_CALAMITY' THEN 'Calamity loan'
  END;

-- Loans already ended (the former End button) are inactive.
UPDATE "employee_loans" SET "status" = 'INACTIVE' WHERE "end_date" IS NOT NULL AND "end_date" <= CURRENT_DATE;

ALTER TABLE "employee_loans" ALTER COLUMN "agency" SET NOT NULL;
ALTER TABLE "payroll_line_deductions" ALTER COLUMN "agency" SET NOT NULL;

-- DropEnum
DROP TYPE "LoanType";
