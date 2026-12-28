-- Detachments whose DTR comes as Zen Hours (hours per category for the whole cut-off, as on the
-- client's billing summary) get the Zen Hours template and review view. Others keep the OIC/SIC
-- DTR Summary.
ALTER TABLE "detachments" ADD COLUMN "zen_hours" BOOLEAN NOT NULL DEFAULT false;
