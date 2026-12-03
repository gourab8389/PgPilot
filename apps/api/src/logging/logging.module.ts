import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { AppConfigService } from '../config/app-config.service';

export const REQUEST_ID_HEADER = 'x-request-id';
const VALID_REQUEST_ID = /^[\w.-]{1,128}$/;

/** Query strings can contain signed download/reset tokens. Log only structural request data. */
export const logRequest = (req: { id?: unknown; method?: string; url?: string }) => ({
  id: req.id,
  method: req.method,
  path: req.url?.split('?')[0]?.replace(/^(\/v1\/downloads)\/[^/]+/, '$1/[redacted]'),
});

/** Response Location and other headers may also contain signed URLs. */
export const logResponse = (res: { statusCode?: number }) => ({ statusCode: res.statusCode });
const SENSITIVE_FIELDS = [
  'authorization',
  'cookie',
  'password',
  'newPassword',
  'passwordHash',
  'token',
  'tokenHash',
  'accessToken',
  'refreshToken',
];

@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: AppConfigService) => {
        const nodeEnv = config.get('NODE_ENV', { infer: true });
        return {
          pinoHttp: {
            level: nodeEnv === 'test' ? 'silent' : nodeEnv === 'development' ? 'debug' : 'info',
            serializers: { req: logRequest, res: logResponse },
            // Reuse a well-formed incoming x-request-id, otherwise generate one; echo it back.
            genReqId: (req, res) => {
              const incoming = req.headers[REQUEST_ID_HEADER];
              const id =
                typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming)
                  ? incoming
                  : randomUUID();
              res.setHeader(REQUEST_ID_HEADER, id);
              return id;
            },
            // Credentials and tokens must never reach the logs, wherever they appear.
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'res.headers["set-cookie"]',
                ...SENSITIVE_FIELDS.flatMap((field) => [field, `*.${field}`, `*.*.${field}`]),
              ],
              censor: '[REDACTED]',
            },
            autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
            transport:
              nodeEnv === 'development'
                ? { target: 'pino-pretty', options: { singleLine: true } }
                : undefined,
          },
        };
      },
    }),
  ],
})
export class LoggingModule {}
