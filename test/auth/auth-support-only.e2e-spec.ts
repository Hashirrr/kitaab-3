import request from 'supertest';
import { App } from 'supertest/types';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '../../src/app/app.module';
import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '../../src/logger/logger.service';
import { JwtAuthGuard } from '../../src/auth/auth.guard';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { RedisService } from '../../src/database/redis/redis.service';
import { PostgresService } from '../../src/database/postgres/postgres.service';

const ROUTES = [
  '/deeds/analytics?type=deeds_table',
  '/users/analytics?type=users_table',
  '/visitors/analytics?type=visitor_emails_table',
];

describe('Support-only routes (e2e)', () => {
  let app: INestApplication<App>;
  let config: Record<string, string>;
  const postgresQueryMock = jest.fn();
  const jwtVerifyAsyncMock = jest.fn();

  const signedInAs = (email: string) =>
    jwtVerifyAsyncMock.mockResolvedValue({ sub: 1, email, type: 'access', email_verified: true });

  const get = (route: string) =>
    request(app.getHttpServer()).get(route).set('Authorization', 'Bearer token');

  beforeEach(async () => {
    postgresQueryMock.mockReset().mockResolvedValue([]);
    jwtVerifyAsyncMock.mockReset();
    config = { JWT_PUBLIC_KEY: 'test-public', SUPPORT_AGENT_EMAIL: 'agent@example.com' };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PostgresService)
      .useValue({ query: postgresQueryMock, ping: jest.fn() })
      .overrideProvider(RedisService)
      .useValue({ set: jest.fn(), get: jest.fn(), del: jest.fn(), ping: jest.fn() })
      .overrideProvider(JwtService)
      .useValue({ signAsync: jest.fn(), verifyAsync: jwtVerifyAsyncMock })
      .overrideProvider(ConfigService)
      .useValue({ get: (key: string) => config[key] })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalGuards(new JwtAuthGuard(app.get(Logger), app.get(JwtService), app.get(ConfigService)));
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it.each(ROUTES)('GET %s -> 403 for any other account, before anything is read', async (route) => {
    signedInAs('someone@example.com');
    await get(route).expect(403);
    expect(postgresQueryMock).not.toHaveBeenCalled();
  });

  it.each(ROUTES)('GET %s -> 200 for the support account', async (route) => {
    signedInAs('Agent@Example.com');
    await get(route).expect(200);
  });

  it('-> 403 however the path is written', async () => {
    signedInAs('someone@example.com');
    await get('/visitors/analytics/?type=visitor_emails_table').expect(403);
    await get('/Visitors/Analytics?type=visitor_emails_table').expect(403);
    expect(postgresQueryMock).not.toHaveBeenCalled();
  });

  it('-> 403 for everybody when SUPPORT_AGENT_EMAIL is unset', async () => {
    delete config.SUPPORT_AGENT_EMAIL;
    signedInAs('agent@example.com');
    await get(ROUTES[2]).expect(403);
  });

  it('-> 401 without a token', async () => {
    await request(app.getHttpServer()).get(ROUTES[2]).expect(401);
  });

  it('leaves the other routes open to every account', async () => {
    signedInAs('someone@example.com');
    postgresQueryMock.mockResolvedValueOnce([{ deed_id: 5 }]);
    await get('/deeds/hasanaat/items').expect(200);
  });
});
