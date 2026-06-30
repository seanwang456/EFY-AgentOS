import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CurrentUserGuard } from './current-user.guard';
import { MeController } from './me.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginRateLimitService } from './login-rate-limit.service';

@Module({
  controllers: [MeController, AuthController],
  providers: [
    CurrentUserGuard,
    AuthService,
    LoginRateLimitService,
    { provide: APP_GUARD, useExisting: CurrentUserGuard },
  ],
  exports: [AuthService, LoginRateLimitService],
})
export class AuthModule {}
