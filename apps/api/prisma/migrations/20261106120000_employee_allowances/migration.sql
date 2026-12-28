-- Allowances of one employee's own, and how a Settings allowance is paid to them (Employee → Allowances).
CREATE TABLE "employee_allowances" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(12,2),
    "basis" TEXT,
    "taxable" BOOLEAN NOT NULL DEFAULT false,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_allowances_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "employee_allowances_employee_id_idx" ON "employee_allowances"("employee_id");

ALTER TABLE "employee_allowances" ADD CONSTRAINT "employee_allowances_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
