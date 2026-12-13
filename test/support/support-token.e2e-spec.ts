import request from 'supertest';
import { App } from 'supertest/types';
import { ConfigService } from '@nestjs/config';
import { Logger } from '../../src/logger/logger.service';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { SupportService } from '../../src/support/support.service';
import { SupportController } from '../../src/support/support.controller';

const FAKE_KEY = 'appId.keyId:secret';

async function createTestApp(user: Record<string, unknown>, config: Record<string, string | undefined>): Promise<INestApplication<App>> {
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn(), verbose: jest.fn() };
  const moduleFixture: TestingModule = await Test.createTestingModule({
    controllers: [SupportController],
    providers: [
      SupportService,
      { provide: Logger, useValue: logger },
      { provide: ConfigService, useValue: { get: (key: string) => config[key] } },
    ],
  }).compile();
  const app = moduleFixture.createNestApplication();
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = user;
    next();
  });
  await app.init();
  return app;
}

const capabilityOf = (body: any) => JSON.parse(body.token_request.capability);

describe('SupportController (e2e) - GET /support/token', () => {
  let app: INestApplication<App>;

  afterEach(async () => {
    await app.close();
  });

  it('-> user token is limited to own chat channel and publish-only inbox', async () => {
    app = await createTestApp({ sub: 7, email: 'a@example.com', type: 'access' }, { ABLY_API_KEY: FAKE_KEY, SUPPORT_AGENT_EMAIL: 'agent@example.com' });
    const res = await request(app.getHttpServer()).get('/support/token').expect(200);
    expect(res.body.role).toBe('user');
    expect(res.body.token_request.clientId).toBe('user:7');
    expect(capabilityOf(res.body)).toEqual({
      'support:chat:7': ['history', 'publish', 'subscribe'],
      'support:inbox': ['publish'],
    });
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  it('-> support agent (matched case-insensitively) gets the whole support namespace', async () => {
    app = await createTestApp({ sub: 1, email: 'Agent@Example.com', type: 'access' }, { ABLY_API_KEY: FAKE_KEY, SUPPORT_AGENT_EMAIL: 'agent@example.com' });
    const res = await request(app.getHttpServer()).get('/support/token').expect(200);
    expect(res.body.role).toBe('support');
    expect(res.body.token_request.clientId).toBe('support');
    expect(capabilityOf(res.body)).toEqual({ 'support:*': ['history', 'publish', 'subscribe'] });
  });

  it('-> a user is never support when SUPPORT_AGENT_EMAIL is unset', async () => {
    app = await createTestApp({ sub: 2, email: 'agent@example.com', type: 'access' }, { ABLY_API_KEY: FAKE_KEY });
    const res = await request(app.getHttpServer()).get('/support/token').expect(200);
    expect(res.body.role).toBe('user');
  });

  it('-> 401 for a non-access token', async () => {
    app = await createTestApp({ sub: 7, email: 'a@example.com', type: 'refresh' }, { ABLY_API_KEY: FAKE_KEY });
    await request(app.getHttpServer()).get('/support/token').expect(401);
  });

  it('-> 503 when ABLY_API_KEY is missing', async () => {
    app = await createTestApp({ sub: 7, email: 'a@example.com', type: 'access' }, {});
    await request(app.getHttpServer()).get('/support/token').expect(503);
  });
});
