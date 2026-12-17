import { ConfigService } from '@nestjs/config';
import { PushService } from '../push/push.service';
import { Logger } from '../logger/logger.service';
import { CreateDeedRecommendationDto, RecommendationDataDto } from './notifications.dto';
import { PostgresService } from '../database/postgres/postgres.service';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { CreateRecommendationsResult, NotificationResult, NotificationRowInterface, UnreadCountResult } from './notifications.interface';

const LIST_LIMIT = 100;
const MAX_LISTED_NAMES = 4;

@Injectable()
export class NotificationsService {

  constructor(
    private readonly loggerService: Logger,
    private readonly pushService: PushService,
    private readonly configService: ConfigService,
    private readonly postgresService: PostgresService
  ) {}

  // controller functions

  // Daily reminders are push only, so they are left out of the list.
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
          AND type <> 'daily_reminder'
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
          AND type <> 'daily_reminder'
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
          AND type <> 'daily_reminder'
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
        tag: `deed-recommendation-${data.key}`,
        actions: [{ action: 'view', title: 'View Notifications' }]
      });
      return { created: rows.length };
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

  private recommendationTitle({ category, deed }: RecommendationDataDto): string {
    this.loggerService.log('recommendationTitle {helper}');
    return category === 'hasanaat' ? `Add ${deed.name} to your deeds?` : `Track ${deed.name} in Sayyi'aat?`;
  }

  // Only what the recommendation really has: skipped parts are left out, never invented.
  private recommendationDescription({ deed, scale }: RecommendationDataDto): string {
    this.loggerService.log('recommendationDescription {helper}');
    const sentences: string[] = [];
    if (deed.description) sentences.push(deed.description.replace(/\.+$/, ''));
    if (deed.children?.length) sentences.push(`Includes ${this.joinNames(deed.children.map((child) => child.name), 'and')}`);
    if (scale.type === 'count') sentences.push('Measured as a daily count');
    else if (scale.items?.length) sentences.push(`Measured as ${this.joinNames(scale.items.map((item) => item.name), 'or')}`);
    return sentences.map((sentence) => `${sentence}.`).join(' ');
  }

  private joinNames(names: string[], word: 'and' | 'or'): string {
    this.loggerService.log('joinNames {helper}');
    if (names.length === 1) return names[0];
    if (names.length > MAX_LISTED_NAMES) {
      return `${names.slice(0, MAX_LISTED_NAMES).join(', ')} ${word} ${names.length - MAX_LISTED_NAMES} more`;
    }
    return `${names.slice(0, -1).join(', ')} ${word} ${names[names.length - 1]}`;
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
