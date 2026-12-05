import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { Env } from '../config/env.schema';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginAttemptsService } from './login-attempts.service';
import { PasswordService } from './password/password.service';
import { AccessTokenRevocationService } from './session/access-token-revocation.service';
import { SessionCookiesService } from './session/session-cookies.service';
import { RefreshTokenService } from './tokens/refresh-token.service';
import { UserTokenService } from './tokens/user-token.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: {
          algorithm: 'HS256',
          expiresIn: config.get('JWT_ACCESS_TTL', { infer: true }),
        },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LoginAttemptsService,
    PasswordService,
    RefreshTokenService,
    UserTokenService,
    SessionCookiesService,
    AccessTokenRevocationService,
  ],
  // Exported for the global JwtAuthGuard (registered in AppModule): token verification and revocation.
  exports: [JwtModule, AccessTokenRevocationService],
})
export class AuthModule {}
