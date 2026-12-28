-- The cash bond moved to the allowances in Settings, with any other deductions set there.
ALTER TABLE "payroll_lines" RENAME COLUMN "cash_bond" TO "other_deductions";
