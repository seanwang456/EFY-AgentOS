-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "allowedToolsOverride" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "skills" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "trashPath" TEXT;

-- CreateIndex
CREATE INDEX "skills_tenantId_deletedAt_idx" ON "skills"("tenantId", "deletedAt");
