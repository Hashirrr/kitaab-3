import request from 'supertest';
import { App } from 'supertest/types';
import { ConfigService } from '@nestjs/config';
import { Logger } from '../../src/logger/logger.service';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { SupportService } from '../../src/support/support.service';
import { PostgresService } from '../../src/database/postgres/postgres.service';
import { SupportController } from '../../src/support/support.controller';
import { NotificationsService } from '../../src/notifications/notifications.service';

const publishMock = jest.fn(async () => undefined);
const channelsGetMock = jest.fn((_name: string) => ({ publish: publishMock }));
const notificationsMock = { notifySupportReply: jest.fn(async () => undefined), clearSupportMessages: jest.fn(async () => undefined) };

jest.mock('ably', () => ({
  Rest: jest.fn().mockImplementation(() => ({
    auth: { createTokenRequest: jest.fn(async (params: Record<string, unknown>) => ({ ...params, mac: 'mac' })) },
    channels: { get: (name: string) => channelsGetMock(name) },
  })),
}));

const SUPPORT_USER = { sub: 1, email: 'Agent@Example.com', type: 'access' };
const NORMAL_USER = { sub: 7, email: 'a@example.com', type: 'access' };

async function createTestApp(user: Record<string, unknown>, config: Record<string, string | undefined>, query: jest.Mock): Promise<INestApplication<App>> {
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn(), verbose: jest.fn() };
  const moduleFixture: TestingModule = await Test.createTestingModule({
    controllers: [SupportController],
    providers: [
      SupportService,
      { provide: Logger, useValue: logger },
      { provide: PostgresService, useValue: { query } },
      { provide: NotificationsService, useValue: notificationsMock },
      { provide: ConfigService, useValue: { get: (key: string) => config[key] } },
    ],
  }).compile();
  const app = moduleFixture.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = user;
    next();
  });
  await app.init();
  return app;
}

const CONFIG = { ABLY_API_KEY: 'appId.keyId:secret', SUPPORT_AGENT_EMAIL: 'agent@example.com' };
const row = (overrides: Record<string, unknown> = {}) => ({
  support_message_id: '5',
  sender_type: false,
  message: 'hello',
  created_at: new Date('2026-12-13T10:00:00.000Z'),
  ...overrides,
});

describe('SupportController (e2e)', () => {
  let app: INestApplication<App>;
  const query = jest.fn();

  beforeEach(() => {
    query.mockReset();
    publishMock.mockClear();
    channelsGetMock.mockClear();
    notificationsMock.notifySupportReply.mockClear();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /support/token', () => {
    it('-> user token can only subscribe to their own chat channel', async () => {
      app = await createTestApp(NORMAL_USER, CONFIG, query);
      const res = await request(app.getHttpServer()).get('/support/token').expect(200);
      expect(res.body.role).toBe('user');
      expect(res.body.token_request.clientId).toBe('user:7');
      expect(JSON.parse(res.body.token_request.capability)).toEqual({ 'support:chat:7': ['subscribe'] });
    });

    it('-> support agent (case-insensitive match) can subscribe to all support channels', async () => {
      app = await createTestApp(SUPPORT_USER, CONFIG, query);
      const res = await request(app.getHttpServer()).get('/support/token').expect(200);
      expect(res.body.role).toBe('support');
      expect(JSON.parse(res.body.token_request.capability)).toEqual({ 'support:*': ['subscribe'] });
    });

    it('-> nobody is support when SUPPORT_AGENT_EMAIL is unset', async () => {
      app = await createTestApp({ ...NORMAL_USER, email: 'agent@example.com' }, { ABLY_API_KEY: CONFIG.ABLY_API_KEY }, query);
      const res = await request(app.getHttpServer()).get('/support/token').expect(200);
      expect(res.body.role).toBe('user');
    });

    it('-> 401 for a non-access token', async () => {
      app = await createTestApp({ ...NORMAL_USER, type: 'refresh' }, CONFIG, query);
      await request(app.getHttpServer()).get('/support/token').expect(401);
    });

    it('-> 503 when ABLY_API_KEY is missing', async () => {
      app = await createTestApp(NORMAL_USER, {}, query);
      await request(app.getHttpServer()).get('/support/token').expect(503);
    });
  });

  describe('POST /support/messages', () => {
    it('-> saves the message as a user message and publishes it to chat and inbox', async () => {
      query.mockResolvedValueOnce([row()]);
      app = await createTestApp(NORMAL_USER, CONFIG, query);
      const res = await request(app.getHttpServer()).post('/support/messages').send({ message: '  hello  ' }).expect(201);
      expect(res.body).toEqual({ id: '5', text: 'hello', ts: Date.parse('2026-12-13T10:00:00.000Z'), from_support: false });
      expect(query.mock.calls[0][1]).toEqual([7, 'hello']);
      expect(channelsGetMock).toHaveBeenCalledWith('support:chat:7');
      expect(channelsGetMock).toHaveBeenCalledWith('support:inbox');
      expect(publishMock).toHaveBeenCalledWith('message', expect.objectContaining({ id: '5', text: 'hello' }));
    });

    it('-> still 201 when publishing to Ably fails (message is already saved)', async () => {
      query.mockResolvedValueOnce([row()]);
      publishMock.mockRejectedValueOnce(new Error('ably down'));
      app = await createTestApp(NORMAL_USER, CONFIG, query);
      await request(app.getHttpServer()).post('/support/messages').send({ message: 'hello' }).expect(201);
    });

    it('-> 400 for empty, missing, too long or extra fields', async () => {
      app = await createTestApp(NORMAL_USER, CONFIG, query);
      await request(app.getHttpServer()).post('/support/messages').send({ message: '   ' }).expect(400);
      await request(app.getHttpServer()).post('/support/messages').send({}).expect(400);
      await request(app.getHttpServer()).post('/support/messages').send({ message: 'x'.repeat(2001) }).expect(400);
      await request(app.getHttpServer()).post('/support/messages').send({ message: 'hi', user_id: 1 }).expect(400);
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe('GET /support/messages', () => {
    it('-> returns only the caller thread mapped to the API shape', async () => {
      query.mockResolvedValueOnce([row(), row({ support_message_id: '6', sender_type: true, message: 'hi back' })]);
      app = await createTestApp(NORMAL_USER, CONFIG, query);
      const res = await request(app.getHttpServer()).get('/support/messages').expect(200);
      expect(res.body.map((m: any) => [m.id, m.from_support])).toEqual([['5', false], ['6', true]]);
      expect(query.mock.calls[0][1][0]).toBe(7);
    });
  });

  describe('support agent endpoints', () => {
    it('-> 403 for a normal user on conversations, thread and reply', async () => {
      app = await createTestApp(NORMAL_USER, CONFIG, query);
      await request(app.getHttpServer()).get('/support/conversations').expect(403);
      await request(app.getHttpServer()).get('/support/conversations/7/messages').expect(403);
      await request(app.getHttpServer()).post('/support/conversations/7/messages').send({ message: 'hi' }).expect(403);
      expect(query).not.toHaveBeenCalled();
    });

    it('-> lists conversations for the support agent', async () => {
      query.mockResolvedValueOnce([{ user_id: 7, sender_type: false, message: 'help', created_at: new Date('2026-12-13T10:00:00.000Z') }]);
      app = await createTestApp(SUPPORT_USER, CONFIG, query);
      const res = await request(app.getHttpServer()).get('/support/conversations').expect(200);
      expect(res.body).toEqual([{ user_id: 7, last_text: 'help', last_ts: Date.parse('2026-12-13T10:00:00.000Z'), last_from_support: false }]);
    });

    it('-> reads any user thread', async () => {
      query.mockResolvedValueOnce([row()]);
      app = await createTestApp(SUPPORT_USER, CONFIG, query);
      await request(app.getHttpServer()).get('/support/conversations/7/messages').expect(200);
      expect(query.mock.calls[0][1][0]).toBe(7);
    });

    it('-> reply is saved as support and published as "reply"', async () => {
      query.mockResolvedValueOnce([row({ sender_type: true, message: 'on it' })]);
      app = await createTestApp(SUPPORT_USER, CONFIG, query);
      const res = await request(app.getHttpServer()).post('/support/conversations/7/messages').send({ message: 'on it' }).expect(201);
      expect(res.body.from_support).toBe(true);
      expect(query.mock.calls[0][1]).toEqual([7, 'on it']);
      expect(publishMock).toHaveBeenCalledWith('reply', expect.objectContaining({ text: 'on it' }));
      expect(channelsGetMock).toHaveBeenCalledWith('support:chat:7');
      expect(notificationsMock.notifySupportReply).toHaveBeenCalledWith(7, '5', 'on it', expect.anything());
    });

    it('-> reply to an unknown user is 404', async () => {
      query.mockResolvedValueOnce([]);
      app = await createTestApp(SUPPORT_USER, CONFIG, query);
      await request(app.getHttpServer()).post('/support/conversations/999/messages').send({ message: 'hi' }).expect(404);
      expect(publishMock).not.toHaveBeenCalled();
      expect(notificationsMock.notifySupportReply).not.toHaveBeenCalled();
    });

    it('-> 400 for a non-numeric user id', async () => {
      app = await createTestApp(SUPPORT_USER, CONFIG, query);
      await request(app.getHttpServer()).get('/support/conversations/abc/messages').expect(400);
    });
  });
});
