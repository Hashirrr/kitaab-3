import * as Ably from 'ably';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from '../logger/logger.service';
import { SupportTokenResult } from './support.interface';
import type { AuthenticatedRequest } from '../auth/auth.interface';

const TOKEN_TTL_MS = 60 * 60 * 1000;
const CHANNEL_ACCESS = ['subscribe', 'publish', 'history'];

@Injectable()
export class SupportService {

  constructor(
    private readonly loggerService: Logger,
    private readonly configService: ConfigService
  ) {}

  // controller functions

  async token(req: AuthenticatedRequest): Promise<SupportTokenResult> {
    try {
      this.loggerService.log('token {controller}');
      const { sub, email, type } = req.user;
      if (type !== 'access') {
        this.loggerService.error('Invalid token type', HttpStatus.UNAUTHORIZED);
        throw new HttpException('Invalid token type', HttpStatus.UNAUTHORIZED);
      }
      const key = this.configService.get<string>('ABLY_API_KEY');
      if (!key) {
        this.loggerService.error('Support chat is not configured', HttpStatus.SERVICE_UNAVAILABLE);
        throw new HttpException('Support chat is not configured', HttpStatus.SERVICE_UNAVAILABLE);
      }
      const is_support = this.isSupportAgent(email);
      const client_id = is_support ? 'support' : `user:${sub}`;
      // Users can only read and write their own channel, and can only publish to the inbox.
      // The support account is the only one that can read the inbox and publish replies everywhere.
      const capability = is_support
        ? { 'support:*': CHANNEL_ACCESS }
        : { [`support:chat:${sub}`]: CHANNEL_ACCESS, 'support:inbox': ['publish'] };
      const token_request = await new Ably.Rest({ key }).auth.createTokenRequest({
        clientId: client_id,
        ttl: TOKEN_TTL_MS,
        capability: JSON.stringify(capability)
      });
      return { role: is_support ? 'support' : 'user', token_request: { ...token_request } };
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // helper functions

  private isSupportAgent(email: string | undefined): boolean {
    this.loggerService.log('isSupportAgent {helper}');
    const support_email = this.configService.get<string>('SUPPORT_AGENT_EMAIL')?.trim().toLowerCase();
    return Boolean(support_email && email && email.trim().toLowerCase() === support_email);
  }
}
