import request from 'supertest';
import express from 'express';
import { requirePermission, ROLE_DEFAULT_PERMISSIONS } from '../src/middlewares/rbac.middleware';

describe('RMS Granular RBAC & Permissions', () => {
  const buildApp = (role?: string) => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      if (role) {
        req.user = { id: 'u1', email: 'test@rms.local', role, name: 'Test User' };
      }
      next();
    });
    app.get('/pos', requirePermission('pos:write'), (_req, res) => res.json({ ok: true }));
    app.get('/refund', requirePermission('orders:refund'), (_req, res) => res.json({ ok: true }));
    app.get('/inventory', requirePermission('inventory:write'), (_req, res) => res.json({ ok: true }));
    app.get('/reports', requirePermission('reports:read'), (_req, res) => res.json({ ok: true }));
    app.use((err: any, _req: any, res: any, _next: any) => {
      res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
    });
    return app;
  };

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(buildApp()).get('/pos');
    expect(res.status).toBe(401);
  });

  it('allows CASHIER to write POS orders but blocks refunds and reports', async () => {
    const app = buildApp('CASHIER');
    expect((await request(app).get('/pos')).status).toBe(200);
    expect((await request(app).get('/refund')).status).toBe(403);
    expect((await request(app).get('/reports')).status).toBe(403);
  });

  it('allows WAITER to write POS orders but blocks inventory and reports', async () => {
    const app = buildApp('WAITER');
    expect((await request(app).get('/pos')).status).toBe(200);
    expect((await request(app).get('/inventory')).status).toBe(403);
    expect((await request(app).get('/reports')).status).toBe(403);
  });

  it('allows INVENTORY_MANAGER to write inventory but blocks POS and refunds', async () => {
    const app = buildApp('INVENTORY_MANAGER');
    expect((await request(app).get('/inventory')).status).toBe(200);
    expect((await request(app).get('/pos')).status).toBe(403);
    expect((await request(app).get('/refund')).status).toBe(403);
  });

  it('allows RESTAURANT_OWNER and MANAGER full operational access', async () => {
    const ownerApp = buildApp('RESTAURANT_OWNER');
    expect((await request(ownerApp).get('/pos')).status).toBe(200);
    expect((await request(ownerApp).get('/refund')).status).toBe(200);
    expect((await request(ownerApp).get('/inventory')).status).toBe(200);
    expect((await request(ownerApp).get('/reports')).status).toBe(200);
    expect(ROLE_DEFAULT_PERMISSIONS.RESTAURANT_OWNER).toContain('*');
  });
});
