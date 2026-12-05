import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { addAuthSchemes } from './auth/swagger-auth';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AppConfigService } from './config/app-config.service';

export const API_PREFIX = 'v1';

/** Applies middleware, global pipes/filters and API docs. Shared by main.ts and e2e tests. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<AppConfigService>(ConfigService);

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  app.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));

  // SQL from the query editor can be a few hundred KB; the DTO caps it at 200,000 characters.
  app.useBodyParser('json', {
    limit: '8mb',
    type: (req) =>
      /\/tables\/rows\/apply(?:\?|$)/.test(req.url ?? '') &&
      req.headers['content-type']?.startsWith('application/json') === true,
  });
  app.useBodyParser('json', { limit: '512kb' });
  app.use(helmet());
  app.enableCors({ origin: config.get('CORS_ORIGINS', { infer: true }), credentials: true });
  app.use(compression());
  app.use(cookieParser());

  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());

  if (config.get('NODE_ENV', { infer: true }) !== 'production') {
    const document = SwaggerModule.createDocument(
      app,
      addAuthSchemes(
        new DocumentBuilder()
          .setTitle('PG Pilot API')
          .setDescription('PG Pilot platform API')
          .setVersion('1'),
      ).build(),
    );
    // /docs is reserved for the public documentation site in apps/web.
    SwaggerModule.setup(`${API_PREFIX}/api-docs`, app, document);
  }
}
