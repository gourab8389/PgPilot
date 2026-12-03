-- CreateEnum
CREATE TYPE "query_history_status" AS ENUM ('SUCCESS', 'ERROR', 'CANCELLED', 'TIMEOUT');

-- CreateEnum
CREATE TYPE "query_mode" AS ENUM ('READ', 'WRITE');

-- CreateTable
CREATE TABLE "query_history" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "sql_text" TEXT NOT NULL,
    "sql_hash" VARCHAR(64) NOT NULL,
    "mode" "query_mode" NOT NULL,
    "status" "query_history_status" NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "row_count" INTEGER,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "query_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_queries" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sql_text" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "saved_queries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "query_history_project_id_user_id_created_at_idx" ON "query_history"("project_id", "user_id", "created_at");

-- CreateIndex
CREATE INDEX "saved_queries_project_id_created_by_id_idx" ON "saved_queries"("project_id", "created_by_id");

-- AddForeignKey
ALTER TABLE "query_history" ADD CONSTRAINT "query_history_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "query_history" ADD CONSTRAINT "query_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_queries" ADD CONSTRAINT "saved_queries_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_queries" ADD CONSTRAINT "saved_queries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
