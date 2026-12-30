import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PushService } from '../push/push.service';
import { Logger } from '../logger/logger.service';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { CreateDeedRecommendationDto, CreateNotificationDto, DailyReminderDataDto, RecommendationDataDto, SameAsYesterdayDto } from './notifications.dto';
import { PostgresService } from '../database/postgres/postgres.service';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { SameAsYesterdayResult, CreateNotificationResult, CreateRecommendationsResult, NotificationResult, NotificationRowInterface, UnreadCountResult } from './notifications.interface';

const LIST_LIMIT = 100;
const DEFAULT_REMINDER_URL = '/records';
const SUPPORT_URL = '/support';
const SUPPORT_TITLE = 'New message from Support';
const SUPPORT_PREVIEW_LENGTH = 120;
const SUPPORT_TEXT_ACTION = 'reply';
const SUPPORT_PRESET_ACTION = 'thanks';
const SUPPORT_PRESET_TITLE = 'Thanks';
const SUPPORT_PRESET_MESSAGE = 'Thanks!';

@Injectable()
export class NotificationsService {

  constructor(
    private readonly loggerService: Logger,
    private readonly pushService: PushService,
    private readonly configService: ConfigService,
    private readonly postgresService: PostgresService
  ) {}

  // controller functions

  // A daily reminder is listed for 24 hours only, so old ones never pile up.
  async getMyNotifications(req: AuthenticatedRequest): Promise<NotificationResult[]> {
    try {
      this.loggerService.log('getMyNotifications {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      const rows = await this.postgresService.query<NotificationRowInterface>(`
        SELECT id, type, title, description, data - 'action_token_hash' - 'action_used_at' - 'action_token_hashes' AS data, read_at, created_at
        FROM notifications
        WHERE user_id = $1
          AND is_dismissed = FALSE
          AND (type <> 'daily_reminder' OR created_at > NOW() - INTERVAL '24 hours')
        ORDER BY created_at DESC, id DESC
        LIMIT $2
      `, [user_id, LIST_LIMIT]);
      return rows.map((row) => ({
        id: String(row.id),
        type: row.type,
        title: row.title,
        description: row.description,
        data: row.data,
        read_at: row.read_at,
        created_at: row.created_at
      }));
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Counts what the list would show as unread, so the number matches the cards.
  async getUnreadCount(req: AuthenticatedRequest): Promise<UnreadCountResult> {
    try {
      this.loggerService.log('getUnreadCount {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      const rows = await this.postgresService.query<{ count: string }>(`
        SELECT COUNT(*) AS count
        FROM notifications
        WHERE user_id = $1
          AND read_at IS NULL
          AND is_dismissed = FALSE
          AND (type <> 'daily_reminder' OR created_at > NOW() - INTERVAL '24 hours')
      `, [user_id]);
      return { count: Number(rows[0]?.count ?? 0) };
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Called when the user opens the notifications page. Only what the list shows is marked.
  async markAllRead(req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('markAllRead {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      await this.postgresService.query(`
        UPDATE notifications
        SET read_at = NOW()
        WHERE user_id = $1
          AND read_at IS NULL
          AND is_dismissed = FALSE
          AND (type <> 'daily_reminder' OR created_at > NOW() - INTERVAL '24 hours')
      `, [user_id]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Support only. The title and description are built here so every client shows the same text.
  async createDeedRecommendations(body: CreateDeedRecommendationDto, req: AuthenticatedRequest): Promise<CreateRecommendationsResult> {
    try {
      this.loggerService.log('createDeedRecommendations {controller}');
      this.assertSupportAgent(req);
      const { user_ids, data, title, description } = body;
      if (data.scale.type === 'scale' && !data.scale.items?.length) {
        this.loggerService.error('A scale needs at least one item', HttpStatus.BAD_REQUEST);
        throw new HttpException('A scale needs at least one item', HttpStatus.BAD_REQUEST);
      }
      const notification_title = title || this.recommendationTitle(data);
      const notification_description = description || this.recommendationDescription(data);
      const rows = await this.postgresService.query<{ id: string; user_id: string }>(`
        INSERT INTO notifications (user_id, type, title, description, data)
        SELECT u.id, 'deed_recommendation', $2, $3, $4::jsonb
        FROM users u
        WHERE u.id = ANY($1::int[])
          AND NOT EXISTS (
            SELECT 1
            FROM notifications n
            WHERE n.user_id = u.id
              AND n.type = 'deed_recommendation'
              AND n.data ->> 'key' = $5
          )
        RETURNING id, user_id
      `, [user_ids, notification_title, notification_description, JSON.stringify(data), data.key]);
      await this.pushService.sendToUsers(rows.map((row) => Number(row.user_id)), {
        title: notification_title,
        body: notification_description,
        url: '/notifications',
        tag: `deed-recommendation-${data.key}`
      });
      return { created: rows.length };
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Support only. The one entry point for creating notifications; data is checked against the type.
  async createNotification(body: CreateNotificationDto, req: AuthenticatedRequest): Promise<CreateNotificationResult> {
    try {
      this.loggerService.log('createNotification {controller}');
      this.assertSupportAgent(req);
      const { type, user_ids, title, description, data } = body;
      if (type === 'deed_recommendation') {
        if (!data) {
          this.loggerService.error('data is required for a deed recommendation', HttpStatus.BAD_REQUEST);
          throw new HttpException('data is required for a deed recommendation', HttpStatus.BAD_REQUEST);
        }
        if (!user_ids) {
          this.loggerService.error('user_ids is required for a deed recommendation', HttpStatus.BAD_REQUEST);
          throw new HttpException('user_ids is required for a deed recommendation', HttpStatus.BAD_REQUEST);
        }
        const recommendation = await this.validatedData(RecommendationDataDto, data);
        return await this.createDeedRecommendations({ user_ids, title, description, data: recommendation }, req);
      }
      const reminder = await this.validatedData(DailyReminderDataDto, data ?? {});
      return await this.createDailyReminders(user_ids ?? await this.getAllUserIds(), title, description, reminder, req);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Called by the cron job once a day. Reaches every user; a second call on the same day sends nothing new.
  async sendDailyReminder(req: AuthenticatedRequest): Promise<CreateNotificationResult> {
    try {
      this.loggerService.log('sendDailyReminder {controller}');
      this.assertCronSecret(req);
      const reminder = await this.validatedData(DailyReminderDataDto, {});
      return await this.createDailyReminders(await this.getAllUserIds(), undefined, undefined, reminder, req);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Public: the token from the reminder push is the only proof. It works once, within 24 hours, and the claim and the
  // copy happen together so a failed copy does not use it up.
  async sameAsYesterday({ token, date }: SameAsYesterdayDto): Promise<SameAsYesterdayResult> {
    try {
      this.loggerService.log('sameAsYesterday {controller}');
      const today = Date.parse(`${date}T00:00:00Z`);
      // Any timezone's today is within a day of the server's.
      if (isNaN(today) || Math.abs(today - Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)) > 24 * 60 * 60 * 1000) {
        this.loggerService.error('Invalid date', HttpStatus.BAD_REQUEST);
        throw new HttpException('Invalid date', HttpStatus.BAD_REQUEST);
      }
      const copied = await this.postgresService.transaction(async (client) => {
        const claimed = await client.query<{ user_id: string }>(`
          UPDATE notifications
          SET data = data || jsonb_build_object('action_used_at', NOW()),
              is_dismissed = TRUE,
              read_at = COALESCE(read_at, NOW())
          WHERE type = 'daily_reminder'
            AND data ->> 'action_token_hash' = $1
            AND data ->> 'action_used_at' IS NULL
            AND created_at > NOW() - INTERVAL '24 hours'
          RETURNING user_id
        `, [this.hashToken(token)]);
        if (!claimed.length) {
          this.loggerService.error('This reminder has expired or was already used', HttpStatus.GONE);
          throw new HttpException('This reminder has expired or was already used', HttpStatus.GONE);
        }
        // A deed already recorded today is left as it is.
        const inserted = await client.query<{ record_id: string }>(`
          INSERT INTO records (user_id, deed_item_id, date, scale_item_id, count_value)
          SELECT user_id, deed_item_id, $2::date, scale_item_id, count_value
          FROM records
          WHERE user_id = $1
            AND date = $2::date - 1
          ON CONFLICT (user_id, deed_item_id, date) DO NOTHING
          RETURNING record_id
        `, [claimed[0].user_id, date]);
        return inserted.length;
      });
      return { copied };
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async markRead(notification_id: number, req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('markRead {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      await this.updateOwned(notification_id, user_id, 'read_at = COALESCE(read_at, NOW())');
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Dismissing keeps the row, so the same recommendation is not sent again.
  async dismiss(notification_id: number, req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('dismiss {controller}');
      const { sub: user_id, type } = req.user;
      this.assertAccessToken(type);
      await this.updateOwned(notification_id, user_id, 'is_dismissed = TRUE, read_at = COALESCE(read_at, NOW())');
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // service functions

  // Called when support replies. One notification per user stays open while they have unread replies: a new reply
  // refreshes it (newer text, higher count, unread again) instead of adding another card. Never throws, because the
  // reply itself is already saved.
  async notifySupportReply(user_id: number, text: string, req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('notifySupportReply {service}');
      const preview = text.length > SUPPORT_PREVIEW_LENGTH ? `${text.slice(0, SUPPORT_PREVIEW_LENGTH).trimEnd()}…` : text;
      // Each device gets its own token for this reply, so one device using its token never blocks another. A new reply
      // replaces them all, so only the newest push can answer. Only the hashes are saved.
      const devices = await this.pushService.getDeviceIds(user_id);
      const tokens = new Map(devices.map((id) => [id, randomBytes(24).toString('base64url')]));
      const token_hashes = [...tokens.values()].map((token) => this.hashToken(token));
      const updated = await this.postgresService.query<{ unread_count: string }>(`
        UPDATE notifications
        SET description = $2,
            read_at = NULL,
            created_at = NOW(),
            data = jsonb_set(data, '{unread_count}', to_jsonb(COALESCE((data ->> 'unread_count')::int, 1) + 1))
                   || jsonb_build_object('action_token_hashes', $4::jsonb),
            title = $3
        WHERE id = (
          SELECT id
          FROM notifications
          WHERE user_id = $1
            AND type = 'unread_support_message'
            AND is_dismissed = FALSE
          ORDER BY id DESC
          LIMIT 1
        )
        RETURNING data ->> 'unread_count' AS unread_count
      `, [user_id, preview, SUPPORT_TITLE, JSON.stringify(token_hashes)]);
      if (!updated.length) {
        await this.postgresService.query(`
          INSERT INTO notifications (user_id, type, title, description, data)
          VALUES ($1, 'unread_support_message', $2, $3, $4::jsonb)
        `, [user_id, SUPPORT_TITLE, preview, JSON.stringify({ url: SUPPORT_URL, unread_count: 1, action_token_hashes: token_hashes })]);
      }
      // Without a known address for this backend there are no buttons, and a tap still opens the chat.
      const api = this.apiBaseUrl(req);
      await this.pushService.sendToDevices(user_id, (device_id) => ({
        title: SUPPORT_TITLE,
        body: preview,
        url: SUPPORT_URL,
        tag: 'support-message',
        ...(api && tokens.has(device_id) && {
          actions: [
            { action: SUPPORT_TEXT_ACTION, title: 'Reply', type: 'text' as const, placeholder: 'Type a reply…', url: `${SUPPORT_URL}?reply=1` },
            { action: SUPPORT_PRESET_ACTION, title: SUPPORT_PRESET_TITLE }
          ],
          quick_reply: {
            endpoint: `${api}/support/actions/quick-reply`,
            token: tokens.get(device_id) as string,
            text_action: SUPPORT_TEXT_ACTION,
            presets: { [SUPPORT_PRESET_ACTION]: SUPPORT_PRESET_MESSAGE }
          }
        })
      }));
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // Called when the user opens the chat or sees a reply arrive live. The row is kept, only hidden.
  async clearSupportMessages(user_id: number): Promise<void> {
    try {
      this.loggerService.log('clearSupportMessages {service}');
      await this.postgresService.query(`
        UPDATE notifications
        SET is_dismissed = TRUE,
            read_at = COALESCE(read_at, NOW())
        WHERE user_id = $1
          AND type = 'unread_support_message'
          AND is_dismissed = FALSE
      `, [user_id]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // helper functions

  private async updateOwned(notification_id: number, user_id: number, assignment: string): Promise<void> {
    this.loggerService.log('updateOwned {helper}');
    const rows = await this.postgresService.query<{ id: string }>(`
      UPDATE notifications
      SET ${assignment}
      WHERE id = $1
        AND user_id = $2
      RETURNING id
    `, [notification_id, user_id]);
    if (!rows.length) {
      this.loggerService.error('Notification not found', HttpStatus.NOT_FOUND);
      throw new HttpException('Notification not found', HttpStatus.NOT_FOUND);
    }
  }

  // Same rules the global pipe applies to a normal body, applied to the data of the chosen type.
  private async validatedData<T extends object>(dto: new () => T, data: Record<string, unknown>): Promise<T> {
    this.loggerService.log('validatedData {helper}');
    const instance = plainToInstance(dto, data);
    const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length) {
      const message = errors.flatMap((error) => this.errorMessages(error, 'data')).join(', ');
      this.loggerService.error(message, HttpStatus.BAD_REQUEST);
      throw new HttpException(message, HttpStatus.BAD_REQUEST);
    }
    return instance;
  }

  private errorMessages(error: ValidationError, path: string): string[] {
    const here = `${path}.${error.property}`;
    const own = Object.values(error.constraints ?? {}).map((message) => `${here}: ${message}`);
    return [...own, ...(error.children ?? []).flatMap((child) => this.errorMessages(child, here))];
  }

  // Each user's reminder gets its own secret token. Only its hash is saved; the token itself travels inside the push,
  // so the "Same as Yesterday" button can work without the app being open or anyone being logged in.
  private async createDailyReminders(user_ids: number[], title: string | undefined, description: string | undefined, given: DailyReminderDataDto, req: AuthenticatedRequest): Promise<CreateNotificationResult> {
    this.loggerService.log('createDailyReminders {helper}');
    const data: DailyReminderDataDto = {
      key: given.key ?? `daily-reminder-${new Date().toISOString().slice(0, 10)}`,
      url: given.url ?? DEFAULT_REMINDER_URL
    };
    const notification_title = title || "Time to record today's deeds";
    const notification_description = description || 'Take a minute to reflect on your day and record your deeds.';
    const ids = [...new Set(user_ids)];
    const tokens = new Map(ids.map((id) => [id, randomBytes(24).toString('base64url')]));
    const rows = await this.postgresService.query<{ id: string; user_id: string }>(`
      INSERT INTO notifications (user_id, type, title, description, data)
      SELECT u.id, 'daily_reminder', $2, $3, $4::jsonb || jsonb_build_object('action_token_hash', t.hash)
      FROM unnest($1::int[], $6::text[]) AS t(user_id, hash)
      INNER JOIN users u ON u.id = t.user_id
      WHERE NOT EXISTS (
        SELECT 1
        FROM notifications n
        WHERE n.user_id = u.id
          AND n.type = 'daily_reminder'
          AND n.data ->> 'key' = $5
      )
      RETURNING id, user_id
    `, [ids, notification_title, notification_description, JSON.stringify(data), data.key, ids.map((id) => this.hashToken(tokens.get(id) as string))]);
    // Without a known address for this backend the button falls back to opening the Records page.
    const api = this.apiBaseUrl(req);
    await this.pushService.sendToEachUser(rows.map((row) => ({
      user_id: Number(row.user_id),
      payload: {
        title: notification_title,
        body: notification_description,
        url: data.url,
        tag: 'daily-reminder',
        // The main action comes first; Maybe Later only closes the notification.
        actions: [
          { action: 'same_as_yesterday', title: 'Same as Yesterday', url: '/records?same_as_yesterday=1' },
          { action: 'dismiss', title: 'Maybe Later' }
        ],
        ...(api && { quick_action: { action: 'same_as_yesterday', endpoint: `${api}/notifications/actions/same-as-yesterday`, token: tokens.get(Number(row.user_id)) as string } })
      }
    })));
    return { created: rows.length };
  }

  private async getAllUserIds(): Promise<number[]> {
    this.loggerService.log('getAllUserIds {helper}');
    const rows = await this.postgresService.query<{ id: string }>('SELECT id FROM users');
    return rows.map((row) => Number(row.id));
  }

  private hashToken(token: string): string {
    this.loggerService.log('hashToken {helper}');
    return createHash('sha256').update(token).digest('hex');
  }

  // Where the service worker should post. A set API_PUBLIC_URL wins; otherwise it is the address this request came in on.
  private apiBaseUrl(req: AuthenticatedRequest): string | null {
    this.loggerService.log('apiBaseUrl {helper}');
    const configured = this.configService.get<string>('API_PUBLIC_URL')?.trim().replace(/\/$/, '');
    if (configured) return configured;
    const first = (value: string | string[] | undefined): string | undefined => String(Array.isArray(value) ? value[0] : value ?? '').split(',')[0].trim() || undefined;
    const host = first(req.headers['x-forwarded-host']) ?? first(req.headers.host);
    if (!host) return null;
    return `${first(req.headers['x-forwarded-proto']) ?? 'https'}://${host}`;
  }

  private recommendationTitle({ category, deed }: RecommendationDataDto): string {
    this.loggerService.log('recommendationTitle {helper}');
    return `Track ${deed.name} in ${category === 'hasanaat' ? 'Hasanaat' : "Sayyi'aat"}?`;
  }

  // The deed's own description is used exactly as written; nothing is added to it.
  private recommendationDescription({ deed }: RecommendationDataDto): string {
    this.loggerService.log('recommendationDescription {helper}');
    return deed.description ?? '';
  }

  private assertAccessToken(type: string): void {
    this.loggerService.log('assertAccessToken {helper}');
    if (type !== 'access') {
      this.loggerService.error('Invalid token type', HttpStatus.UNAUTHORIZED);
      throw new HttpException('Invalid token type', HttpStatus.UNAUTHORIZED);
    }
  }

  // Without a CRON_SECRET on the server every call is refused. Hashing first gives both sides the same length to compare.
  private assertCronSecret(req: AuthenticatedRequest): void {
    this.loggerService.log('assertCronSecret {helper}');
    const secret = this.configService.get<string>('CRON_SECRET')?.trim();
    const given = req.headers.authorization ?? '';
    if (!secret || !timingSafeEqual(Buffer.from(this.hashToken(given)), Buffer.from(this.hashToken(`Bearer ${secret}`)))) {
      this.loggerService.error('Invalid cron secret', HttpStatus.UNAUTHORIZED);
      throw new HttpException('Invalid cron secret', HttpStatus.UNAUTHORIZED);
    }
  }

  private assertSupportAgent(req: AuthenticatedRequest): void {
    this.loggerService.log('assertSupportAgent {helper}');
    this.assertAccessToken(req.user.type);
    const support_email = this.configService.get<string>('SUPPORT_AGENT_EMAIL')?.trim().toLowerCase();
    const email = req.user.email?.trim().toLowerCase();
    if (!support_email || !email || email !== support_email) {
      this.loggerService.error('Forbidden', HttpStatus.FORBIDDEN);
      throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
    }
  }
}
