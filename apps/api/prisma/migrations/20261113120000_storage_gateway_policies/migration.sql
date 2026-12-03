CREATE TYPE "bucket_policy_operation" AS ENUM ('READ','WRITE','DELETE','LIST');
CREATE TYPE "bucket_policy_rule" AS ENUM ('NONE','OWNER_ONLY','AUTHENTICATED','ANON');
CREATE TABLE "bucket_policies" (
 "bucket_id" UUID NOT NULL REFERENCES "buckets"("id") ON DELETE CASCADE,
 "operation" "bucket_policy_operation" NOT NULL,
 "rule" "bucket_policy_rule" NOT NULL DEFAULT 'NONE',
 "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("bucket_id", "operation")
);
INSERT INTO bucket_policies (bucket_id, operation)
 SELECT b.id, op FROM buckets b CROSS JOIN unnest(enum_range(NULL::bucket_policy_operation)) op;
