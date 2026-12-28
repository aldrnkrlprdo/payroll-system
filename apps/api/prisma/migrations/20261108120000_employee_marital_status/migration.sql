-- CreateEnum
CREATE TYPE "MaritalStatus" AS ENUM ('SINGLE', 'MARRIED', 'WIDOWED', 'SEPARATED', 'SINGLE_PARENT');

-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "marital_status" "MaritalStatus";
