-- Contractual employees: a Contractual position (Settings → Payroll lists the contractual positions),
-- and the deductions taken from those in one.
ALTER TABLE "employees" ADD COLUMN "contractual_deductions" TEXT[] DEFAULT ARRAY[]::TEXT[];
INSERT INTO "positions" ("code", "name") VALUES ('CONTRACTUAL', 'Contractual') ON CONFLICT ("code") DO NOTHING;
