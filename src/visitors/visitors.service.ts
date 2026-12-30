import { Logger } from '../logger/logger.service';
import { EmailService } from '../email/email.service';
import { RedisService } from '../database/redis/redis.service';
import { AnalyticsFilterInterface } from '../users/users.interface';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { PostgresService } from '../database/postgres/postgres.service';
import { TrackVisitorsDto, VisitorAnalyticsDto, VisitorEmailsDto, VisitorMessagesDto } from './visitors.dto';
import { AnalyticsAssociationResponse, AnalyticsSummaryResponse, AnalyticsTableResponse, TrackVisitorsQueryInterface, VisitorEmailsQueryInterface, VisitorMessagesQueryInterface } from './visitors.interface';

@Injectable()
export class VisitorService {

  private readonly visitorColumns = {
    id: 'id',
    clicks: 'clicks',
    timezone: 'timezone',
    device_type: 'device_type',
    navigations: 'navigations',
    anonymous_id: 'anonymous_id',
    last_visited: 'last_visited',
    number_of_visits: 'number_of_visits',
  };

  private readonly messageColumns = {
    id: 'id',
    name: 'name',
    email: 'email',
    phone: 'phone',
    subject: 'subject',
    message: 'message',
    visitor_id: 'visitor_id',
    created_at: 'created_at',
  };

  private readonly emailColumns = {
    id: 'id',
    email: 'email',
    visitor_id: 'visitor_id',
    created_at: 'created_at'
  };

  private readonly userAssociationColumns = {
    id: 't.id',
    dob: 't.dob',
    gender: 't.gender',
    created_at: 't.created_at',
    last_login_at: 't.last_login_at',
    email_verified: 't.email_verified',
    two_factor_enabled: 't.two_factor_enabled',
  };

  private readonly messageAssociationColumns = {
    id: 't.id',
    name: 't.name',
    email: 't.email',
    phone: 't.phone',
    subject: 't.subject',
    message: 't.message',
    created_at: 't.created_at',
  };

  private readonly emailAssociationColumns = {
    id: 't.id',
    email: 't.email',
    created_at: 't.created_at',
  };

  constructor(
    private readonly loggerService: Logger,
    private readonly emailService: EmailService,
    private readonly redisService: RedisService,
    private readonly postgresService: PostgresService
  ) {}
  
  // controller functions

  async trackVisitor(payload: TrackVisitorsDto): Promise<void> {
    try {
      this.loggerService.log('trackVisitor {controller}');
      const { timezone, anonymous_id, device_type, clicks, navigations } = payload;
      const rows = await this.postgresService.query<TrackVisitorsQueryInterface>(`
        INSERT INTO visitors (anonymous_id, timezone, device_type, clicks, navigations)
        VALUES ($1, $2, $3, COALESCE($4, 0), COALESCE($5, 0))
        ON CONFLICT (anonymous_id)
        DO UPDATE SET
          timezone = EXCLUDED.timezone,
          device_type = EXCLUDED.device_type,
          clicks = visitors.clicks + COALESCE(EXCLUDED.clicks, 0),
          navigations = visitors.navigations + COALESCE(EXCLUDED.navigations, 0),
          number_of_visits = visitors.number_of_visits + 1,
          last_visited = NOW()
        RETURNING number_of_visits
      `, [anonymous_id, timezone, device_type, clicks, navigations]);
      const log = (error: any) => this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      this.redisService.incrementBy('report:clicks', clicks ?? 0).catch(log);
      this.redisService.incrementBy('report:navigations', navigations ?? 0).catch(log);
      if (rows?.[0]?.number_of_visits === 1) {
        this.redisService.addToSet('report:new_visitors', anonymous_id).catch(log);
      }
      this.redisService.addToSet('report:visitors', anonymous_id)
        .then(async (added) => {
          if (!added) {
            return;
          }
          await this.redisService.incrementInHash('report:device_types', device_type, 1);
          await this.redisService.incrementInHash('report:timezones', timezone, 1);
        })
        .catch(log);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async visitorAnalytics(query: VisitorAnalyticsDto): Promise<AnalyticsSummaryResponse | AnalyticsAssociationResponse<any> | AnalyticsTableResponse<any>> {
    try {
      this.loggerService.log('visitorAnalytics {controller}');
      const { type, anonymous_id, page = 1, limit = 20 } = query;
      switch (type) {
        case 'summary':
          return this.analyticsSummary(this.buildFilter(query, this.visitorColumns));
        case 'users_association':
          return this.analyticsAssociation(this.requireAnonymousId(anonymous_id), 'users', 't.id, t.gender, t.dob, t.email_verified, t.two_factor_enabled, t.last_login_at, t.created_at', this.buildFilter(query, this.userAssociationColumns, 2, ['type', 'anonymous_id', 'page', 'limit']));
        case 'messages_association':
          return this.analyticsAssociation(this.requireAnonymousId(anonymous_id), 'visitor_messages', 't.id, t.name, t.email, t.subject, t.phone, t.message, t.created_at', this.buildFilter(query, this.messageAssociationColumns, 2, ['type', 'anonymous_id', 'page', 'limit']));
        case 'emails_association':
          return this.analyticsAssociation(this.requireAnonymousId(anonymous_id), 'visitor_emails', 't.id, t.email, t.created_at', this.buildFilter(query, this.emailAssociationColumns, 2, ['type', 'anonymous_id', 'page', 'limit']));
        case 'visitors_table':
          return this.analyticsTable('visitors', 'id, anonymous_id, timezone, device_type, clicks, navigations, number_of_visits, last_visited, created_at', 'last_visited DESC NULLS LAST, id DESC', page, limit, this.visitorColumns, query);
        case 'visitor_messages_table':
          return this.analyticsTable('visitor_messages', 'id, name, email, subject, phone, message, created_at', 'created_at DESC, id DESC', page, limit, this.messageColumns, query);
        case 'visitor_emails_table':
          return this.analyticsTable('visitor_emails', 'id, email, created_at', 'created_at DESC, id DESC', page, limit, this.emailColumns, query);
        default:
          this.loggerService.error('Invalid analytics type', HttpStatus.BAD_REQUEST);
          throw new HttpException('Invalid analytics type', HttpStatus.BAD_REQUEST);
      }
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async visitorMessages(payload: VisitorMessagesDto): Promise<void> {
    try {
      this.loggerService.log('visitorMessages {controller}');
      const { anonymous_id, name, email, subject, phone, message } = payload;
      const rows = await this.postgresService.query<VisitorMessagesQueryInterface>(`
        WITH inserted AS (
          INSERT INTO visitor_messages (visitor_id, name, email, subject, phone, message)
          SELECT v.id, $1, $2, $3, $4, $5
          FROM visitors v
          WHERE v.anonymous_id = $6
          RETURNING *
        )
        SELECT i.*, v.timezone
        FROM inserted i
        JOIN visitors v ON v.id = i.visitor_id;
      `, [name, email, subject, phone, message, anonymous_id]);
      if (!rows?.length) {
        this.loggerService.error('Visitor not found', HttpStatus.NOT_FOUND);
        throw new HttpException('Visitor not found', HttpStatus.NOT_FOUND);
      }
      this.emailService.sendVisitorMessageCopyEmail({ name, email, subject, phone, message, timezone: rows[0].timezone })
        .catch((error) => this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR));
      this.redisService.incrementBy('report:messages', 1)
        .catch((error) => this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR));
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async visitorEmails(payload: VisitorEmailsDto): Promise<void> {
    try {
      this.loggerService.log('visitorEmails {controller}');
      const { anonymous_id, email } = payload;
      const rows = await this.postgresService.query<VisitorEmailsQueryInterface>(`
        WITH inserted AS (
          INSERT INTO visitor_emails (visitor_id, email)
          SELECT v.id, $1
          FROM visitors v
          WHERE v.anonymous_id = $2
          ON CONFLICT (email)
          DO UPDATE SET
            visitor_id = EXCLUDED.visitor_id
          RETURNING *, (xmax = 0) AS is_new
        )
        SELECT i.*, v.timezone
        FROM inserted i
        JOIN visitors v ON v.id = i.visitor_id;
      `, [email, anonymous_id]);
      if (!rows?.length) {
        this.loggerService.error('Visitor not found', HttpStatus.NOT_FOUND);
        throw new HttpException('Visitor not found', HttpStatus.NOT_FOUND);
      }
      const { timezone, created_at, is_new } = rows[0];
      // One confirmation per address, so nobody can fill an inbox by sending the same address again and again.
      if (is_new) {
        this.emailService.sendVisitorEmailCopy({ email, timezone, created_at })
          .catch((error) => this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR));
      }
      this.redisService.incrementBy('report:emails', 1)
        .catch((error) => this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR));
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // helper functions

  private async analyticsSummary(filter: AnalyticsFilterInterface): Promise<AnalyticsSummaryResponse> {
    this.loggerService.log('analyticsSummary {helper}');
    const [[totals], devices, timezones] = await Promise.all([
      this.postgresService.query<{ clicks: number; navigations: number; visitors: number; visits: number }>(`
        SELECT
          COUNT(*)::int AS visitors,
          COALESCE(SUM(clicks), 0)::int AS clicks,
          COALESCE(SUM(navigations), 0)::int AS navigations,
          COALESCE(SUM(number_of_visits), 0)::int AS visits
        FROM visitors
        ${this.whereClause(filter.conditions)};
      `, filter.params),
      this.postgresService.query<{ device_type: string; count: number }>(`
        SELECT device_type, COUNT(*)::int AS count
        FROM visitors
        ${this.whereClause(filter.conditions, ['device_type IS NOT NULL'])}
        GROUP BY device_type
        ORDER BY count DESC, device_type ASC;
      `, filter.params),
      this.postgresService.query<{ timezone: string; count: number }>(`
        SELECT timezone, COUNT(*)::int AS count
        FROM visitors
        ${this.whereClause(filter.conditions, ['timezone IS NOT NULL'])}
        GROUP BY timezone
        ORDER BY count DESC, timezone ASC;
      `, filter.params)
    ]);
    return {
      summary: {
        clicks: Number(totals?.clicks ?? 0),
        navigations: Number(totals?.navigations ?? 0),
        visitors: Number(totals?.visitors ?? 0),
        visits: Number(totals?.visits ?? 0)
      },
      device_distribution: devices.map((row) => ({ device_type: row.device_type, count: Number(row.count) })),
      timezones: timezones.map((row) => ({ timezone: row.timezone, count: Number(row.count) }))
    };
  }

  private requireAnonymousId(anonymous_id?: string): string {
    this.loggerService.log('requireAnonymousId {helper}');
    if (!anonymous_id) {
      this.loggerService.error('anonymous_id is required for association queries', HttpStatus.BAD_REQUEST);
      throw new HttpException('anonymous_id is required for association queries', HttpStatus.BAD_REQUEST);
    }
    return anonymous_id;
  }

  private async analyticsAssociation(anonymous_id: string, table: 'users' | 'visitor_messages' | 'visitor_emails', columns: string, filter: AnalyticsFilterInterface): Promise<AnalyticsAssociationResponse<any>> {
    this.loggerService.log(`analyticsAssociation {helper} table=${table} anonymous_id=${anonymous_id}`);
    const rows = await this.postgresService.query<any>(`
      SELECT ${columns}
      FROM ${table} t
      JOIN visitors v ON v.id = t.visitor_id
      ${this.whereClause(filter.conditions, ['v.anonymous_id = $1'])}
      ORDER BY t.id ASC;
    `, [anonymous_id, ...filter.params]);
    return { details: rows };
  }

  private async analyticsTable(table: 'visitors' | 'visitor_messages' | 'visitor_emails', columnList: string, orderBy: string, page: number, limit: number, columns: Record<string, string>, query: VisitorAnalyticsDto): Promise<AnalyticsTableResponse<any>> {
    this.loggerService.log(`analyticsTable {helper} table=${table} page=${page} limit=${limit}`);
    const offset = (page - 1) * limit;
    const filter = this.buildFilter(query, columns, 3);
    const countFilter = this.buildFilter(query, columns, 1);
    const [rows, [totals]] = await Promise.all([
      this.postgresService.query<any>(`
        SELECT ${columnList}
        FROM ${table}
        ${this.whereClause(filter.conditions)}
        ORDER BY ${orderBy}
        LIMIT $1 OFFSET $2;
      `, [limit, offset, ...filter.params]),
      this.postgresService.query<{ total: number }>(`
        SELECT COUNT(*)::int AS total FROM ${table} ${this.whereClause(countFilter.conditions)};
      `, countFilter.params)
    ]);
    return {
      rows,
      total: Number(totals?.total ?? 0)
    };
  }

  // helper functions

  private buildFilter(query: VisitorAnalyticsDto, columns: Record<string, string>, startIndex = 1, skip: string[] = ['type', 'page', 'limit']): AnalyticsFilterInterface {
    this.loggerService.log('buildFilter {helper}');
    const conditions: string[] = [];
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${startIndex + params.length - 1}`;
    };
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || skip.includes(key)) {
        continue;
      }
      if (key === 'from_search' && columns.name && columns.email) {
        const pattern = bind(`%${String(value).replace(/[\\%_]/g, '\\$&')}%`);
        conditions.push(`(${columns.name}::text ILIKE ${pattern} OR ${columns.email}::text ILIKE ${pattern})`);
        continue;
      }
      const [, name, op] = key.match(/^(.+?)(?:_(min|max|from|to|search))?$/)!;
      const column = columns[name];
      if (!column) {
        this.loggerService.error(`Unsupported filter for this analytics type: ${key}`, HttpStatus.BAD_REQUEST);
        throw new HttpException(`Unsupported filter for this analytics type: ${key}`, HttpStatus.BAD_REQUEST);
      }
      if (op === 'search') {
        conditions.push(`${column}::text ILIKE ${bind(`%${String(value).replace(/[\\%_]/g, '\\$&')}%`)}`);
      } else if (op === 'min' || op === 'from') {
        conditions.push(`${column} >= ${bind(value)}`);
      } else if (op === 'max') {
        conditions.push(`${column} <= ${bind(value)}`);
      } else if (op === 'to') {
        conditions.push(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${column} < (${bind(value)}::date + 1)` : `${column} <= ${bind(value)}`);
      } else {
        conditions.push(`${column} = ${bind(value)}`);
      }
    }
    return { conditions, params };
  }

  private whereClause(conditions: string[], fixed: string[] = []): string {
    const all = [...fixed, ...conditions];
    return all.length ? `WHERE ${all.join(' AND ')}` : '';
  }
}
