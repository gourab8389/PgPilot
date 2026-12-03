-- CreateEnum
CREATE TYPE "bucket_status" AS ENUM ('ACTIVE', 'DELETING', 'DELETED');

-- CreateEnum
CREATE TYPE "storage_key_scope" AS ENUM ('PROJECT_ALL', 'BUCKET_LIST');

-- CreateEnum
CREATE TYPE "storage_key_permission" AS ENUM ('READ_ONLY', 'READ_WRITE');

-- CreateTable
CREATE TABLE "buckets" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "backend_name" TEXT NOT NULL,
    "public" BOOLEAN NOT NULL DEFAULT false,
    "size_limit_bytes" BIGINT,
    "allowed_mime_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "max_file_size_bytes" BIGINT,
    "status" "bucket_status" NOT NULL DEFAULT 'ACTIVE',
    "bytes_used" BIGINT NOT NULL DEFAULT 0,
    "object_count" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "buckets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storage_keys" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "access_key_id" TEXT NOT NULL,
    "secret_ciphertext" TEXT NOT NULL,
    "secret_key_id" TEXT NOT NULL,
    "scope" "storage_key_scope" NOT NULL,
    "bucket_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "permission" "storage_key_permission" NOT NULL,
    "created_by_id" UUID,
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "storage_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_storage_usage" (
    "project_id" UUID NOT NULL,
    "bytes_used" BIGINT NOT NULL DEFAULT 0,
    "object_count" INTEGER NOT NULL DEFAULT 0,
    "refreshed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_storage_usage_pkey" PRIMARY KEY ("project_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "buckets_backend_name_key" ON "buckets"("backend_name");

-- CreateIndex
CREATE INDEX "buckets_project_id_name_idx" ON "buckets"("project_id", "name");

-- CreateIndex
CREATE INDEX "buckets_project_id_status_idx" ON "buckets"("project_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "storage_keys_access_key_id_key" ON "storage_keys"("access_key_id");

-- CreateIndex
CREATE INDEX "storage_keys_project_id_revoked_at_idx" ON "storage_keys"("project_id", "revoked_at");

-- AddForeignKey
ALTER TABLE "buckets" ADD CONSTRAINT "buckets_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "buckets" ADD CONSTRAINT "buckets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storage_keys" ADD CONSTRAINT "storage_keys_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storage_keys" ADD CONSTRAINT "storage_keys_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_storage_usage" ADD CONSTRAINT "project_storage_usage_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A bucket name is unique within a project while the bucket exists; deleted names can be reused.
CREATE UNIQUE INDEX "buckets_project_id_name_active_key" ON "buckets" ("project_id", "name") WHERE "status" <> 'DELETED';
