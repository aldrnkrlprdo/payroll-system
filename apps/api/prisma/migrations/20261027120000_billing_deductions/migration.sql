-- Deductions from Settings > Billing (e.g. 2% EWT on the agency fee), taken off a statement's
-- total. Each statement keeps the deductions it was computed with.
ALTER TABLE "billing_statements" ADD COLUMN "deductions" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN "deductions_total" DECIMAL(12,2) NOT NULL DEFAULT 0;
