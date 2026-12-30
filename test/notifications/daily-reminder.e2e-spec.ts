import request from 'supertest';
import { App } from 'supertest/types';
import { ConfigService } from '@nestjs/config';
import { Logger } from '../../src/logger/logger.service';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { PushService } from '../../src/push/push.service';
import { JwtAuthGuard } from '../../src/auth/auth.guard';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PostgresService } from '../../src/database/postgres/postgres.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { NotificationsController } from '../../src/notifications/notifications.controller';

const SUPPORT_USER = { sub: 1, email: 'agent@example.com', type: 'access' };
const NORMAL_USER = { sub: 7, email: 'a@example.com', type: 'access' };

let config: Record<string, string>;

describe('Daily reminder (e2e)', () => {
  let app: INestApplication<App>;
  const query = jest.fn();
  const pushMock = { sendToUsers: jest.fn(async () => undefined), sendToEachUser: jest.fn(async (_items: { user_id: number }[]) => undefined) };

  const start = async (user: Record<string, unknown>, guarded = false) => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [
        NotificationsService,
        { provide: Logger, useValue: { log: jest.fn(), error: jest.fn() } },
        { provide: PostgresService, useValue: { query } },
        { provide: PushService, useValue: pushMock },
        { provide: ConfigService, useValue: { get: (key: string) => config[key] } },
      ],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    if (guarded) app.useGlobalGuards(new JwtAuthGuard({ log: jest.fn(), error: jest.fn() } as unknown as Logger, {} as JwtService, new ConfigService()));
    app.use((req: any, _res: unknown, next: () => void) => {
      req.user = user;
      next();
    });
    await app.init();
  };
  const send = (body: Record<string, unknown>) => request(app.getHttpServer()).post('/notifications').send(body);

  beforeEach(() => {
    config = { SUPPORT_AGENT_EMAIL: 'agent@example.com', CRON_SECRET: 'cron-key' };
    query.mockReset();
    query.mockImplementation(async (sql: string, params?: unknown[]) =>
      sql.includes('INSERT INTO notifications')
        ? (params?.[0] as number[]).map((id) => ({ id: String(100 + id), user_id: String(id) }))
        : [{ id: '1' }, { id: '2' }, { id: '3' }]);
    pushMock.sendToEachUser.mockClear();
  });

  afterEach(async () => {
    await app.close();
  });

  it('-> without user_ids it reaches every user', async () => {
    await start(SUPPORT_USER);
    const res = await send({ type: 'daily_reminder' }).expect(201);
    expect(res.body).toEqual({ created: 3 });
    expect(pushMock.sendToEachUser.mock.calls[0][0].map((item) => item.user_id)).toEqual([1, 2, 3]);
  });

  it('-> with user_ids it reaches only those users', async () => {
    await start(SUPPORT_USER);
    const res = await send({ type: 'daily_reminder', user_ids: [2] }).expect(201);
    expect(res.body).toEqual({ created: 1 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([[null], [[]]])('-> user_ids %j is refused, not read as everyone', async (user_ids) => {
    await start(SUPPORT_USER);
    await send({ type: 'daily_reminder', user_ids }).expect(400);
    expect(query).not.toHaveBeenCalled();
  });

  it('-> a recommendation still needs user_ids', async () => {
    await start(SUPPORT_USER);
    await send({ type: 'deed_recommendation', data: {} }).expect(400);
    expect(query).not.toHaveBeenCalled();
  });

  it('-> only the support account can send', async () => {
    await start(NORMAL_USER);
    await send({ type: 'daily_reminder' }).expect(403);
    expect(query).not.toHaveBeenCalled();
  });

  describe('GET /notifications/daily-reminder (cron)', () => {
    const cron = (authorization?: string) => {
      const call = request(app.getHttpServer()).get('/notifications/daily-reminder');
      return authorization ? call.set('Authorization', authorization) : call;
    };

    it('-> with the secret and no login it reaches every user', async () => {
      await start(NORMAL_USER, true);
      const res = await cron('Bearer cron-key').expect(200);
      expect(res.body).toEqual({ created: 3 });
      expect(pushMock.sendToEachUser.mock.calls[0][0]).toHaveLength(3);
    });

    it.each([[undefined], ['Bearer wrong'], ['cron-key']])('-> authorization %j is refused', async (authorization) => {
      await start(SUPPORT_USER, true);
      await cron(authorization).expect(401);
      expect(query).not.toHaveBeenCalled();
    });

    it.each([['Bearer '], ['Bearer undefined'], [undefined]])('-> refused when the server has no secret (%j)', async (authorization) => {
      delete config.CRON_SECRET;
      await start(SUPPORT_USER, true);
      await cron(authorization).expect(401);
      expect(query).not.toHaveBeenCalled();
    });
  });
});
