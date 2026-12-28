-- Loans are deducted by agency: SSS on the 10th payroll (the 16th-end cut-off), Pag-IBIG on
-- the 25th payroll (the 1st-15th cut-off). Existing loans follow the same schedule.
UPDATE "employee_loans" SET "deduct_on" = CASE "agency" WHEN 'SSS' THEN 'SECOND'::"CutoffHalf" ELSE 'FIRST'::"CutoffHalf" END;
