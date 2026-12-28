-- Approver and Billing users who upload a detachment's DTR (DTR Upload for those detachments only).
CREATE TABLE "detachment_uploaders" (
    "detachment_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,

    CONSTRAINT "detachment_uploaders_pkey" PRIMARY KEY ("detachment_id","user_id")
);

CREATE INDEX "detachment_uploaders_user_id_idx" ON "detachment_uploaders"("user_id");

ALTER TABLE "detachment_uploaders" ADD CONSTRAINT "detachment_uploaders_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "detachment_uploaders" ADD CONSTRAINT "detachment_uploaders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
