-- Names and IDs as a client's third-party DTR (Zen Hours) writes them, matched to an employee by
-- hand on an upload, so later uploads for the client find the employee by them.
CREATE TYPE "EmployeeAliasKind" AS ENUM ('NAME', 'ID');

CREATE TABLE "employee_aliases" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "kind" "EmployeeAliasKind" NOT NULL,
    "alias" TEXT NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "matched_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_aliases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "employee_aliases_client_id_kind_alias_key" ON "employee_aliases"("client_id", "kind", "alias");

ALTER TABLE "employee_aliases" ADD CONSTRAINT "employee_aliases_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "employee_aliases" ADD CONSTRAINT "employee_aliases_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
