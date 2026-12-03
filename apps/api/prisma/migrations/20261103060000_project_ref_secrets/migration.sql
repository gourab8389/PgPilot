-- Project.ref: public identifier (20 lowercase alphanumerics), backfilled for existing rows.
ALTER TABLE "projects" ADD COLUMN "ref" VARCHAR(20);

UPDATE "projects"
SET "ref" = substr(md5(random()::text || "id"::text) || md5(random()::text), 1, 20)
WHERE "ref" IS NULL;

ALTER TABLE "projects" ALTER COLUMN "ref" SET NOT NULL;
ALTER TABLE "projects" ADD CONSTRAINT "projects_ref_format" CHECK ("ref" ~ '^[a-z0-9]{20}$');
CREATE UNIQUE INDEX "projects_ref_key" ON "projects"("ref");

-- Per-project JWT secret for API keys (ciphertext only).
CREATE TABLE "project_secrets" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "jwt_secret_ciphertext" TEXT NOT NULL,
    "jwt_secret_key_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotated_at" TIMESTAMPTZ(3),

    CONSTRAINT "project_secrets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "project_secrets_project_id_key" ON "project_secrets"("project_id");

ALTER TABLE "project_secrets" ADD CONSTRAINT "project_secrets_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
