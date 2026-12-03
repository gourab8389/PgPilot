-- CreateEnum
CREATE TYPE "node_status" AS ENUM ('ONLINE', 'OFFLINE', 'DRAINING');

-- CreateEnum
CREATE TYPE "instance_kind" AS ENUM ('SHARED_DATABASE', 'DEDICATED_CONTAINER');

-- CreateTable
CREATE TABLE "nodes" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "agent_url" TEXT NOT NULL,
    "status" "node_status" NOT NULL DEFAULT 'ONLINE',
    "max_projects" INTEGER NOT NULL,
    "last_heartbeat_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_instances" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "node_id" UUID NOT NULL,
    "kind" "instance_kind" NOT NULL,
    "container_name" TEXT,
    "volume_name" TEXT,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "database_name" TEXT NOT NULL,
    "role_name" TEXT NOT NULL,
    "password_ciphertext" TEXT NOT NULL,
    "password_key_id" TEXT NOT NULL,
    "postgres_version" TEXT NOT NULL,
    "cpu_limit" DECIMAL(6,2) NOT NULL,
    "memory_limit_mb" INTEGER NOT NULL,
    "max_connections" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_instances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "nodes_name_key" ON "nodes"("name");

-- CreateIndex
CREATE UNIQUE INDEX "project_instances_project_id_key" ON "project_instances"("project_id");

-- CreateIndex
CREATE INDEX "project_instances_node_id_idx" ON "project_instances"("node_id");

-- AddForeignKey
ALTER TABLE "project_instances" ADD CONSTRAINT "project_instances_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_instances" ADD CONSTRAINT "project_instances_node_id_fkey" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
