CREATE TABLE project_usage_samples (
 project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 hour_at timestamptz(3) NOT NULL,
 sampled_at timestamptz(3) NOT NULL,
 bytes bigint NOT NULL CHECK (bytes >= 0),
 PRIMARY KEY (project_id,hour_at)
);
CREATE INDEX project_usage_samples_hour_at_idx ON project_usage_samples(hour_at);
