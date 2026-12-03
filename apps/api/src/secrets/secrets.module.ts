import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfigService } from '../config/app-config.service';
import { SecretBox } from './secret-box';

@Global()
@Module({
  providers: [
    {
      provide: SecretBox,
      inject: [ConfigService],
      useFactory: (config: AppConfigService) =>
        new SecretBox(config.get('SECRETS_ENCRYPTION_KEY', { infer: true })),
    },
  ],
  exports: [SecretBox],
})
export class SecretsModule {}
