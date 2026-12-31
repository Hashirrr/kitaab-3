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
import { SameAsYesterdayResult, CreateNotificationResult, CreateRecommendationsResult, NotificationResult, NotificationRowInterface, NotificationType, UnreadCountResult } from './notifications.interface';

const LIST_LIMIT = 100;
const REMINDER_KEY = 'daily-reminder';
const DEFAULT_REMINDER_URL = '/records';
const SUPPORT_URL = '/support';
const SUPPORT_TITLE = 'New message from Support';
const SUPPORT_PREVIEW_LENGTH = 120;
// How many unread replies one push lists, newest last. A push may not be larger than about 4 KB.
const SUPPORT_PUSH_LINES = 5;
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
        SELECT un.id, m.type, m.title, m.description, m.data, un.read_at, un.created_at
        FROM user_notifications un
        INNER JOIN notifications m ON m.id = un.notification_id
        WHERE un.user_id = $1
          AND un.is_dismissed = FALSE
          AND (m.type <> 'daily_reminder' OR un.created_at > NOW() - INTERVAL '24 hours')
        ORDER BY un.created_at DESC, un.id DESC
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
        FROM user_notifications un
        INNER JOIN notifications m ON m.id = un.notification_id
        WHERE un.user_id = $1
          AND un.read_at IS NULL
          AND un.is_dismissed = FALSE
          AND (m.type <> 'daily_reminder' OR un.created_at > NOW() - INTERVAL '24 hours')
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
        UPDATE user_notifications un
        SET read_at = NOW()
        FROM notifications m
        WHERE m.id = un.notification_id
          AND un.user_id = $1
          AND un.read_at IS NULL
          AND un.is_dismissed = FALSE
          AND (m.type <> 'daily_reminder' OR un.created_at > NOW() - INTERVAL '24 hours')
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
      const created = await this.saveForUsers('deed_recommendation', data.key, notification_title, notification_description, data, [...new Set(user_ids)]);
      await this.pushService.sendToUsers(created, {
        title: notification_title,
        body: notification_description,
        url: '/notifications',
        tag: `deed-recommendation-${data.key}`
      });
      return { created: created.length };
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
          UPDATE user_notifications un
          SET action_token_hashes = array_remove(un.action_token_hashes, $1::text),
              is_dismissed = TRUE,
              read_at = COALESCE(un.read_at, NOW())
          FROM notifications m
          WHERE m.id = un.notification_id
            AND m.type = 'daily_reminder'
            AND un.action_token_hashes @> ARRAY[$1::text]
            AND un.created_at > NOW() - INTERVAL '24 hours'
          RETURNING un.user_id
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

  // Called when support replies. Each user has one support notification: a new reply refreshes it (newer text, unread
  // again). The push is one too, and lists the unread replies line by line. The count goes up while it is open and starts
  // again at 1 once it was cleared. Never throws, because the reply itself is already saved.
  async notifySupportReply(user_id: number, text: string, req: AuthenticatedRequest): Promise<void> {
    try {
      this.loggerService.log('notifySupportReply {service}');
      const preview = this.supportPreview(text);
      // Each device gets its own token for this reply, so one device using its token never blocks another. A new reply
      // replaces them all, as its push replaces the one before. Only the hashes are saved.
      const devices = await this.pushService.getDeviceIds(user_id);
      const tokens = new Map(devices.map((id) => [id, randomBytes(24).toString('base64url')]));
      const token_hashes = [...tokens.values()].map((token) => this.hashToken(token));
      const saved = await this.postgresService.query<{ unread_count: number }>(`
        WITH message AS (
          INSERT INTO notifications AS m (type, key, title, description, data)
          VALUES ('unread_support_message', $2, $3, $4, $5::jsonb)
          ON CONFLICT (type, key) DO UPDATE
          SET title = EXCLUDED.title,
              description = EXCLUDED.description,
              data = EXCLUDED.data || jsonb_build_object('unread_count', COALESCE((
                SELECT COALESCE((m.data ->> 'unread_count')::int, 1) + 1
                FROM user_notifications un
                WHERE un.notification_id = m.id
                  AND un.user_id = $1
                  AND un.is_dismissed = FALSE
              ), 1))
          RETURNING m.id, m.data
        )
        INSERT INTO user_notifications (user_id, notification_id, action_token_hashes)
        SELECT $1, id, $6::text[]
        FROM message
        ON CONFLICT (user_id, notification_id) DO UPDATE
        SET read_at = NULL,
            is_dismissed = FALSE,
            created_at = NOW(),
            action_token_hashes = EXCLUDED.action_token_hashes
        RETURNING (SELECT (data ->> 'unread_count')::int FROM message) AS unread_count
      `, [user_id, `support-${user_id}`, SUPPORT_TITLE, preview, JSON.stringify({ url: SUPPORT_URL, unread_count: 1 }), token_hashes]);
      const unread_count = saved[0]?.unread_count ?? 1;
      const unread = unread_count > 1 ? await this.postgresService.query<{ message: string }>(`
        SELECT message
        FROM support_messages
        WHERE user_id = $1
          AND sender_type = TRUE
        ORDER BY created_at DESC, support_message_id DESC
        LIMIT $2
      `, [user_id, Math.min(unread_count, SUPPORT_PUSH_LINES)]) : [];
      const push_title = unread_count > 1 ? `${unread_count} new messages from Support` : SUPPORT_TITLE;
      const push_body = unread.length ? unread.reverse().map((row) => this.supportPreview(row.message.replace(/\s+/g, ' '))).join('\n') : preview;
      // Without a known address for this backend there are no buttons, and a tap still opens the chat.
      const api = this.apiBaseUrl(req);
      await this.pushService.sendToDevices(user_id, (device_id) => ({
        title: push_title,
        body: push_body,
        url: SUPPORT_URL,
        // The same tag every time, so a new push takes the place of the one before.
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
        UPDATE user_notifications un
        SET is_dismissed = TRUE,
            read_at = COALESCE(un.read_at, NOW())
        FROM notifications m
        WHERE m.id = un.notification_id
          AND un.user_id = $1
          AND m.type = 'unread_support_message'
          AND un.is_dismissed = FALSE
      `, [user_id]);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // helper functions

  // Saves the message once and links it to each user, then returns the users it was sent to. The same type and key never
  // reach a user twice, except a daily reminder: that one row is used every day, so a new day (UTC) makes it fresh and
  // unread again. Sending with other wording updates the text for everyone who has it. user_ids must not repeat.
  private async saveForUsers(type: NotificationType, key: string, title: string, description: string, data: object, user_ids: number[], token_hashes?: string[]): Promise<number[]> {
    this.loggerService.log('saveForUsers {helper}');
    const rows = await this.postgresService.query<{ user_id: string }>(`
      WITH message AS (
        INSERT INTO notifications (type, key, title, description, data)
        VALUES ($1, $2, $3, $4, $5::jsonb)
        ON CONFLICT (type, key) DO UPDATE
        SET title = EXCLUDED.title,
            description = EXCLUDED.description,
            data = EXCLUDED.data
        RETURNING id
      )
      INSERT INTO user_notifications (user_id, notification_id, action_token_hashes)
      SELECT u.id, message.id, CASE WHEN t.hash IS NULL THEN '{}'::text[] ELSE ARRAY[t.hash] END
      FROM unnest($6::bigint[], $7::text[]) AS t(user_id, hash)
      INNER JOIN users u ON u.id = t.user_id
      CROSS JOIN message
      ON CONFLICT (user_id, notification_id) DO UPDATE
      SET read_at = NULL,
          is_dismissed = FALSE,
          created_at = NOW(),
          action_token_hashes = EXCLUDED.action_token_hashes
      WHERE $1 = 'daily_reminder'
        AND user_notifications.created_at < date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      RETURNING user_id
    `, [type, key, title, description, JSON.stringify(data), user_ids, token_hashes ?? []]);
    return rows.map((row) => Number(row.user_id));
  }

  private async updateOwned(notification_id: number, user_id: number, assignment: string): Promise<void> {
    this.loggerService.log('updateOwned {helper}');
    const rows = await this.postgresService.query<{ id: string }>(`
      UPDATE user_notifications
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
      key: given.key ?? REMINDER_KEY,
      url: given.url ?? DEFAULT_REMINDER_URL
    };
    const notification_title = title || "Time to record today's deeds";
    const notification_description = description || 'Take a minute to reflect on your day and record your deeds.';
    const ids = [...new Set(user_ids)];
    const tokens = new Map(ids.map((id) => [id, randomBytes(24).toString('base64url')]));
    const created = await this.saveForUsers('daily_reminder', data.key, notification_title, notification_description, data, ids, ids.map((id) => this.hashToken(tokens.get(id) as string)));
    // Without a known address for this backend the button falls back to opening the Records page.
    const api = this.apiBaseUrl(req);
    await this.pushService.sendToEachUser(created.map((user_id) => ({
      user_id,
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
        ...(api && { quick_action: { action: 'same_as_yesterday', endpoint: `${api}/notifications/actions/same-as-yesterday`, token: tokens.get(user_id) as string } })
      }
    })));
    return { created: created.length };
  }

  private async getAllUserIds(): Promise<number[]> {
    this.loggerService.log('getAllUserIds {helper}');
    const rows = await this.postgresService.query<{ id: string }>('SELECT id FROM users');
    return rows.map((row) => Number(row.id));
  }

  private supportPreview(text: string): string {
    this.loggerService.log('supportPreview {helper}');
    return text.length > SUPPORT_PREVIEW_LENGTH ? `${text.slice(0, SUPPORT_PREVIEW_LENGTH).trimEnd()}…` : text;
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
