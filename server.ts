import 'dotenv/config';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { registerAuthRoutes } from './server/auth.ts';
import './server/db.ts';
import { registerFormsAndEsignRoutes } from './server/formsAndEsign.ts';
import { registerPayrollRoutes } from './server/payroll.ts';
import { registerRecruitingRoutes } from './server/recruiting.ts';
import { registerApiRoutes } from './server/routes.ts';
import { registerScimRoutes } from './server/scim.ts';
import { registerTimeOffAndBenefitsRoutes } from './server/timeOffAndBenefits.ts';

const app = express();
const trustProxyEnv = process.env['TRUST_PROXY']?.trim();
const trustProxySetting: boolean | number | string =
  trustProxyEnv === undefined || trustProxyEnv === ''
    ? 1
    : trustProxyEnv === 'true'
      ? true
      : trustProxyEnv === 'false'
        ? false
        : /^\d+$/.test(trustProxyEnv)
          ? Number(trustProxyEnv)
          : trustProxyEnv;
app.set('trust proxy', trustProxySetting);
app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'jdm-hris', timestamp: new Date().toISOString() });
});

registerAuthRoutes(app);
registerScimRoutes(app);
registerPayrollRoutes(app);
registerFormsAndEsignRoutes(app);
registerRecruitingRoutes(app);
registerTimeOffAndBenefitsRoutes(app);
registerApiRoutes(app);

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`JDM HRIS server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
