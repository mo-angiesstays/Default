-- One-off change to the data, not to the tables. Live database only.
--
-- TurnKeep is being used for eight listings for now (1075 Cypress Tiny Home,
-- Boho, 1431 Sherman, 818 W 11th Ave, 1257 1/2 Warner Tiny Cabin, 1193 and
-- 1195 E 9th, 3209 Chamberlain). Everything else that was imported is switched
-- off here, exactly as the Archive button on a property does it: the property
-- is marked inactive, and its open jobs that have a calendar event are flagged
-- so the hourly calendar job takes those events down. That job removes an
-- archived property's events without emailing anyone.
--
-- The listings are named one by one, by Hostaway id, so a listing imported
-- after this was written is left alone. Any of them can be brought back from
-- the Properties page (show archived, open it, Restore).
--
-- The database name keeps this off the test site and off development copies,
-- which hold the same listings.

UPDATE "Task" AS t
SET "googleSyncedAt" = NULL
FROM "Property" AS p
WHERE current_database() = 'turnkeep_db'
  AND p."id" = t."propertyId"
  AND p."active"
  AND t."googleEventId" IS NOT NULL
  AND t."status" NOT IN ('COMPLETED', 'VERIFIED')
  AND (
    p."hostawayListingId" IN (
      '245474', -- 1075 Cypress St
      '590807', -- 163 Lancaster ADU (K&S)
      '590784', -- 163 Lancaster MAIN (K&S)
      '590785', -- 209 Mountain House Villa (K&S)
      '590783', -- 219 Basque, Truckee (K&S)
      '590786', -- 2901 Compton (K&S)
      '562683', -- 2270 N Lindo
      '359834', -- 2 Farmhouse-Inspired Retreat
      '576966', -- 3261 Mystery Run
      '245487', -- Arcadian
      '387000', -- BV3 RM1
      '245462', -- BV3 RM2
      '387002', -- BV3 RM3 New
      '363967', -- BV3 RM4
      '388090', -- Chic & Comfy Chicago Getaway
      '398846', -- E Oak St Unit 3
      '245492', -- Honey Run
      '253675', -- Humboldt 10
      '245476', -- Humboldt 9
      '351739', -- Unique Container Home
      '245486'  -- Wolfe Cabin Donner Lake
    )
    -- The three sample properties the app was set up with.
    OR (
      p."hostawayListingId" IS NULL
      AND p."name" IN ('Downtown Loft', 'Ridge House', 'Seaside Cottage')
    )
  );

UPDATE "Property"
SET "active" = false, "updatedAt" = CURRENT_TIMESTAMP
WHERE current_database() = 'turnkeep_db'
  AND "active"
  AND (
    "hostawayListingId" IN (
      '245474', '590807', '590784', '590785', '590783', '590786', '562683',
      '359834', '576966', '245487', '387000', '245462', '387002', '363967',
      '388090', '398846', '245492', '253675', '245476', '351739', '245486'
    )
    OR (
      "hostawayListingId" IS NULL
      AND "name" IN ('Downtown Loft', 'Ridge House', 'Seaside Cottage')
    )
  );
