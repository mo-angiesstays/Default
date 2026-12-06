-- AlterTable
ALTER TABLE "TaskChecklistItem" ADD COLUMN     "photoUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Items that already have their one photo keep it as the first of the list.
UPDATE "TaskChecklistItem" SET "photoUrls" = ARRAY["photoUrl"] WHERE "photoUrl" IS NOT NULL;
