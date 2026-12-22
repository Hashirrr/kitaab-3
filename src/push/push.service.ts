import * as webpush from 'web-push';
import { ConfigService } from '@nestjs/config';
import { Logger } from '../logger/logger.service';
import { SubscribePushDto, UnsubscribePushDto } from './push.dto';
import { PostgresService } from '../database/postgres/postgres.service';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { PushPayload, PushSubscriptionRowInterface, PushToUser } from './push.interface';

const TTL_SECONDS = 24 * 60 * 60;
const SEND_BATCH_SIZE = 25;
// The request that creates a notification waits for its pushes, so a push service that does not answer must not hold it up.
const SEND_TIMEOUT_MS = 5000;
const GONE_STATUS_CODES = [404, 410];

@Injectable()
export class PushService {
  private configured: boolean | null = null;

  constructor(
    private readonly loggerService: Logger,
    private readonly configService: ConfigService,
    private readonly postgresService: PostgresService
  ) {}

  // controller functions

  // A device that signs in as someone else takes over its row, so it never receives the old user's pushes.
  async subscribe(body: SubscribePushDto, req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('subscribe {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      await this.postgresService.query(`
        INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (endpoint) DO UPDATE
        SET user_id = EXCLUDED.user_id,
            p256dh = EXCLUDED.p256dh,
            auth = EXCLUDED.auth
      `, [user_id, body.endpoint, body.keys.p256dh, body.keys.auth]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async unsubscribe(body: UnsubscribePushDto, req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('unsubscribe {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      await this.postgresService.query(`
        DELETE FROM push_subscriptions
        WHERE user_id = $1
          AND endpoint = $2
      `, [user_id, body.endpoint]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // service functions

  // Push is a bonus on top of the saved notification, so this never throws: a failed push must not fail the request.
  async sendToUsers(user_ids: number[], payload: PushPayload, ttl: number = TTL_SECONDS): Promise<void> {
    this.loggerService.log('sendToUsers {service}');
    await this.sendToEachUser(user_ids.map((user_id) => ({ user_id, payload })), ttl);
  }

  // Same, when each user gets their own payload.
  async sendToEachUser(items: PushToUser[], ttl: number = TTL_SECONDS): Promise<void> {
    try {
      this.loggerService.log('sendToEachUser {service}');
      if (!items.length || !this.isConfigured()) return;
      const messages = new Map(items.map(({ user_id, payload }) => [String(user_id), JSON.stringify(payload)]));
      const rows = await this.postgresService.query<PushSubscriptionRowInterface>(`
        SELECT id, user_id, endpoint, p256dh, auth
        FROM push_subscriptions
        WHERE user_id = ANY($1::bigint[])
      `, [items.map((item) => item.user_id)]);
      await this.deliver(rows, (row) => messages.get(String(row.user_id)) as string, ttl);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // The ids of one user's subscribed devices, so a caller can prepare something for each of them.
  async getDeviceIds(user_id: number): Promise<string[]> {
    try {
      this.loggerService.log('getDeviceIds {service}');
      const rows = await this.postgresService.query<{ id: string }>('SELECT id FROM push_subscriptions WHERE user_id = $1', [user_id]);
      return rows.map((row) => String(row.id));
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      return [];
    }
  }

  // Same, when each of one user's devices gets its own payload (built from the device id).
  async sendToDevices(user_id: number, build: (device_id: string) => PushPayload, ttl: number = TTL_SECONDS): Promise<void> {
    try {
      this.loggerService.log('sendToDevices {service}');
      if (!this.isConfigured()) return;
      const rows = await this.postgresService.query<PushSubscriptionRowInterface>(`
        SELECT id, user_id, endpoint, p256dh, auth
        FROM push_subscriptions
        WHERE user_id = $1
      `, [user_id]);
      await this.deliver(rows, (row) => JSON.stringify(build(String(row.id))), ttl);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // helper functions

  private async deliver(rows: PushSubscriptionRowInterface[], messageFor: (row: PushSubscriptionRowInterface) => string, ttl: number): Promise<void> {
    this.loggerService.log('deliver {helper}');
    const gone: string[] = [];
    for (let start = 0; start < rows.length; start += SEND_BATCH_SIZE) {
      await Promise.all(rows.slice(start, start + SEND_BATCH_SIZE).map(async (row) => {
        try {
          await this.withDeadline(webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, messageFor(row), { TTL: ttl, timeout: SEND_TIMEOUT_MS }));
        } catch (error) {
          if (GONE_STATUS_CODES.includes(error.statusCode)) gone.push(row.id);
          else this.loggerService.error(`Push failed: ${error.message}`, error.statusCode ?? HttpStatus.INTERNAL_SERVER_ERROR);
        }
      }));
    }
    // The browser says these devices no longer exist (uninstalled or permission removed).
    if (gone.length) {
      await this.postgresService.query('DELETE FROM push_subscriptions WHERE id = ANY($1::bigint[])', [gone]);
    }
  }

  private isConfigured(): boolean {
    this.loggerService.log('isConfigured {helper}');
    if (this.configured !== null) return this.configured;
    const publicKey = this.configService.get<string>('VAPID_PUBLIC_KEY');
    const privateKey = this.configService.get<string>('VAPID_PRIVATE_KEY');
    const subject = this.configService.get<string>('VAPID_SUBJECT');
    this.configured = Boolean(publicKey && privateKey && subject);
    if (this.configured) webpush.setVapidDetails(subject as string, publicKey as string, privateKey as string);
    else this.loggerService.error('Push is off: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set', HttpStatus.SERVICE_UNAVAILABLE);
    return this.configured;
  }

  // The library's own timeout can run past SEND_TIMEOUT_MS, so the wait is also cut off here.
  private withDeadline<T>(promise: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Push service did not answer in time')), SEND_TIMEOUT_MS);
    });
    return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
  }

  private assertAccessToken(type: string): void {
    this.loggerService.log('assertAccessToken {helper}');
    if (type !== 'access') {
      this.loggerService.error('Invalid token type', HttpStatus.UNAUTHORIZED);
      throw new HttpException('Invalid token type', HttpStatus.UNAUTHORIZED);
    }
  }
}
