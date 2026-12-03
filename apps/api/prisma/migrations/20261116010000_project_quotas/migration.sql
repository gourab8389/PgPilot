CREATE TABLE quota_configuration (id integer PRIMARY KEY CHECK(id=1), max_extra_quota_gb integer NOT NULL DEFAULT 10 CHECK(max_extra_quota_gb BETWEEN 0 AND 1000));
INSERT INTO quota_configuration(id) VALUES(1);
CREATE FUNCTION spernix_extra_quota_valid(value integer) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT value >= 0 AND value <= max_extra_quota_gb FROM quota_configuration WHERE id=1 $$;
ALTER TABLE projects ADD COLUMN extra_quota_gb integer NOT NULL DEFAULT 0 CHECK(spernix_extra_quota_valid(extra_quota_gb)), ADD COLUMN database_bytes bigint NOT NULL DEFAULT 0, ADD COLUMN quota_warning integer NOT NULL DEFAULT 0, ADD COLUMN quota_read_only boolean NOT NULL DEFAULT false, ADD COLUMN quota_measured_at timestamptz(3);
