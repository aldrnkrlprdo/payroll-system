-- CreateEnum
CREATE TYPE "AddOnAppliesTo" AS ENUM ('RENDERED_HOURS', 'CONFIRMED_HOURS', 'HOURLY_RATE', 'AMOUNT');

-- CreateEnum
CREATE TYPE "AddOnType" AS ENUM ('DEDUCTION', 'ADD');

-- AlterTable
ALTER TABLE "billing_statements" ADD COLUMN     "add_ons" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "client_add_on_rates" (
    "id" SERIAL NOT NULL,
    "client_id" INTEGER NOT NULL,
    "detachment_id" INTEGER,
    "name" TEXT NOT NULL,
    "applies_to" "AddOnAppliesTo" NOT NULL,
    "type" "AddOnType" NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_add_on_rates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "client_add_on_rates_client_id_effective_from_idx" ON "client_add_on_rates"("client_id", "effective_from");

-- AddForeignKey
ALTER TABLE "client_add_on_rates" ADD CONSTRAINT "client_add_on_rates_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_add_on_rates" ADD CONSTRAINT "client_add_on_rates_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

