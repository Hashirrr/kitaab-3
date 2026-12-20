import { ConfigService } from '@nestjs/config';
import { PushService } from '../push/push.service';
import { Logger } from '../logger/logger.service';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { CreateDeedRecommendationDto, CreateNotificationDto, DailyReminderDataDto, RecommendationDataDto } from './notifications.dto';
import { PostgresService } from '../database/postgres/postgres.service';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { CreateNotificationResult, CreateRecommendationsResult, NotificationResult, NotificationRowInterface, UnreadCountResult } from './notifications.interface';

const LIST_LIMIT = 100;
const DEFAULT_REMINDER_URL = '/records';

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
        SELECT id, type, title, description, data, read_at, created_at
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
        const recommendation = await this.validatedData(RecommendationDataDto, data);
        return await this.createDeedRecommendations({ user_ids, title, description, data: recommendation }, req);
      }
      const reminder = await this.validatedData(DailyReminderDataDto, data ?? {});
      return await this.createDailyReminders(user_ids, title, description, reminder);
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

  // Saved so a user gets one reminder per key, but the list hides it: a reminder is push only.
  private async createDailyReminders(user_ids: number[], title: string | undefined, description: string | undefined, given: DailyReminderDataDto): Promise<CreateNotificationResult> {
    this.loggerService.log('createDailyReminders {helper}');
    const data: DailyReminderDataDto = {
      key: given.key ?? `daily-reminder-${new Date().toISOString().slice(0, 10)}`,
      url: given.url ?? DEFAULT_REMINDER_URL
    };
    const notification_title = title || "Time to record today's deeds";
    const notification_description = description || 'Take a minute to reflect on your day and record your deeds.';
    const rows = await this.postgresService.query<{ id: string; user_id: string }>(`
      INSERT INTO notifications (user_id, type, title, description, data)
      SELECT u.id, 'daily_reminder', $2, $3, $4::jsonb
      FROM users u
      WHERE u.id = ANY($1::int[])
        AND NOT EXISTS (
          SELECT 1
          FROM notifications n
          WHERE n.user_id = u.id
            AND n.type = 'daily_reminder'
            AND n.data ->> 'key' = $5
        )
      RETURNING id, user_id
    `, [user_ids, notification_title, notification_description, JSON.stringify(data), data.key]);
    await this.pushService.sendToUsers(rows.map((row) => Number(row.user_id)), {
      title: notification_title,
      body: notification_description,
      url: data.url,
      tag: 'daily-reminder',
      // Maybe Later comes first: it only closes the notification.
      actions: [
        { action: 'dismiss', title: 'Maybe Later' },
        { action: 'same_as_yesterday', title: 'Same as Yesterday', url: '/records?same_as_yesterday=1' }
      ]
    });
    return { created: rows.length };
  }

  private recommendationTitle({ category, deed }: RecommendationDataDto): string {
    this.loggerService.log('recommendationTitle {helper}');
    return category === 'hasanaat' ? `Add ${deed.name} to your deeds?` : `Track ${deed.name} in Sayyi'aat?`;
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
