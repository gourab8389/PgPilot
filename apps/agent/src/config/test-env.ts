/** Storage settings for specs that build an AgentEnv by hand. Nothing here connects anywhere. */
export const STORAGE_TEST_ENV = {
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET_BACKUPS: 'spernix-test',
  S3_ACCESS_KEY: 'test-access',
  S3_SECRET_KEY: 'test-secret',
  STORAGE_ADMIN_TOKEN: 'test-storage-admin-token-0123456789abcdef',
  STORAGE_RPC_SECRET: '0'.repeat(64),
  BACKUP_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
} as const;
