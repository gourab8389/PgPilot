CREATE TABLE "schema_changes" (
  "id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "summary" TEXT NOT NULL,
  "sql_text" TEXT NOT NULL,
  "success" BOOLEAN NOT NULL,
  "error_code" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "schema_changes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "schema_changes_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "schema_changes_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "schema_changes_project_id_created_at_idx" ON "schema_changes"("project_id","created_at");
CREATE TABLE "table_views" (
  "id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "schema_name" TEXT NOT NULL,
  "table_name" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "settings" JSONB NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "table_views_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "table_views_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "table_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "table_views_project_id_user_id_idx" ON "table_views"("project_id","user_id");
CREATE UNIQUE INDEX "table_views_project_id_user_id_schema_name_table_name_name_key" ON "table_views"("project_id","user_id","schema_name","table_name","name");
