import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthService } from './auth.service';
import { env } from '../../config/env';
import { Public } from './public.decorator';

// 邮箱用简化校验(允许本地 dev 邮箱;真实 email 检查交给前端 / 邀请流)
const EmailString = z.string().min(3).max(254).regex(/^[^\s@]+@[^\s@]+$/, 'invalid email format');

const LoginSchema = z
  .object({
    email: EmailString,
    password: z.string().min(1).max(128),
  })
  .strict();

const RegisterSchema = z
  .object({
    invitationToken: z.string().min(1),
    email: EmailString,
    password: z.string().min(8).max(128),
    name: z.string().min(1).max(120),
  })
  .strict();

function getCtx(req: FastifyRequest) {
  const xff = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim();
  return {
    ip: xff || req.ip || null,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
  };
}

function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date) {
  reply.setCookie(env.sessionCookieName, token, {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

/**
 * Public auth 端点(white-list,middleware 跳过)。
 * - POST /api/auth/login
 * - POST /api/auth/register
 * - POST /api/auth/logout
 * - GET  /api/auth/invitations/:token/preview
 */
@Controller('api/auth')
export class AuthController {
  constructor(private readonly svc: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Req() req: FastifyRequest, @Res() reply: FastifyReply, @Body() body: unknown) {
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const result = await this.svc.login(parsed.data, getCtx(req));
    setSessionCookie(reply, result.sessionToken, result.expiresAt);
    return reply.status(200).send({
      userId: result.userId,
      sessionId: result.sessionId,
      expiresAt: result.expiresAt.toISOString(),
    });
  }

  @Public()
  @Post('register')
  async register(@Req() req: FastifyRequest, @Res() reply: FastifyReply, @Body() body: unknown) {
    const parsed = RegisterSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const result = await this.svc.register(parsed.data, getCtx(req));
    setSessionCookie(reply, result.sessionToken, result.expiresAt);
    return reply.status(201).send({
      userId: result.userId,
      sessionId: result.sessionId,
      expiresAt: result.expiresAt.toISOString(),
    });
  }

  /** 登出 · 已登录或未登录都返 204(简化客户端逻辑) */
  @Public()
  @Post('logout')
  async logout(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const token = req.cookies?.[env.sessionCookieName];
    await this.svc.logout(token);
    reply.clearCookie(env.sessionCookieName, { path: '/' });
    return reply.status(204).send();
  }

  @Public()
  @Get('invitations/:token/preview')
  async preview(@Param('token') token: string) {
    if (!token) throw new BadRequestException('token is required');
    return this.svc.getInvitationPreview(token);
  }
}
