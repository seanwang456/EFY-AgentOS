-- AlterTable
ALTER TABLE "users" ADD COLUMN     "systemRole" TEXT NOT NULL DEFAULT 'member';

-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN     "scope" TEXT NOT NULL DEFAULT 'user';

-- CreateTable
CREATE TABLE "workspace_memberships" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workspace_memberships_workspaceId_idx" ON "workspace_memberships"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_memberships_userId_workspaceId_key" ON "workspace_memberships"("userId", "workspaceId");

-- AddForeignKey
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- DataMigration: 既有 local_admin 用户提升为 systemRole=admin (docs/11 §8.1)
UPDATE "users" SET "systemRole" = 'admin' WHERE "role" = 'local_admin';

-- DataMigration: 既有 (user, workspace) 1:1 关系迁移为 owner membership (docs/11 §8.1)
INSERT INTO "workspace_memberships" ("id", "userId", "workspaceId", "role", "createdAt")
SELECT
  'mig_' || substring(md5("id" || "userId") from 1 for 21),
  "userId",
  "id",
  'owner',
  NOW()
FROM "workspaces"
ON CONFLICT ("userId", "workspaceId") DO NOTHING;
