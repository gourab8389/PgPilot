import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { validateEnv } from './config/env';

async function bootstrap() {
  if (existsSync('.env')) process.loadEnvFile('.env');

  let env;
  try {
    env = validateEnv(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }

  // rawBody: the HMAC guard signs over the exact bytes received.
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(env), {
    bufferLogs: true,
    rawBody: true,
  });
  // SQL text can be long; the HMAC guard still signs the exact bytes.
  app.useBodyParser('json', {
    limit: '8mb',
    type: (req) =>
      /\/tables\/(?:rows\/)?apply(?:\?|$)/.test(req.url ?? '') &&
      req.headers['content-type']?.startsWith('application/json') === true,
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  await app.listen(env.PORT, env.BIND_HOST);
}

void bootstrap();
