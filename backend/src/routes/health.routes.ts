import { sql } from 'drizzle-orm';
import { Router } from 'express';
import { db } from '../db/client';

export const healthRouter = Router();

healthRouter.get('/', async (req, res) => {
  const result = await db.execute(
    sql`select extversion as pgvector from pg_extension where extname = 'vector'`,
  );
  res.json({
    status: 'ok',
    db: 'ok',
    pgvector: result.rows[0]?.pgvector ?? 'missing',
    // The caller's own IP as Express sees it. Used to verify TRUST_PROXY after deploying.
    clientIp: req.ip,
  });
});
