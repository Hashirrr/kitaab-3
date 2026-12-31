import * as Ably from 'ably';
import { createHash } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Logger } from '../logger/logger.service';
import { PostgresService } from '../database/postgres/postgres.service';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateSupportMessageDto, QuickReplyDto } from './support.dto';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { SupportConversationResult, SupportMessageResult, SupportMessageRowInterface, SupportTokenResult } from './support.interface';

const TOKEN_TTL_MS = 60 * 60 * 1000;
const THREAD_LIMIT = 200;
const INBOX_CHANNEL = 'support:inbox';

@Injectable()
export class SupportService {
  private ably: Ably.Rest | null = null;

  constructor(
    private readonly loggerService: Logger,
    private readonly configService: ConfigService,
    private readonly postgresService: PostgresService,
    private readonly notificationsService: NotificationsService
  ) {}

  // controller functions

  // Browsers only listen to Ably. Every message is written by this service (saved, then published),
  // so a user cannot publish as someone else or as support.
  async token(req: AuthenticatedRequest): Promise<SupportTokenResult> {
    try {
      this.loggerService.log('token {controller}');
      const { sub, email, type } = req.user;
      this.assertAccessToken(type);
      const is_support = this.isSupportAgent(email);
      const capability = is_support
        ? { 'support:*': ['subscribe'] }
        : { [`support:chat:${sub}`]: ['subscribe'] };
      const token_request = await this.getAbly().auth.createTokenRequest({
        clientId: is_support ? 'support' : `user:${sub}`,
        ttl: TOKEN_TTL_MS,
        capability: JSON.stringify(capability)
      });
      return { role: is_support ? 'support' : 'user', token_request: { ...token_request } };
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async sendUserMessage(body: CreateSupportMessageDto, req: AuthenticatedRequest): Promise<SupportMessageResult> {
    try {
      this.loggerService.log('sendUserMessage {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      const rows = await this.postgresService.query<SupportMessageRowInterface>(`
        INSERT INTO support_messages (user_id, sender_type, message)
        VALUES ($1, FALSE, $2)
        RETURNING support_message_id, sender_type, message, created_at
      `, [user_id, body.message]);
      return this.publishMessage(user_id, rows[0]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async getMyMessages(req: AuthenticatedRequest): Promise<SupportMessageResult[]> {
    try {
      this.loggerService.log('getMyMessages {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      return this.getThread(user_id);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async getConversations(req: AuthenticatedRequest): Promise<SupportConversationResult[]> {
    try {
      this.loggerService.log('getConversations {controller}');
      this.assertSupportAgent(req);
      const rows = await this.postgresService.query<SupportMessageRowInterface>(`
        SELECT user_id, sender_type, message, created_at
        FROM (
          SELECT DISTINCT ON (user_id) user_id, sender_type, message, created_at
          FROM support_messages
          ORDER BY user_id, created_at DESC, support_message_id DESC
        ) latest
        ORDER BY created_at DESC
        LIMIT $1
      `, [THREAD_LIMIT]);
      return rows.map((row) => ({
        user_id: Number(row.user_id),
        last_text: row.message,
        last_ts: new Date(row.created_at).getTime(),
        last_from_support: row.sender_type
      }));
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async getUserMessages(user_id: number, req: AuthenticatedRequest): Promise<SupportMessageResult[]> {
    try {
      this.loggerService.log('getUserMessages {controller}');
      this.assertSupportAgent(req);
      return this.getThread(user_id);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async replyToUser(user_id: number, body: CreateSupportMessageDto, req: AuthenticatedRequest): Promise<SupportMessageResult> {
    try {
      this.loggerService.log('replyToUser {controller}');
      this.assertSupportAgent(req);
      const rows = await this.postgresService.query<SupportMessageRowInterface>(`
        INSERT INTO support_messages (user_id, sender_type, message)
        SELECT id, TRUE, $2 FROM users WHERE id = $1
        RETURNING support_message_id, sender_type, message, created_at
      `, [user_id, body.message]);
      if (!rows?.length) {
        this.loggerService.error('User not found', HttpStatus.NOT_FOUND);
        throw new HttpException('User not found', HttpStatus.NOT_FOUND);
      }
      await this.notificationsService.notifySupportReply(user_id, String(rows[0].support_message_id), body.message, req);
      return this.publishMessage(user_id, rows[0]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Public: the token from the support push is the only proof. Each device has its own, and each works once, within 24 hours;
  // the claim and the saved message happen together so a failed save does not use it up. Answering also clears the user's other support notifications.
  async quickReply({ token, message }: QuickReplyDto): Promise<SupportMessageResult> {
    try {
      this.loggerService.log('quickReply {controller}');
      const { user_id, row } = await this.postgresService.transaction(async (client) => {
        const claimed = await client.query<{ user_id: string }>(`
          UPDATE user_notifications un
          SET action_token_hashes = array_remove(un.action_token_hashes, $1::text),
              is_dismissed = TRUE,
              read_at = COALESCE(un.read_at, NOW())
          FROM notifications m
          WHERE m.id = un.notification_id
            AND m.type = 'unread_support_message'
            AND un.action_token_hashes @> ARRAY[$1::text]
            AND un.created_at > NOW() - INTERVAL '24 hours'
          RETURNING un.user_id
        `, [createHash('sha256').update(token).digest('hex')]);
        if (!claimed.length) {
          this.loggerService.error('This reply link has expired or was already used', HttpStatus.GONE);
          throw new HttpException('This reply link has expired or was already used', HttpStatus.GONE);
        }
        const inserted = await client.query<SupportMessageRowInterface>(`
          INSERT INTO support_messages (user_id, sender_type, message)
          VALUES ($1, FALSE, $2)
          RETURNING support_message_id, sender_type, message, created_at
        `, [claimed[0].user_id, message]);
        return { user_id: Number(claimed[0].user_id), row: inserted[0] };
      });
      await this.notificationsService.clearSupportMessages(user_id);
      return this.publishMessage(user_id, row);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // The user has seen the chat, so its notification is cleared.
  async markMyMessagesRead(req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('markMyMessagesRead {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      await this.notificationsService.clearSupportMessages(user_id);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // helper functions

  private async getThread(user_id: number): Promise<SupportMessageResult[]> {
    this.loggerService.log('getThread {helper}');
    const rows = await this.postgresService.query<SupportMessageRowInterface>(`
      SELECT support_message_id, sender_type, message, created_at
      FROM (
        SELECT support_message_id, sender_type, message, created_at
        FROM support_messages
        WHERE user_id = $1
        ORDER BY created_at DESC, support_message_id DESC
        LIMIT $2
      ) latest
      ORDER BY created_at, support_message_id
    `, [user_id, THREAD_LIMIT]);
    return rows.map((row) => this.toMessage(row));
  }

  private toMessage(row: SupportMessageRowInterface): SupportMessageResult {
    this.loggerService.log('toMessage {helper}');
    return {
      id: String(row.support_message_id),
      text: row.message,
      ts: new Date(row.created_at).getTime(),
      from_support: row.sender_type
    };
  }

  // Live delivery only: the message is already saved, so a failed publish is logged and not raised.
  private async publishMessage(user_id: number, row: SupportMessageRowInterface): Promise<SupportMessageResult> {
    this.loggerService.log('publishMessage {helper}');
    const message = this.toMessage(row);
    const name = message.from_support ? 'reply' : 'message';
    try {
      const ably = this.getAbly();
      await Promise.all([
        ably.channels.get(`support:chat:${user_id}`).publish(name, { id: message.id, text: message.text, ts: message.ts }),
        ably.channels.get(INBOX_CHANNEL).publish(name, { id: message.id, text: message.text, ts: message.ts, userId: user_id, fromSupport: message.from_support })
      ]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
    return message;
  }

  private getAbly(): Ably.Rest {
    this.loggerService.log('getAbly {helper}');
    if (!this.ably) {
      const key = this.configService.get<string>('ABLY_API_KEY');
      if (!key) {
        this.loggerService.error('Support chat is not configured', HttpStatus.SERVICE_UNAVAILABLE);
        throw new HttpException('Support chat is not configured', HttpStatus.SERVICE_UNAVAILABLE);
      }
      this.ably = new Ably.Rest({ key });
    }
    return this.ably;
  }

  private assertAccessToken(type: string): void {
    this.loggerService.log('assertAccessToken {helper}');
    if (type !== 'access') {
      this.loggerService.error('Invalid token type', HttpStatus.UNAUTHORIZED);
      throw new HttpException('Invalid token type', HttpStatus.UNAUTHORIZED);
    }
  }

  private assertSupportAgent(req: AuthenticatedRequest): void {
    this.loggerService.log('assertSupportAgent {helper}');
    this.assertAccessToken(req.user.type);
    if (!this.isSupportAgent(req.user.email)) {
      this.loggerService.error('Forbidden', HttpStatus.FORBIDDEN);
      throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
    }
  }

  private isSupportAgent(email: string | undefined): boolean {
    this.loggerService.log('isSupportAgent {helper}');
    const support_email = this.configService.get<string>('SUPPORT_AGENT_EMAIL')?.trim().toLowerCase();
    return Boolean(support_email && email && email.trim().toLowerCase() === support_email);
  }
}
