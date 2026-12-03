-- CreateEnum
CREATE TYPE "backup_type" AS ENUM ('FULL', 'SCHEMA_ONLY');

-- CreateEnum
CREATE TYPE "backup_trigger" AS ENUM ('MANUAL', 'SCHEDULED', 'PRE_RESTORE', 'PRE_DELETE');

-- CreateEnum
CREATE TYPE "backup_format" AS ENUM ('CUSTOM', 'SQL');

-- CreateEnum
CREATE TYPE "job_status" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'DELETED');

-- CreateEnum
CREATE TYPE "export_kind" AS ENUM ('CSV_ZIP', 'JSON_LINES_ZIP');

-- CreateEnum
CREATE TYPE "backup_schedule_preset" AS ENUM ('DAILY', 'WEEKLY');

-- AlterEnum
ALTER TYPE "project_status" ADD VALUE 'RESTORING';

-- CreateTable
CREATE TABLE "backups" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_by_id" UUID,
    "type" "backup_type" NOT NULL,
    "trigger" "backup_trigger" NOT NULL,
    "format" "backup_format" NOT NULL,
    "status" "job_status" NOT NULL DEFAULT 'PENDING',
    "progress" TEXT,
    "size_bytes" BIGINT,
    "storage_key" TEXT,
    "checksum_sha256" VARCHAR(64),
    "encryption_key_id" TEXT,
    "postgres_version" TEXT NOT NULL,
    "error_message" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exports" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "kind" "export_kind" NOT NULL,
    "tables" TEXT[],
    "status" "job_status" NOT NULL DEFAULT 'PENDING',
    "progress" TEXT,
    "size_bytes" BIGINT,
    "storage_key" TEXT,
    "checksum_sha256" VARCHAR(64),
    "encryption_key_id" TEXT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "exports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backup_schedules" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "preset" "backup_schedule_preset" NOT NULL DEFAULT 'DAILY',
    "hour_utc" INTEGER NOT NULL DEFAULT 3,
    "retention_days" INTEGER NOT NULL DEFAULT 7,
    "last_run_at" TIMESTAMPTZ(3),
    "next_run_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "backup_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "restore_jobs" (
    "id" UUID NOT NULL,
    "backup_id" UUID NOT NULL,
    "source_project_id" UUID NOT NULL,
    "target_project_id" UUID,
    "created_by_id" UUID NOT NULL,
    "status" "job_status" NOT NULL DEFAULT 'PENDING',
    "progress" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "restore_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "backups_project_id_created_at_idx" ON "backups"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "backups_status_expires_at_idx" ON "backups"("status", "expires_at");

-- CreateIndex
CREATE INDEX "exports_project_id_created_at_idx" ON "exports"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "exports_status_expires_at_idx" ON "exports"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "backup_schedules_project_id_key" ON "backup_schedules"("project_id");

-- CreateIndex
CREATE INDEX "backup_schedules_enabled_next_run_at_idx" ON "backup_schedules"("enabled", "next_run_at");

-- CreateIndex
CREATE INDEX "restore_jobs_source_project_id_created_at_idx" ON "restore_jobs"("source_project_id", "created_at");

-- CreateIndex
CREATE INDEX "restore_jobs_target_project_id_idx" ON "restore_jobs"("target_project_id");

-- AddForeignKey
ALTER TABLE "backups" ADD CONSTRAINT "backups_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backups" ADD CONSTRAINT "backups_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exports" ADD CONSTRAINT "exports_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exports" ADD CONSTRAINT "exports_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backup_schedules" ADD CONSTRAINT "backup_schedules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "restore_jobs" ADD CONSTRAINT "restore_jobs_backup_id_fkey" FOREIGN KEY ("backup_id") REFERENCES "backups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "restore_jobs" ADD CONSTRAINT "restore_jobs_source_project_id_fkey" FOREIGN KEY ("source_project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "restore_jobs" ADD CONSTRAINT "restore_jobs_target_project_id_fkey" FOREIGN KEY ("target_project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "restore_jobs" ADD CONSTRAINT "restore_jobs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
