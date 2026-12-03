import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

/** ConfigService typed against the validated env schema; read values with `get(key, { infer: true })`. */
export type AppConfigService = ConfigService<Env, true>;
