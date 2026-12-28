-- A guard's rest day is paid and billed as a regular day: the rest-day premium pay rules go.
DELETE FROM "pay_rules" WHERE "day_type" IN ('REST_DAY', 'REST_DAY_REGULAR_HOLIDAY', 'SPECIAL_HOLIDAY_REST_DAY');
