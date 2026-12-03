-- Retain reports through soft deletion, then allow normal metadata retention to remove projects.
ALTER TABLE data_transfers DROP CONSTRAINT data_transfers_source_project_id_fkey,
 ADD CONSTRAINT data_transfers_source_project_id_fkey FOREIGN KEY(source_project_id) REFERENCES projects(id) ON DELETE CASCADE,
 DROP CONSTRAINT data_transfers_target_project_id_fkey,
 ADD CONSTRAINT data_transfers_target_project_id_fkey FOREIGN KEY(target_project_id) REFERENCES projects(id) ON DELETE CASCADE,
 DROP CONSTRAINT data_transfers_source_backup_id_fkey,
 ADD CONSTRAINT data_transfers_source_backup_id_fkey FOREIGN KEY(source_backup_id) REFERENCES backups(id) ON DELETE SET NULL;
