-- CreateEnum
CREATE TYPE "project_region" AS ENUM ('REGION_DEFAULT');

-- CreateEnum
CREATE TYPE "project_environment" AS ENUM ('DEVELOPMENT', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "project_tier" AS ENUM ('STARTER', 'DEDICATED');

-- CreateEnum
CREATE TYPE "project_status" AS ENUM ('PENDING', 'PROVISIONING', 'ACTIVE', 'PAUSED', 'FAILED', 'DELETING', 'DELETED');

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "region" "project_region" NOT NULL DEFAULT 'REGION_DEFAULT',
    "environment" "project_environment" NOT NULL,
    "postgres_version" TEXT NOT NULL DEFAULT '17',
    "tier" "project_tier" NOT NULL,
    "status" "project_status" NOT NULL DEFAULT 'PENDING',
    "status_message" TEXT,
    "created_by_id" UUID NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "projects_organization_id_status_idx" ON "projects"("organization_id", "status");

-- CreateIndex
CREATE INDEX "projects_created_by_id_idx" ON "projects"("created_by_id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Project slugs are unique within an organization among projects that are not deleted,
-- so a deleted project's slug can be reused.
CREATE UNIQUE INDEX "projects_organization_id_slug_active_key" ON "projects"("organization_id", "slug") WHERE "deleted_at" IS NULL;
