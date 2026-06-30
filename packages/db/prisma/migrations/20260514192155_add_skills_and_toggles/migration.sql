-- CreateTable
CREATE TABLE "skills" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "allowedTools" JSONB,
    "disableModelInvocation" BOOLEAN NOT NULL DEFAULT false,
    "path" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'efy',
    "raw" JSONB,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "skills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "skill_toggles" (
    "id" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "userId" TEXT,
    "workspaceId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "skill_toggles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "skills_tenantId_scope_idx" ON "skills"("tenantId", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "skills_tenantId_scope_workspaceId_name_key" ON "skills"("tenantId", "scope", "workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "skill_toggles_skillId_userId_workspaceId_key" ON "skill_toggles"("skillId", "userId", "workspaceId");

-- AddForeignKey
ALTER TABLE "skills" ADD CONSTRAINT "skills_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skills" ADD CONSTRAINT "skills_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_toggles" ADD CONSTRAINT "skill_toggles_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;
