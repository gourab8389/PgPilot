import { DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AgentEnv } from '../config/env';

/** Paths that may carry credentials; they never reach the logs. */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers["x-spx-signature"]',
  'req.headers["x-spernix-table-metadata"]',
  'req.body',
  ...[
    'password',
    'sql',
    'params',
    'AGENT_SHARED_SECRET',
    'SHARED_PG_SUPERUSER_PASSWORD',
    'S3_SECRET_KEY',
    'S3_ACCESS_KEY',
    'BACKUP_MASTER_KEY',
  ].flatMap((field) => [field, `*.${field}`, `*.*.${field}`]),
];

@Module({})
export class LoggingModule {
  static forRoot(env: AgentEnv): DynamicModule {
    return {
      module: LoggingModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level:
              env.NODE_ENV === 'test'
                ? 'silent'
                : env.NODE_ENV === 'development'
                  ? 'debug'
                  : 'info',
            redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
            serializers: {
              req: (req: { method?: string; url?: string }) => ({ method: req.method, path: req.url?.startsWith('/v1/storage') ? '/v1/storage/[redacted]' : req.url?.split('?')[0] }),
              res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
            },
            autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
            transport:
              env.NODE_ENV === 'development'
                ? { target: 'pino-pretty', options: { singleLine: true } }
                : undefined,
          },
        }),
      ],
    };
  }
}
