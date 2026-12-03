CREATE TYPE "data_transfer_trigger" AS ENUM ('MANUAL','SCHEDULED');
CREATE TYPE "archive_schedule_preset" AS ENUM ('DAILY','WEEKLY','MONTHLY');
CREATE TABLE "archive_rules" (
 "id" uuid PRIMARY KEY,"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
 "name" text NOT NULL,"selections" jsonb NOT NULL,"older_than_days" integer NOT NULL CHECK("older_than_days">=0),"newer_than_days" integer,
 "schedule_preset" "archive_schedule_preset" NOT NULL,"hour_utc" integer NOT NULL CHECK("hour_utc" BETWEEN 0 AND 23),"day_of_week" integer CHECK("day_of_week" BETWEEN 0 AND 6),"day_of_month" integer CHECK("day_of_month" BETWEEN 1 AND 28),
 "mode" "data_transfer_mode" NOT NULL,"target_project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE RESTRICT,
 "options" jsonb NOT NULL DEFAULT '{}',"max_rows_per_run" integer NOT NULL CHECK("max_rows_per_run" BETWEEN 1 AND 1000000),
 "enabled" boolean NOT NULL DEFAULT true,"consecutive_failures" integer NOT NULL DEFAULT 0,"move_authorized_at" timestamptz(3),
 "last_run_at" timestamptz(3),"next_run_at" timestamptz(3) NOT NULL,"created_by_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
 "created_at" timestamptz(3) NOT NULL DEFAULT now(),"updated_at" timestamptz(3) NOT NULL,
 CHECK("project_id"<>"target_project_id"),CHECK("newer_than_days" IS NULL OR "newer_than_days">"older_than_days"),
 CHECK(("schedule_preset"<>'WEEKLY' OR "day_of_week" IS NOT NULL) AND ("schedule_preset"<>'MONTHLY' OR "day_of_month" IS NOT NULL)),
 CHECK("mode"<>'MOVE' OR "move_authorized_at" IS NOT NULL)
);
CREATE INDEX "archive_rules_enabled_next_run_at_idx" ON "archive_rules"("enabled","next_run_at");
CREATE INDEX "archive_rules_project_id_created_at_idx" ON "archive_rules"("project_id","created_at");
ALTER TABLE "data_transfers" ADD COLUMN "trigger" "data_transfer_trigger" NOT NULL DEFAULT 'MANUAL',ADD COLUMN "rule_id" uuid REFERENCES "archive_rules"("id") ON DELETE SET NULL,ADD COLUMN "slot_at" timestamptz(3),ADD COLUMN "archive_handled_at" timestamptz(3),ADD COLUMN "archive_notified_at" timestamptz(3),ADD COLUMN "archive_notification_lease_until" timestamptz(3);
CREATE UNIQUE INDEX "data_transfers_rule_id_slot_at_key" ON "data_transfers"("rule_id","slot_at");
CREATE INDEX "data_transfers_trigger_status_idx" ON "data_transfers"("trigger","status");
CREATE UNIQUE INDEX "data_transfers_one_active_rule" ON "data_transfers"("rule_id") WHERE "rule_id" IS NOT NULL AND "status" IN ('PENDING','PREPARING','COPYING','VERIFYING','DELETING_SOURCE');
