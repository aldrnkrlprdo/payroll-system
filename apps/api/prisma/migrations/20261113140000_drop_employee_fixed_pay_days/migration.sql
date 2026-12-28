-- Head office staff and officers are paid the days a month in Settings; employees no longer have fixed days of their own.
ALTER TABLE "employees" DROP COLUMN "fixed_pay_days";
