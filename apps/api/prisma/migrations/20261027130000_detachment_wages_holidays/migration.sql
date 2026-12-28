-- Minimum wages and local holidays move from wage regions (areas) to detachments, and the areas
-- go. Each detachment starts with its region's wage history and local holidays, so pay stays the same.

-- CreateTable
CREATE TABLE "minimum_wages" (
    "id" SERIAL NOT NULL,
    "detachment_id" INTEGER NOT NULL,
    "daily_rate" DECIMAL(12,2) NOT NULL,
    "wage_order" TEXT,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    CONSTRAINT "minimum_wages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "holiday_detachments" (
    "holiday_id" INTEGER NOT NULL,
    "detachment_id" INTEGER NOT NULL,
    CONSTRAINT "holiday_detachments_pkey" PRIMARY KEY ("holiday_id","detachment_id")
);

-- CreateIndex
CREATE INDEX "minimum_wages_detachment_id_effective_from_idx" ON "minimum_wages"("detachment_id", "effective_from");
CREATE INDEX "holiday_detachments_detachment_id_idx" ON "holiday_detachments"("detachment_id");
CREATE INDEX "holidays_date_idx" ON "holidays"("date");

-- AddForeignKey
ALTER TABLE "minimum_wages" ADD CONSTRAINT "minimum_wages_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "holiday_detachments" ADD CONSTRAINT "holiday_detachments_holiday_id_fkey" FOREIGN KEY ("holiday_id") REFERENCES "holidays"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "holiday_detachments" ADD CONSTRAINT "holiday_detachments_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each detachment takes its region's wages and local holidays.
INSERT INTO "minimum_wages" ("detachment_id", "daily_rate", "wage_order", "effective_from", "effective_to")
SELECT d."id", w."daily_rate", w."wage_order", w."effective_from", w."effective_to"
FROM "area_minimum_wages" w
JOIN "detachments" d ON d."area_id" = w."area_id"
ORDER BY d."id", w."effective_from";

INSERT INTO "holiday_detachments" ("holiday_id", "detachment_id")
SELECT h."id", d."id"
FROM "holidays" h
JOIN "detachments" d ON d."area_id" = h."area_id";

-- A local holiday of a region with no detachments would otherwise turn national.
DELETE FROM "holidays" h
WHERE h."area_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "holiday_detachments" x WHERE x."holiday_id" = h."id");

-- DropForeignKey
ALTER TABLE "area_minimum_wages" DROP CONSTRAINT "area_minimum_wages_area_id_fkey";
ALTER TABLE "detachments" DROP CONSTRAINT "detachments_area_id_fkey";
ALTER TABLE "holidays" DROP CONSTRAINT "holidays_area_id_fkey";

-- DropIndex
DROP INDEX "holidays_date_area_id_key";

-- AlterTable
ALTER TABLE "detachments" DROP COLUMN "area_id";
ALTER TABLE "holidays" DROP COLUMN "area_id";

-- DropTable
DROP TABLE "area_minimum_wages";
DROP TABLE "areas";
