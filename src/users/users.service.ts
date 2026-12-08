import { UserAnalyticsDto } from './users.dto';
import { Logger } from '../logger/logger.service';
import type { AuthenticatedRequest } from '../auth/auth.interface';
import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { PostgresService } from '../database/postgres/postgres.service';
import { AgeDistributionResponse, AnalyticsFilterInterface, GenderRatioResponse, MeQueryInterface, MeResult, UserTableResponse, UserTableRow, VisitorAssociationRow, VisitorsAssociationResponse } from './users.interface';

@Injectable()
export class UsersService {

  private readonly userColumns = {
    id: 'id',
    dob: 'dob',
    gender: 'gender',
    visitor_id: 'visitor_id',
    created_at: 'created_at',
    last_login_at: 'last_login_at',
    email_verified: 'email_verified',
    two_factor_enabled: 'two_factor_enabled'
  };

  private readonly visitorColumns = {
    clicks: 'clicks',
    timezone: 'timezone',
    device_type: 'device_type',
    navigations: 'navigations',
    anonymous_id: 'anonymous_id',
    last_visited: 'last_visited',
    number_of_visits: 'number_of_visits'
  };

  constructor(
    private readonly loggerService: Logger,
    private readonly postgresService: PostgresService
  ) {}

  // controller functions

  async getMe(req: AuthenticatedRequest): Promise<MeResult> {
    try {
      this.loggerService.log('getMe {controller}');
      const { sub: user_id, type: token_type } = req.user;
      if (token_type !== 'access') {
        this.loggerService.error('Invalid token type', HttpStatus.UNAUTHORIZED);
        throw new HttpException('Invalid token type', HttpStatus.UNAUTHORIZED);
      }
      const rows = await this.postgresService.query<MeQueryInterface>(`
        SELECT id, email, full_name, gender, dob, key_salt, key_iv, encrypted_master_key, created_at
        FROM users WHERE id = $1
      `, [user_id]);
      if (!rows?.length) {
        this.loggerService.error('User not found', HttpStatus.NOT_FOUND);
        throw new HttpException('User not found', HttpStatus.NOT_FOUND);
      }
      const { id, email, full_name, gender, dob, key_salt, key_iv, encrypted_master_key, created_at } = rows[0];
      return { id, email, full_name, gender, dob, key_salt, key_iv, encrypted_master_key, created_at };
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async userAnalytics(query: UserAnalyticsDto): Promise<UserTableResponse | GenderRatioResponse | AgeDistributionResponse | VisitorsAssociationResponse> {
    try {
      this.loggerService.log('userAnalytics {controller}');
      const { type, id, page = 1, limit = 20 } = query;
      if (type === 'users_table') {
        const offset = (page - 1) * limit;
        const filter = this.buildFilter(query, this.userColumns, 3, ['type', 'page', 'limit']);
        const where = this.whereClause(filter.conditions);
        const countFilter = this.buildFilter(query, this.userColumns, 1, ['type', 'page', 'limit']);
        const [rows, [totals]] = await Promise.all([
          this.postgresService.query<UserTableRow>(`
            SELECT id, visitor_id, gender, dob, email_verified, two_factor_enabled, last_login_at, created_at
            FROM users
            ${where}
            ORDER BY created_at DESC, id DESC
            LIMIT $1 OFFSET $2;
          `, [limit, offset, ...filter.params]),
          this.postgresService.query<{ total: number }>(`
            SELECT COUNT(*)::int AS total FROM users ${this.whereClause(countFilter.conditions)};
          `, countFilter.params)
        ]);
        return { rows, total: Number(totals?.total ?? 0), page, limit };
      }
      if (type === 'gender_ratio') {
        const filter = this.buildFilter(query, this.userColumns, 1, ['type', 'page', 'limit']);
        const rows = await this.postgresService.query<{ gender: string; count: number }>(`
          SELECT COALESCE(gender, 'unknown') AS gender, COUNT(*)::int AS count
          FROM users
          ${this.whereClause(filter.conditions)}
          GROUP BY COALESCE(gender, 'unknown')
          ORDER BY count DESC, gender ASC;
        `, filter.params);
        const total = rows.reduce((sum, row) => sum + Number(row.count), 0);
        return {
          total,
          distribution: rows.map((row) => ({
            gender: row.gender,
            count: Number(row.count),
            percentage: total === 0 ? 0 : Number(((Number(row.count) / total) * 100).toFixed(2))
          }))
        };
      }
      if (type === 'age_distribution') {
        const filter = this.buildFilter(query, this.userColumns, 1, ['type', 'page', 'limit']);
        const rows = await this.postgresService.query<{ age: number; count: number }>(`
          SELECT EXTRACT(YEAR FROM age(dob))::int AS age, COUNT(*)::int AS count
          FROM users
          ${this.whereClause(filter.conditions, ['dob IS NOT NULL'])}
          GROUP BY age
          ORDER BY age ASC;
        `, filter.params);
        const total = rows.reduce((sum, row) => sum + Number(row.count), 0);
        return {
          total,
          distribution: rows.map((row) => ({ age: Number(row.age), count: Number(row.count) }))
        };
      }
      if (type === 'visitors_association') {
        if (!id) {
          this.loggerService.error('id is required for visitors_association', HttpStatus.BAD_REQUEST);
          throw new HttpException('id is required for visitors_association', HttpStatus.BAD_REQUEST);
        }
        const filter = this.buildFilter(query, this.visitorColumns, 2);
        const rows = await this.postgresService.query<VisitorAssociationRow>(`
          SELECT id, anonymous_id, timezone, device_type, clicks, navigations, number_of_visits, last_visited
          FROM visitors
          ${this.whereClause(filter.conditions, ['id = $1'])};
        `, [id, ...filter.params]);
        return { id, details: rows };
      }
      this.loggerService.error('Invalid user analytics type', HttpStatus.BAD_REQUEST);
      throw new HttpException('Invalid user analytics type', HttpStatus.BAD_REQUEST);
    } catch (error) {
      this.loggerService.error(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
      throw new HttpException(error.message, error.status ?? HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  // helper functions

  private buildFilter(query: UserAnalyticsDto, columns: Record<string, string>, startIndex = 1, skip: string[] = ['type', 'id', 'page', 'limit']): AnalyticsFilterInterface {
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
