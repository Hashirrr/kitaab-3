import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from '../logger/logger.service';
import { SUPPORT_ONLY } from './support-only.decorator';
import { AuthenticatedRequest, JwtAuthUser } from './auth.interface';
import { Injectable, CanActivate, ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';

@Injectable()
export class JwtAuthGuard implements CanActivate {

  private readonly excludedUrls: string[] = [
    '/auth/login',
    '/auth/signup',
    '/health-check',
    '/daily-report',
    '/visitors/track',
    '/visitors/email',
    '/auth/otp-verify',
    '/visitors/message',
    '/auth/resend-link',
    '/auth/email-verify',
    '/auth/reset-password',
    '/notifications/daily-reminder',
    '/notifications/actions/same-as-yesterday',
    '/support/actions/quick-reply',
    '/auth/forgot-password',
    '/database/connection-check'
  ];

  private readonly reflector = new Reflector();

  constructor(
    private readonly loggerService: Logger,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    this.loggerService.log('canActivate {guard}');
    const request: AuthenticatedRequest = context.switchToHttp().getRequest();
    const baseUrl =
      typeof request.path === 'string' && request.path.length > 0
        ? request.path
        : String(request.url ?? '').split('?')[0];
    if (this.excludedUrls.includes(baseUrl)) {
      return true;
    }
    const authHeader: string | undefined = request.headers['authorization'];
    if (!authHeader?.startsWith('Bearer ')) {
      this.loggerService.error('Authorization header not found or malformed', HttpStatus.UNAUTHORIZED);
      throw new HttpException('Authorization header not found or malformed', HttpStatus.UNAUTHORIZED);
    }
    const token: string = authHeader.split(' ')[1];
    const publicKey: string = this.configService.get<string>('JWT_PUBLIC_KEY') ?? '';
    let payload: JwtAuthUser;
    try {
      payload = (await this.jwtService.verifyAsync(token, {
        publicKey,
        algorithms: ['RS256'],
      })) as JwtAuthUser;
    } catch {
      this.loggerService.error('Invalid or expired token', HttpStatus.UNAUTHORIZED);
      throw new HttpException('Invalid or expired token', HttpStatus.UNAUTHORIZED);
    }

    if (payload?.type !== 'access') {
      this.loggerService.error('Invalid token type', HttpStatus.UNAUTHORIZED);
      throw new HttpException('Invalid token type', HttpStatus.UNAUTHORIZED);
    }
    if (!payload.email_verified) {
      this.loggerService.error('Email not verified', HttpStatus.FORBIDDEN);
      throw new HttpException('Email not verified', HttpStatus.FORBIDDEN);
    }
    if (this.reflector.get<boolean>(SUPPORT_ONLY, context.getHandler()) && !this.isSupportAccount(payload.email)) {
      this.loggerService.error('Forbidden', HttpStatus.FORBIDDEN);
      throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
    }

    request.user = payload;
    return true;
  }

  // helper functions

  private isSupportAccount(email?: string): boolean {
    this.loggerService.log('isSupportAccount {helper}');
    const support_email = this.configService.get<string>('SUPPORT_AGENT_EMAIL')?.trim().toLowerCase();
    return !!support_email && email?.trim().toLowerCase() === support_email;
  }
}