-- Migration 0195: TOP_SPEED_MPH is fed by the fastest 10 yd fly with a 20 or 30 yd run-in (number provisional; renumber at merge)
--
-- TOP_SPEED_MPH is a derived metric (formula 10/fly10_time*2.045, set by hand in production) that only read
-- FLY10_TIME (20 yd run-in). Calculator option `alternativeSources` lets its fly10_time variable also take FLY10_TIME_RI30
-- (30 yd run-in): the day's top speed is the fastest of the two. Run-ins of 5, 10 and 15 yd never count.
--
--   A - dependent_metrics gets both codes (so writing either one triggers the calculation) and calculation_config
--       gets alternativeSources. Only the row still carrying the production formula is touched, so an admin's own
--       formula stays. Idempotent.
--   B - the description (stock 0192 text only) says what the number is.
-- Existing days are not recalculated here: run the org-admin derived-metric recalculation, or edit/re-save a leg.

UPDATE site_metrics
   SET dependent_metrics = ARRAY['FLY10_TIME', 'FLY10_TIME_RI30'],
       -- the calculator only reads alternativeSources with an explicit same_date, so a config without one gets it
       calculation_config = '{"dateMatchStrategy":"same_date"}'::jsonb
         || COALESCE(calculation_config, '{"missingSourceBehavior":"skip"}'::jsonb)
         || '{"alternativeSources":{"FLY10_TIME":["FLY10_TIME_RI30"]}}'::jsonb,
       updated_at = NOW()
 WHERE code = 'TOP_SPEED_MPH'
   AND is_derived = true
   AND formula = '10/fly10_time*2.045'
   -- alternativeSources is only valid with the plain same_date strategy (the admin schema rejects it otherwise)
   AND COALESCE(calculation_config->>'dateMatchStrategy', 'same_date') = 'same_date'
   AND calculation_config->>'sourceSelection' IS NULL
   AND calculation_config->>'anchorMetric' IS NULL;

UPDATE site_metrics
   SET description = 'Top running speed in miles per hour: the average speed over the fastest 10-yard fly with a 20 or 30 yard run-in. Being an average over 10 yards, it reads about 1-3% below a GPS or radar peak.',
       updated_at = NOW()
 WHERE code = 'TOP_SPEED_MPH'
   AND description = 'Top running speed reached during a sprint, in miles per hour. From timing gates it is worked out from the fastest 10 yards of a dash and reads about 1-3% below a GPS or radar peak.';

DO $$
BEGIN
  RAISE NOTICE 'Migration 0195: TOP_SPEED_MPH takes the fastest of FLY10_TIME and FLY10_TIME_RI30 (rows with another formula are untouched).';
END $$;
