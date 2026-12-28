-- Payments are recorded per detachment (store) rather than per client.
ALTER TABLE "payments" ADD COLUMN "detachment_id" INTEGER;

CREATE INDEX "payments_detachment_id_received_date_idx" ON "payments"("detachment_id", "received_date");

ALTER TABLE "payments" ADD CONSTRAINT "payments_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Payments recorded so far take the detachment of the statements they paid, when those are all one.
UPDATE "payments" p SET "detachment_id" = d.detachment_id
FROM (
  SELECT a."payment_id", MIN(s."detachment_id") AS detachment_id
  FROM "payment_allocations" a JOIN "billing_statements" s ON s."id" = a."statement_id"
  GROUP BY a."payment_id"
  HAVING COUNT(DISTINCT s."detachment_id") = 1
) d
WHERE p."id" = d."payment_id";
