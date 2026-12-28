-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'PAYROLL_OFFICER', 'APPROVER', 'BILLING', 'VIEWER');

-- CreateEnum
CREATE TYPE "EmploymentStatus" AS ENUM ('ACTIVE', 'NEWLY_HIRED', 'FLOATING', 'RESHUFFLED', 'ON_LEAVE', 'AWOL', 'RESIGNED', 'RETIRED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "PayFrequency" AS ENUM ('SEMI_MONTHLY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "RateType" AS ENUM ('AREA_MINIMUM', 'FIXED_DAILY');

-- CreateEnum
CREATE TYPE "LoanType" AS ENUM ('SSS', 'SSS_CALAMITY', 'EMERGENCY', 'PAGIBIG', 'PAGIBIG_CALAMITY');

-- CreateEnum
CREATE TYPE "CutoffHalf" AS ENUM ('FIRST', 'SECOND', 'BOTH');

-- CreateEnum
CREATE TYPE "DayType" AS ENUM ('REGULAR', 'REGULAR_HOLIDAY', 'REST_DAY_REGULAR_HOLIDAY', 'SPECIAL_HOLIDAY', 'SPECIAL_HOLIDAY_REST_DAY', 'REST_DAY');

-- CreateEnum
CREATE TYPE "HolidayType" AS ENUM ('REGULAR', 'SPECIAL');

-- CreateEnum
CREATE TYPE "HourCategory" AS ENUM ('RWD', 'RWD_OT', 'RWN', 'RWN_OT', 'RHD', 'RHD_OT', 'RHN', 'RHN_OT', 'RDRH', 'RDRH_OT', 'RDRHN', 'RDRHN_OT', 'SHD', 'SHD_OT', 'SHN', 'SHN_OT', 'SHRD', 'SHRD_OT', 'SHRDN', 'SHRDN_OT', 'RD', 'RD_OT', 'RDN', 'RDN_OT');

-- CreateEnum
CREATE TYPE "PeriodStatus" AS ENUM ('OPEN', 'LOCKED', 'FINALIZED');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('STAGED', 'VALIDATED', 'COMMITTED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "LeaveType" AS ENUM ('VACATION', 'SICK', 'EMERGENCY', 'SERVICE_INCENTIVE', 'MATERNITY', 'PATERNITY', 'SOLO_PARENT', 'OTHER');

-- CreateEnum
CREATE TYPE "AttendanceFlagType" AS ENUM ('AWOL', 'ABSENT', 'LATE', 'UNDERTIME');

-- CreateEnum
CREATE TYPE "ExpenseStatus" AS ENUM ('FILED', 'APPROVED', 'REJECTED', 'PAID');

-- CreateEnum
CREATE TYPE "PayrollRunStatus" AS ENUM ('DRAFT', 'FINAL');

-- CreateEnum
CREATE TYPE "StatementStatus" AS ENUM ('DRAFT', 'ISSUED', 'VOID');

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "username" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "user_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "user_id" INTEGER,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "areas" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "areas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "area_minimum_wages" (
    "id" SERIAL NOT NULL,
    "area_id" INTEGER NOT NULL,
    "daily_rate" DECIMAL(12,2) NOT NULL,
    "wage_order" TEXT,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,

    CONSTRAINT "area_minimum_wages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "positions" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "positions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "holidays" (
    "id" SERIAL NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "type" "HolidayType" NOT NULL,
    "area_id" INTEGER,

    CONSTRAINT "holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sss_table" (
    "id" SERIAL NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "range_from" DECIMAL(12,2) NOT NULL,
    "range_to" DECIMAL(12,2),
    "msc" DECIMAL(12,2) NOT NULL,
    "ee_regular" DECIMAL(12,2) NOT NULL,
    "er_regular" DECIMAL(12,2) NOT NULL,
    "ec" DECIMAL(12,2) NOT NULL,
    "ee_mpf" DECIMAL(12,2) NOT NULL,
    "er_mpf" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "sss_table_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "philhealth_rates" (
    "id" SERIAL NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "premium_rate" DECIMAL(6,4) NOT NULL,
    "ee_share" DECIMAL(6,4) NOT NULL,
    "floor" DECIMAL(12,2) NOT NULL,
    "ceiling" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "philhealth_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pagibig_rates" (
    "id" SERIAL NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "low_threshold" DECIMAL(12,2) NOT NULL,
    "ee_rate_low" DECIMAL(6,4) NOT NULL,
    "ee_rate_high" DECIMAL(6,4) NOT NULL,
    "er_rate" DECIMAL(6,4) NOT NULL,
    "max_fund_salary" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "pagibig_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_tables" (
    "id" SERIAL NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "frequency" "PayFrequency" NOT NULL,
    "range_from" DECIMAL(12,2) NOT NULL,
    "base_tax" DECIMAL(12,2) NOT NULL,
    "rate" DECIMAL(6,4) NOT NULL,

    CONSTRAINT "tax_tables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pay_rules" (
    "id" SERIAL NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "day_type" "DayType" NOT NULL,
    "day_multiplier" DECIMAL(6,4) NOT NULL,
    "ot_multiplier" DECIMAL(6,4) NOT NULL,
    "nd_rate" DECIMAL(6,4) NOT NULL,

    CONSTRAINT "pay_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clients" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "tin" TEXT,
    "vat_registered" BOOLEAN NOT NULL DEFAULT true,
    "payment_terms_days" INTEGER NOT NULL DEFAULT 30,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "detachments" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "bu_code" TEXT,
    "area_id" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "detachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_billing_rates" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "detachment_id" INTEGER,
    "position_id" INTEGER,
    "category" "HourCategory" NOT NULL,
    "wage_rate" DECIMAL(12,2) NOT NULL,
    "agency_fee_rate" DECIMAL(12,2) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,

    CONSTRAINT "client_billing_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employees" (
    "id" SERIAL NOT NULL,
    "employee_no" TEXT,
    "last_name" TEXT NOT NULL,
    "first_name" TEXT NOT NULL,
    "middle_name" TEXT,
    "suffix" TEXT,
    "tax_status" TEXT,
    "date_of_birth" DATE,
    "bank_account_enc" TEXT,
    "tin_enc" TEXT,
    "sss_no_enc" TEXT,
    "philhealth_no_enc" TEXT,
    "pagibig_no_enc" TEXT,
    "license_no" TEXT,
    "license_expiry" DATE,
    "date_hired" DATE,
    "position_id" INTEGER NOT NULL,
    "status" "EmploymentStatus" NOT NULL DEFAULT 'ACTIVE',
    "status_effective_date" DATE,
    "pay_frequency" "PayFrequency" NOT NULL DEFAULT 'SEMI_MONTHLY',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_rates" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "rate_type" "RateType" NOT NULL,
    "daily_rate" DECIMAL(12,2),
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_assignments" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "detachment_id" INTEGER NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,

    CONSTRAINT "client_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_loans" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "type" "LoanType" NOT NULL,
    "amortization" DECIMAL(12,2) NOT NULL,
    "deduct_on" "CutoffHalf" NOT NULL,
    "principal" DECIMAL(12,2),
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_loans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_periods" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "half" "CutoffHalf" NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "pay_date" DATE NOT NULL,
    "status" "PeriodStatus" NOT NULL DEFAULT 'OPEN',
    "locked_at" TIMESTAMP(3),
    "locked_by" INTEGER,
    "finalized_at" TIMESTAMP(3),
    "finalized_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dtr_imports" (
    "id" SERIAL NOT NULL,
    "period_id" INTEGER NOT NULL,
    "detachment_id" INTEGER,
    "file_key" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "status" "ImportStatus" NOT NULL DEFAULT 'STAGED',
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "error_count" INTEGER NOT NULL DEFAULT 0,
    "uploaded_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committed_at" TIMESTAMP(3),

    CONSTRAINT "dtr_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dtr_staging" (
    "id" SERIAL NOT NULL,
    "import_id" INTEGER NOT NULL,
    "row_number" INTEGER NOT NULL,
    "raw" JSONB NOT NULL,
    "employee_no" TEXT,
    "employee_id" INTEGER,
    "work_date" DATE,
    "time_in" TEXT,
    "time_out" TEXT,
    "errors" JSONB NOT NULL DEFAULT '[]',
    "is_valid" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "dtr_staging_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dtr_entries" (
    "id" SERIAL NOT NULL,
    "period_id" INTEGER NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "detachment_id" INTEGER NOT NULL,
    "import_id" INTEGER,
    "work_date" DATE NOT NULL,
    "time_in" TEXT NOT NULL,
    "time_out" TEXT NOT NULL,
    "scheduled_in" TEXT,
    "scheduled_out" TEXT,
    "is_rest_day" BOOLEAN NOT NULL DEFAULT false,
    "day_type" "DayType" NOT NULL,
    "late_minutes" INTEGER NOT NULL DEFAULT 0,
    "undertime_minutes" INTEGER NOT NULL DEFAULT 0,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "approved_by" INTEGER,
    "approved_at" TIMESTAMP(3),
    "remarks" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dtr_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dtr_entry_hours" (
    "entry_id" INTEGER NOT NULL,
    "category" "HourCategory" NOT NULL,
    "hours" DECIMAL(6,2) NOT NULL,

    CONSTRAINT "dtr_entry_hours_pkey" PRIMARY KEY ("entry_id","category")
);

-- CreateTable
CREATE TABLE "leave_records" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "type" "LeaveType" NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "days" DECIMAL(6,2) NOT NULL,
    "is_paid" BOOLEAN NOT NULL DEFAULT false,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "approved_by" INTEGER,
    "remarks" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_flags" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "period_id" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "type" "AttendanceFlagType" NOT NULL,
    "minutes" INTEGER,
    "remarks" TEXT,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "period_id" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "expense_date" DATE NOT NULL,
    "status" "ExpenseStatus" NOT NULL DEFAULT 'FILED',
    "filed_by" INTEGER NOT NULL,
    "approved_by" INTEGER,
    "approved_at" TIMESTAMP(3),
    "payroll_line_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_attachments" (
    "id" SERIAL NOT NULL,
    "expense_id" INTEGER NOT NULL,
    "file_key" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_runs" (
    "id" SERIAL NOT NULL,
    "period_id" INTEGER NOT NULL,
    "status" "PayrollRunStatus" NOT NULL DEFAULT 'DRAFT',
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "computed_by" INTEGER NOT NULL,
    "notes" TEXT,

    CONSTRAINT "payroll_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_lines" (
    "id" SERIAL NOT NULL,
    "run_id" INTEGER NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "detachment_id" INTEGER,
    "daily_rate" DECIMAL(12,2) NOT NULL,
    "hourly_rate" DECIMAL(12,4) NOT NULL,
    "tax_status" TEXT,
    "minimum_wage_earner" BOOLEAN NOT NULL,
    "sss_bracket_id" INTEGER,
    "sss_msc" DECIMAL(12,2),
    "tax_bracket_id" INTEGER,
    "details" JSONB NOT NULL,
    "basic_pay" DECIMAL(12,2) NOT NULL,
    "sil_incentive" DECIMAL(12,2) NOT NULL,
    "night_diff_pay" DECIMAL(12,2) NOT NULL,
    "overtime_pay" DECIMAL(12,2) NOT NULL,
    "rest_day_pay" DECIMAL(12,2) NOT NULL,
    "holiday_pay" DECIMAL(12,2) NOT NULL,
    "allowance" DECIMAL(12,2) NOT NULL,
    "gross_pay" DECIMAL(12,2) NOT NULL,
    "sss_ee" DECIMAL(12,2) NOT NULL,
    "sss_er" DECIMAL(12,2) NOT NULL,
    "sss_ec" DECIMAL(12,2) NOT NULL,
    "philhealth_ee" DECIMAL(12,2) NOT NULL,
    "philhealth_er" DECIMAL(12,2) NOT NULL,
    "pagibig_ee" DECIMAL(12,2) NOT NULL,
    "pagibig_er" DECIMAL(12,2) NOT NULL,
    "withholding_tax" DECIMAL(12,2) NOT NULL,
    "cash_bond" DECIMAL(12,2) NOT NULL,
    "loan_total" DECIMAL(12,2) NOT NULL,
    "total_deductions" DECIMAL(12,2) NOT NULL,
    "reimbursements" DECIMAL(12,2) NOT NULL,
    "adjustments" DECIMAL(12,2) NOT NULL,
    "net_pay" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "payroll_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_line_deductions" (
    "id" SERIAL NOT NULL,
    "line_id" INTEGER NOT NULL,
    "loan_id" INTEGER,
    "type" "LoanType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "payroll_line_deductions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payroll_adjustments" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "period_id" INTEGER NOT NULL,
    "source_period_id" INTEGER,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payslips" (
    "id" SERIAL NOT NULL,
    "line_id" INTEGER NOT NULL,
    "file_key" TEXT NOT NULL,
    "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payslips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_statements" (
    "id" SERIAL NOT NULL,
    "statement_no" TEXT,
    "client_id" INTEGER NOT NULL,
    "detachment_id" INTEGER,
    "period_id" INTEGER NOT NULL,
    "statement_date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "wages_total" DECIMAL(12,2) NOT NULL,
    "agency_fee_total" DECIMAL(12,2) NOT NULL,
    "vat_rate" DECIMAL(6,4) NOT NULL,
    "vat_amount" DECIMAL(12,2) NOT NULL,
    "adjustments" DECIMAL(12,2) NOT NULL,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "status" "StatementStatus" NOT NULL DEFAULT 'DRAFT',
    "issued_at" TIMESTAMP(3),
    "file_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_lines" (
    "id" SERIAL NOT NULL,
    "statement_id" INTEGER NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "position_name" TEXT NOT NULL,
    "category" "HourCategory" NOT NULL,
    "rendered_hours" DECIMAL(6,2) NOT NULL,
    "confirmed_hours" DECIMAL(6,2) NOT NULL,
    "wage_rate" DECIMAL(12,2) NOT NULL,
    "agency_fee_rate" DECIMAL(12,2) NOT NULL,
    "wages_amount" DECIMAL(12,2) NOT NULL,
    "agency_fee_amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "billing_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "received_date" DATE NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" TEXT NOT NULL,
    "reference_no" TEXT,
    "notes" TEXT,
    "recorded_by" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" SERIAL NOT NULL,
    "payment_id" INTEGER NOT NULL,
    "statement_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "audit_log_entity_entity_id_idx" ON "audit_log"("entity", "entity_id");

-- CreateIndex
CREATE INDEX "audit_log_created_at_idx" ON "audit_log"("created_at");

-- CreateIndex
CREATE INDEX "audit_log_user_id_idx" ON "audit_log"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "areas_code_key" ON "areas"("code");

-- CreateIndex
CREATE INDEX "area_minimum_wages_area_id_effective_from_idx" ON "area_minimum_wages"("area_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "positions_code_key" ON "positions"("code");

-- CreateIndex
CREATE UNIQUE INDEX "holidays_date_area_id_key" ON "holidays"("date", "area_id");

-- CreateIndex
CREATE INDEX "sss_table_effective_from_idx" ON "sss_table"("effective_from");

-- CreateIndex
CREATE INDEX "tax_tables_frequency_effective_from_idx" ON "tax_tables"("frequency", "effective_from");

-- CreateIndex
CREATE INDEX "pay_rules_effective_from_idx" ON "pay_rules"("effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "clients_code_key" ON "clients"("code");

-- CreateIndex
CREATE UNIQUE INDEX "detachments_client_id_name_key" ON "detachments"("client_id", "name");

-- CreateIndex
CREATE INDEX "client_billing_rates_client_id_effective_from_idx" ON "client_billing_rates"("client_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "employees_employee_no_key" ON "employees"("employee_no");

-- CreateIndex
CREATE INDEX "employees_last_name_first_name_idx" ON "employees"("last_name", "first_name");

-- CreateIndex
CREATE INDEX "employees_status_idx" ON "employees"("status");

-- CreateIndex
CREATE INDEX "employee_rates_employee_id_effective_from_idx" ON "employee_rates"("employee_id", "effective_from");

-- CreateIndex
CREATE INDEX "client_assignments_employee_id_start_date_idx" ON "client_assignments"("employee_id", "start_date");

-- CreateIndex
CREATE INDEX "client_assignments_detachment_id_idx" ON "client_assignments"("detachment_id");

-- CreateIndex
CREATE INDEX "employee_loans_employee_id_idx" ON "employee_loans"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_periods_code_key" ON "payroll_periods"("code");

-- CreateIndex
CREATE INDEX "dtr_staging_import_id_idx" ON "dtr_staging"("import_id");

-- CreateIndex
CREATE INDEX "dtr_entries_period_id_status_idx" ON "dtr_entries"("period_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "dtr_entries_employee_id_work_date_time_in_key" ON "dtr_entries"("employee_id", "work_date", "time_in");

-- CreateIndex
CREATE INDEX "leave_records_employee_id_start_date_idx" ON "leave_records"("employee_id", "start_date");

-- CreateIndex
CREATE INDEX "attendance_flags_period_id_idx" ON "attendance_flags"("period_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_flags_employee_id_date_type_key" ON "attendance_flags"("employee_id", "date", "type");

-- CreateIndex
CREATE INDEX "expenses_period_id_status_idx" ON "expenses"("period_id", "status");

-- CreateIndex
CREATE INDEX "payroll_runs_period_id_idx" ON "payroll_runs"("period_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_lines_run_id_employee_id_key" ON "payroll_lines"("run_id", "employee_id");

-- CreateIndex
CREATE INDEX "payroll_adjustments_period_id_idx" ON "payroll_adjustments"("period_id");

-- CreateIndex
CREATE UNIQUE INDEX "payslips_line_id_key" ON "payslips"("line_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_statements_statement_no_key" ON "billing_statements"("statement_no");

-- CreateIndex
CREATE INDEX "billing_statements_client_id_status_idx" ON "billing_statements"("client_id", "status");

-- CreateIndex
CREATE INDEX "billing_lines_statement_id_idx" ON "billing_lines"("statement_id");

-- CreateIndex
CREATE INDEX "payments_client_id_received_date_idx" ON "payments"("client_id", "received_date");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocations_payment_id_statement_id_key" ON "payment_allocations"("payment_id", "statement_id");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "area_minimum_wages" ADD CONSTRAINT "area_minimum_wages_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "areas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detachments" ADD CONSTRAINT "detachments_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detachments" ADD CONSTRAINT "detachments_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_billing_rates" ADD CONSTRAINT "client_billing_rates_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_billing_rates" ADD CONSTRAINT "client_billing_rates_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_billing_rates" ADD CONSTRAINT "client_billing_rates_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "positions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "positions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_rates" ADD CONSTRAINT "employee_rates_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_assignments" ADD CONSTRAINT "client_assignments_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_assignments" ADD CONSTRAINT "client_assignments_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_imports" ADD CONSTRAINT "dtr_imports_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_imports" ADD CONSTRAINT "dtr_imports_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_staging" ADD CONSTRAINT "dtr_staging_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "dtr_imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_entries" ADD CONSTRAINT "dtr_entries_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_entries" ADD CONSTRAINT "dtr_entries_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_entries" ADD CONSTRAINT "dtr_entries_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_entries" ADD CONSTRAINT "dtr_entries_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "dtr_imports"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dtr_entry_hours" ADD CONSTRAINT "dtr_entry_hours_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "dtr_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_records" ADD CONSTRAINT "leave_records_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_flags" ADD CONSTRAINT "attendance_flags_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_flags" ADD CONSTRAINT "attendance_flags_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_payroll_line_id_fkey" FOREIGN KEY ("payroll_line_id") REFERENCES "payroll_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_attachments" ADD CONSTRAINT "expense_attachments_expense_id_fkey" FOREIGN KEY ("expense_id") REFERENCES "expenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "payroll_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_line_deductions" ADD CONSTRAINT "payroll_line_deductions_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "payroll_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_line_deductions" ADD CONSTRAINT "payroll_line_deductions_loan_id_fkey" FOREIGN KEY ("loan_id") REFERENCES "employee_loans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_source_period_id_fkey" FOREIGN KEY ("source_period_id") REFERENCES "payroll_periods"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "payroll_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_lines" ADD CONSTRAINT "billing_lines_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "billing_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_lines" ADD CONSTRAINT "billing_lines_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "billing_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
