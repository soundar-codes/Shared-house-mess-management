const request = require('supertest');
const app = require('../src/app');
const db = require('../src/utils/db');

describe('Auth Cookie, Caching & Stale Cookie Override Prevention', () => {
  let validCookiePair = '';

  afterAll(async () => {
    await db.pool.end();
  });

  test('POST /api/v1/auth/login sets host-only HttpOnly SameSite=Lax cookie and disables caching', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ userId: 'Soundar', password: 'TestSoundar#2026' });

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['pragma']).toBe('no-cache');

    const setCookie = (res.headers['set-cookie'] || []).find(c => c.startsWith('session_token='));
    expect(setCookie).toBeDefined();
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).not.toMatch(/Domain=/i);
    expect(setCookie).not.toMatch(/Partitioned/i);

    validCookiePair = setCookie.split(';')[0];
  });

  test('GET /api/v1/auth/me ignores stale session_token cookie when a valid newly issued cookie is present and disables caching', async () => {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', `session_token=stale_invalid_token_123; ${validCookiePair}`);

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe('user_soundar');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['pragma']).toBe('no-cache');
  });

  test('POST /api/v1/auth/logout revokes session and disables caching', async () => {
    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', validCookiePair);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');

    const meAfter = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', validCookiePair);
    expect(meAfter.status).toBe(401);
  });
});
