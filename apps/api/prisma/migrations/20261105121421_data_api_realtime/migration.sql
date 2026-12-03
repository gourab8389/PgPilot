-- CreateEnum
CREATE TYPE "data_api_status" AS ENUM ('DISABLED', 'STARTING', 'RUNNING', 'IDLE_STOPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "realtime_status" AS ENUM ('DISABLED', 'RUNNING', 'FAILED');

-- CreateTable
CREATE TABLE "project_data_apis" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "exposed_schemas" TEXT[] DEFAULT ARRAY['public']::TEXT[],
    "max_rows" INTEGER NOT NULL DEFAULT 1000,
    "cors_origins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "internal_secret_ciphertext" TEXT,
    "internal_secret_key_id" TEXT,
    "status" "data_api_status" NOT NULL DEFAULT 'DISABLED',
    "status_message" TEXT,
    "last_request_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_data_apis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_realtime" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "published_tables" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "realtime_status" NOT NULL DEFAULT 'DISABLED',
    "status_message" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_realtime_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "project_data_apis_project_id_key" ON "project_data_apis"("project_id");

-- CreateIndex
CREATE INDEX "project_data_apis_status_idx" ON "project_data_apis"("status");

-- CreateIndex
CREATE UNIQUE INDEX "project_realtime_project_id_key" ON "project_realtime"("project_id");

-- AddForeignKey
ALTER TABLE "project_data_apis" ADD CONSTRAINT "project_data_apis_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_realtime" ADD CONSTRAINT "project_realtime_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
