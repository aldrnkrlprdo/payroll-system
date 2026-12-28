-- A monthly salary: payroll's daily rate is it over the days a month in Settings (e.g. 26).
ALTER TYPE "RateType" ADD VALUE 'MONTHLY';
ALTER TABLE "employee_rates" ADD COLUMN "monthly_rate" DECIMAL(12,2);
