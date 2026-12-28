-- AlterTable
ALTER TABLE "detachments" ADD COLUMN     "primary_approver_id" INTEGER;

-- CreateTable
CREATE TABLE "detachment_approvers" (
    "detachment_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,

    CONSTRAINT "detachment_approvers_pkey" PRIMARY KEY ("detachment_id","user_id")
);

-- CreateIndex
CREATE INDEX "detachment_approvers_user_id_idx" ON "detachment_approvers"("user_id");

-- AddForeignKey
ALTER TABLE "detachments" ADD CONSTRAINT "detachments_primary_approver_id_fkey" FOREIGN KEY ("primary_approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detachment_approvers" ADD CONSTRAINT "detachment_approvers_detachment_id_fkey" FOREIGN KEY ("detachment_id") REFERENCES "detachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detachment_approvers" ADD CONSTRAINT "detachment_approvers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
