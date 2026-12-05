import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { AppConfigService } from './config/app-config.service';
import { configureApp } from './configure-app';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  configureApp(app);

  const config = app.get<AppConfigService>(ConfigService);
  if (config.get('ALLOW_REAL_SMTP', { infer: true }) === '1') {
    app
      .get(Logger)
      .warn('ALLOW_REAL_SMTP=1: real email can be sent from this development environment');
  }
  await app.listen(config.get('PORT', { infer: true }));
}

void bootstrap();
