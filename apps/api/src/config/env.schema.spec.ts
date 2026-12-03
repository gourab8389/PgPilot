import { validateEnv } from './env.schema';

const validEnv = {
  NODE_ENV: 'development',
  PORT: '4000',
  APP_URL: 'http://localhost:3000',
  API_URL: 'http://localhost:4000',
  CORS_ORIGINS: 'http://localhost:3000, https://pg-pilot.example.com',
  DATABASE_URL: 'postgresql://spernix:spernix@localhost:5434/spernix_meta',
  REDIS_URL: 'redis://localhost:6389',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  SMTP_USER: '',
  SMTP_PASSWORD: '',
  SMTP_FROM: 'PG Pilot <no-reply@pg-pilot.example.com>',
  AGENT_URL: 'http://127.0.0.1:4100',
  AGENT_SHARED_SECRET: 'b'.repeat(32),
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET_BACKUPS: 'spernix-test',
  S3_ACCESS_KEY: 'test-access',
  S3_SECRET_KEY: 'test-secret',
  BACKUP_MASTER_KEY: Buffer.alloc(32, 9).toString('base64'),
};

describe('validateEnv', () => {
  it('accepts a valid environment and coerces values', () => {
    const env = validateEnv(validEnv);

    expect(env.PORT).toBe(4000);
    expect(env.SMTP_PORT).toBe(1025);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:3000', 'https://pg-pilot.example.com']);
    expect(env.SMTP_USER).toBeUndefined();
  });

  it('applies defaults for NODE_ENV and PORT', () => {
    const { NODE_ENV: _nodeEnv, PORT: _port, ...rest } = validEnv;

    const env = validateEnv(rest);

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(4000);
  });

  it('fails when a required variable is missing, naming the variable', () => {
    const { DATABASE_URL: _databaseUrl, ...rest } = validEnv;

    expect(() => validateEnv(rest)).toThrow(/Invalid environment configuration[\s\S]*DATABASE_URL/);
  });

  it('lists every invalid variable in one error', () => {
    const invalid = { ...validEnv, JWT_ACCESS_SECRET: 'too-short', REDIS_URL: 'http://nope' };

    expect(() => validateEnv(invalid)).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => validateEnv(invalid)).toThrow(/REDIS_URL/);
  });

  it('rejects an encryption key that is not exactly 32 bytes of base64', () => {
    for (const key of [
      '',
      'not-base64',
      Buffer.alloc(16).toString('base64'),
      Buffer.alloc(33).toString('base64'),
    ]) {
      expect(() => validateEnv({ ...validEnv, SECRETS_ENCRYPTION_KEY: key })).toThrow(
        /SECRETS_ENCRYPTION_KEY/,
      );
    }
  });

  it('in development refuses a real SMTP host unless ALLOW_REAL_SMTP=1', () => {
    const gmail = { ...validEnv, SMTP_HOST: 'smtp.gmail.com' };
    expect(() => validateEnv(gmail)).toThrow(/SMTP_HOST: In development only localhost/);
    expect(validateEnv({ ...gmail, ALLOW_REAL_SMTP: '1' }).SMTP_HOST).toBe('smtp.gmail.com');
    expect(validateEnv({ ...gmail, NODE_ENV: 'production' }).SMTP_HOST).toBe('smtp.gmail.com');
    for (const nodeEnv of ['production', 'test'] as const) {
      expect(() => validateEnv({ ...gmail, NODE_ENV: nodeEnv, ALLOW_REAL_SMTP: '1' })).toThrow(
        /ALLOW_REAL_SMTP/,
      );
    }
    for (const host of ['localhost', '127.0.0.1', 'mailpit', 'MAILPIT']) {
      expect(validateEnv({ ...validEnv, SMTP_HOST: host }).SMTP_HOST).toBe(host);
    }
  });
});
