-- AlterTable
ALTER TABLE "runtime_configs" ADD COLUMN     "piNpmPackage" TEXT NOT NULL DEFAULT '@mariozechner/pi-coding-agent',
ADD COLUMN     "piVersion" TEXT NOT NULL DEFAULT '0.73.1';
