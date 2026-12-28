-- The SIL days and cash bond moved from the payroll settings to the allowances: write them there
-- as an allowance and a deduction (ahead of any saved allowances), and drop the old keys.
WITH old AS (
  SELECT "value" AS payroll FROM "system_settings"
  WHERE "key" = 'payroll' AND ("value" ? 'silDaysPerYear' OR "value" ? 'cashBondPerCutoff')
), moved AS (
  SELECT COALESCE(jsonb_agg(item ORDER BY ord), '[]'::jsonb) AS items
  FROM old, LATERAL (
    SELECT 1 AS ord, jsonb_build_object(
      'name', 'Service incentive leave', 'kind', 'EARNING', 'amount', payroll->>'silDaysPerYear',
      'basis', 'DAYS_PER_YEAR', 'taxable', true, 'appliesTo', 'ALL', 'ids', '[]'::jsonb) AS item
    WHERE COALESCE((payroll->>'silDaysPerYear')::numeric, 0) > 0
    UNION ALL
    SELECT 2, jsonb_build_object(
      'name', 'Cash bond', 'kind', 'DEDUCTION', 'amount', payroll->>'cashBondPerCutoff',
      'basis', 'PER_CUTOFF', 'taxable', false, 'appliesTo', 'ALL', 'ids', '[]'::jsonb)
    WHERE COALESCE((payroll->>'cashBondPerCutoff')::numeric, 0) > 0
  ) items
)
INSERT INTO "system_settings" ("key", "value", "updated_at")
SELECT 'allowances', moved.items, CURRENT_TIMESTAMP FROM old, moved
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value" || "system_settings"."value", "updated_at" = CURRENT_TIMESTAMP;

UPDATE "system_settings" SET "value" = "value" - 'silDaysPerYear' - 'cashBondPerCutoff', "updated_at" = CURRENT_TIMESTAMP
WHERE "key" = 'payroll';
