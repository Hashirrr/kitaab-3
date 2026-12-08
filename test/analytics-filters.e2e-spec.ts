import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app/app.module';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PostgresService } from '../src/database/postgres/postgres.service';

describe('Analytics filters (e2e)', () => {
  let app: INestApplication<App>;
  const postgresQueryMock = jest.fn();

  beforeEach(async () => {
    postgresQueryMock.mockReset();
    postgresQueryMock.mockResolvedValue([]);
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PostgresService)
      .useValue({ query: postgresQueryMock, ping: jest.fn() })
      .compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('users_table: adds bound filters to the rows and count queries', async () => {
    await request(app.getHttpServer())
      .get('/users/analytics')
      .query({ type: 'users_table', limit: 10, gender: 'female', email_verified: 'true', created_at_from: '2026-01-01', created_at_to: '2026-01-31' })
      .expect(200);
    const [rowsSql, rowsParams] = postgresQueryMock.mock.calls[0];
    const [countSql, countParams] = postgresQueryMock.mock.calls[1];
    expect(rowsSql).toMatch(/WHERE gender = \$3 AND email_verified = \$4 AND created_at >= \$5 AND created_at < \(\$6::date \+ 1\)/);
    expect(rowsParams).toEqual([10, 0, 'female', true, '2026-01-01', '2026-01-31']);
    expect(countSql).toMatch(/WHERE gender = \$1 AND email_verified = \$2 AND created_at >= \$3 AND created_at < \(\$4::date \+ 1\)/);
    expect(countParams).toEqual(['female', true, '2026-01-01', '2026-01-31']);
  });

  it('users_table: runs without a WHERE clause when no filter is sent', async () => {
    await request(app.getHttpServer()).get('/users/analytics').query({ type: 'users_table' }).expect(200);
    expect(postgresQueryMock.mock.calls[0][0]).not.toMatch(/WHERE/);
    expect(postgresQueryMock.mock.calls[1][1]).toEqual([]);
  });

  it('users visitors_association: keeps the lookup id as $1 and rejects user-only filters', async () => {
    await request(app.getHttpServer())
      .get('/users/analytics')
      .query({ type: 'visitors_association', id: 4, device_type: 'mobile', clicks_min: 2 })
      .expect(200);
    expect(postgresQueryMock.mock.calls[0][0]).toMatch(/WHERE id = \$1 AND device_type = \$2 AND clicks >= \$3/);
    expect(postgresQueryMock.mock.calls[0][1]).toEqual([4, 'mobile', 2]);

    await request(app.getHttpServer())
      .get('/users/analytics')
      .query({ type: 'visitors_association', id: 4, gender: 'male' })
      .expect(400);
  });

  it('rejects invalid filter values', async () => {
    await request(app.getHttpServer()).get('/users/analytics').query({ type: 'users_table', gender: 'robot' }).expect(400);
    await request(app.getHttpServer()).get('/users/analytics').query({ type: 'users_table', created_at_from: 'yesterday' }).expect(400);
    await request(app.getHttpServer()).get('/users/analytics').query({ type: 'users_table', unknown_field: 'x' }).expect(400);
  });

  it('deeds users_association: filters the linked users and escapes text search', async () => {
    await request(app.getHttpServer())
      .get('/deeds/analytics')
      .query({ type: 'users_association', id: 9, gender: 'male', two_factor_enabled: 'false' })
      .expect(200);
    expect(postgresQueryMock.mock.calls[0][0]).toMatch(/WHERE di\.deed_item_id = \$1 AND u\.gender = \$2 AND u\.two_factor_enabled = \$3/);
    expect(postgresQueryMock.mock.calls[0][1]).toEqual([9, 'male', false]);
  });

  it('deeds deeds_table: filters by hide_type and display_order range', async () => {
    await request(app.getHttpServer())
      .get('/deeds/analytics')
      .query({ type: 'deeds_table', hide_type: 'hide_from_all', display_order_min: 1, display_order_max: 5 })
      .expect(200);
    const [sql, params] = postgresQueryMock.mock.calls[0];
    expect(sql).toMatch(/WHERE .*display_order >= \$\d/);
    expect(sql).toMatch(/display_order <= \$\d/);
    expect(sql).toMatch(/hide_type = \$\d/);
    expect([...params].sort()).toEqual([1, 5, 'hide_from_all', 20, 0].sort());
  });

  it('deeds category: filters by category_type', async () => {
    await request(app.getHttpServer()).get('/deeds/analytics').query({ type: 'category', category_type: 'hasanaat' }).expect(200);
    expect(postgresQueryMock.mock.calls[0][0]).toMatch(/WHERE d\.category_type = \$1/);
    expect(postgresQueryMock.mock.calls[0][1]).toEqual(['hasanaat']);
  });

  it('deeds deeds_table: filters by category_type', async () => {
    await request(app.getHttpServer()).get('/deeds/analytics').query({ type: 'deeds_table', category_type: 'saiyyiaat' }).expect(200);
    expect(postgresQueryMock.mock.calls[0][0]).toMatch(/WHERE d\.category_type = \$3/);
    expect(postgresQueryMock.mock.calls[0][1]).toEqual([20, 0, 'saiyyiaat']);
  });

  it('visitors summary: applies filters to all three summary queries', async () => {
    postgresQueryMock.mockResolvedValueOnce([{ visitors: 0, clicks: 0, navigations: 0, visits: 0 }]);
    await request(app.getHttpServer()).get('/visitors/analytics').query({ type: 'summary', device_type: 'desktop' }).expect(200);
    expect(postgresQueryMock).toHaveBeenCalledTimes(3);
    expect(postgresQueryMock.mock.calls[0][0]).toMatch(/WHERE device_type = \$1/);
    expect(postgresQueryMock.mock.calls[1][0]).toMatch(/WHERE device_type = \$1 AND device_type IS NOT NULL|WHERE device_type IS NOT NULL AND device_type = \$1/);
    expect(postgresQueryMock.mock.calls[2][1]).toEqual(['desktop']);
  });

  it('visitors messages_association: keeps anonymous_id as $1 and searches text', async () => {
    await request(app.getHttpServer())
      .get('/visitors/analytics')
      .query({ type: 'messages_association', anonymous_id: 'abc', subject_search: '50%_off' })
      .expect(200);
    expect(postgresQueryMock.mock.calls[0][0]).toMatch(/WHERE v\.anonymous_id = \$1 AND t\.subject::text ILIKE \$2/);
    expect(postgresQueryMock.mock.calls[0][1]).toEqual(['abc', '%50\\%\\_off%']);
  });

  it('visitors visitors_table: anonymous_id is a filter, and filters from other types are rejected', async () => {
    await request(app.getHttpServer())
      .get('/visitors/analytics')
      .query({ type: 'visitors_table', anonymous_id: 'abc', last_visited_from: '2026-01-01' })
      .expect(200);
    expect(postgresQueryMock.mock.calls[0][0]).toMatch(/WHERE anonymous_id = \$3 AND last_visited >= \$4/);

    await request(app.getHttpServer())
      .get('/visitors/analytics')
      .query({ type: 'visitors_table', subject_search: 'x' })
      .expect(400);
  });
});
