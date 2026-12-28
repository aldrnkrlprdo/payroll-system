-- When the agency granted the loan. Loans entered before this have none.
ALTER TABLE "employee_loans" ADD COLUMN "granted_date" DATE;
