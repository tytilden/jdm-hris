import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { sha256Hex } from './crypto.ts';
import { db, generateNextEmployeeNumber, getSetting, writeAuditLog } from './db.ts';
import type { ScimAttributeMapping } from './types.ts';

interface ScimRequest extends Request {
  scimTokenName?: string;
}

function requireScimBearer(req: ScimRequest, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
    res.status(401).json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: '401',
      detail: 'Missing SCIM Bearer token',
    });
    return;
  }
  const rawToken = auth.slice(7).trim();
  const hash = sha256Hex(rawToken);
  const row = db
    .prepare('SELECT id, name, revoked_at FROM scim_tokens WHERE token_hash = ?')
    .get(hash) as { id: string; name: string; revoked_at: string | null } | undefined;

  if (!row || row.revoked_at) {
    res.status(401).json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: '401',
      detail: 'Invalid or revoked SCIM Bearer token',
    });
    return;
  }

  db.prepare('UPDATE scim_tokens SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  req.scimTokenName = row.name;
  next();
}

function formatScimUser(emp: {
  id: string;
  employee_number: string;
  first_name: string;
  last_name: string;
  work_email: string;
  job_title: string | null;
  employment_status: string;
  scim_active: number;
  department_name: string | null;
  cost_center_code: string | null;
  manager_id: string | null;
  created_at: string;
  updated_at: string;
}) {
  return {
    schemas: [
      'urn:ietf:params:scim:schemas:core:2.0:User',
      'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
    ],
    id: emp.id,
    externalId: emp.employee_number,
    userName: emp.work_email,
    name: {
      formatted: `${emp.first_name} ${emp.last_name}`,
      givenName: emp.first_name,
      familyName: emp.last_name,
    },
    displayName: `${emp.first_name} ${emp.last_name}`,
    title: emp.job_title || '',
    active: emp.scim_active === 1 && emp.employment_status !== 'terminated',
    emails: [{ value: emp.work_email, type: 'work', primary: true }],
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': {
      employeeNumber: emp.employee_number,
      department: emp.department_name || '',
      costCenter: emp.cost_center_code || '',
      manager: emp.manager_id ? { value: emp.manager_id } : undefined,
    },
    meta: {
      resourceType: 'User',
      created: emp.created_at,
      lastModified: emp.updated_at,
    },
  };
}

export function registerScimRoutes(app: Express): void {
  app.get('/scim/v2/ServiceProviderConfig', requireScimBearer, (_req, res) => {
    res.setHeader('Content-Type', 'application/scim+json');
    res.json({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [
        {
          type: 'oauthbearertoken',
          name: 'OAuth Bearer Token',
          description: 'Scoped SCIM 2.0 Bearer Token configured in JDM HRIS Admin',
        },
      ],
    });
  });

  app.get('/scim/v2/Schemas', requireScimBearer, (_req, res) => {
    const mappings = getSetting<ScimAttributeMapping[]>('scim_attribute_mappings', []);
    res.setHeader('Content-Type', 'application/scim+json');
    res.json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: 2,
      Resources: [
        { id: 'urn:ietf:params:scim:schemas:core:2.0:User', name: 'User' },
        { id: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', name: 'EnterpriseUser', mappings },
      ],
    });
  });

  app.get('/scim/v2/Users', requireScimBearer, (req, res) => {
    const startIndex = Math.max(1, Number(req.query['startIndex'] || 1));
    const count = Math.min(200, Math.max(1, Number(req.query['count'] || 50)));
    const filter = typeof req.query['filter'] === 'string' ? req.query['filter'].trim() : '';

    let whereClause = '';
    const params: unknown[] = [];

    if (filter) {
      const userNameMatch = /^userName\s+eq\s+"([^"]+)"$/i.exec(filter);
      const extMatch = /^externalId\s+eq\s+"([^"]+)"$/i.exec(filter);
      if (userNameMatch) {
        whereClause = 'WHERE LOWER(e.work_email) = LOWER(?)';
        params.push(userNameMatch[1]);
      } else if (extMatch) {
        whereClause = 'WHERE e.employee_number = ?';
        params.push(extMatch[1]);
      }
    }

    const totalRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM employees e ${whereClause}`)
      .get(...params) as { cnt: number };

    const rows = db
      .prepare(
        `SELECT e.*, d.name AS department_name, c.code AS cost_center_code
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers c ON c.id = e.cost_center_id
         ${whereClause}
         ORDER BY e.created_at ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, count, startIndex - 1) as Array<Parameters<typeof formatScimUser>[0]>;

    res.setHeader('Content-Type', 'application/scim+json');
    res.json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: totalRow.cnt,
      startIndex,
      itemsPerPage: rows.length,
      Resources: rows.map(formatScimUser),
    });
  });

  app.get('/scim/v2/Users/:id', requireScimBearer, (req, res) => {
    const row = db
      .prepare(
        `SELECT e.*, d.name AS department_name, c.code AS cost_center_code
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers c ON c.id = e.cost_center_id
         WHERE e.id = ?`,
      )
      .get(req.params['id']) as Parameters<typeof formatScimUser>[0] | undefined;

    if (!row) {
      res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '404', detail: 'User not found' });
      return;
    }
    res.setHeader('Content-Type', 'application/scim+json');
    res.json(formatScimUser(row));
  });

  app.post('/scim/v2/Users', requireScimBearer, (req: ScimRequest, res) => {
    const body = req.body as {
      userName?: string;
      externalId?: string;
      active?: boolean;
      title?: string;
      name?: { givenName?: string; familyName?: string };
      emails?: Array<{ value?: string; primary?: boolean }>;
    };
    const email = (body.userName || body.emails?.[0]?.value || '').trim().toLowerCase();
    const firstName = (body.name?.givenName || 'Employee').trim();
    const lastName = (body.name?.familyName || 'Record').trim();
    if (!email || !email.includes('@')) {
      res.status(400).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '400', detail: 'Valid userName email required' });
      return;
    }

    const existing = db.prepare('SELECT id FROM employees WHERE LOWER(work_email) = ?').get(email);
    if (existing) {
      res.status(409).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '409', detail: 'User already exists' });
      return;
    }

    const now = new Date().toISOString();
    const id = `emp_${crypto.randomBytes(8).toString('hex')}`;
    const empNumber = body.externalId?.trim() || generateNextEmployeeNumber();
    const active = body.active !== false ? 1 : 0;

    db.prepare(
      `INSERT INTO employees (id, employee_number, first_name, last_name, work_email, job_title, employment_status, scim_active, hire_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, empNumber, firstName, lastName, email, body.title || null, active ? 'active' : 'inactive', active, now.slice(0, 10), now, now);

    writeAuditLog({
      actorEmail: `scim:${req.scimTokenName || 'token'}`,
      actorRole: 'SCIM 2.0 Client',
      action: 'SCIM_USER_CREATED',
      resourceType: 'employee',
      resourceId: id,
      ipAddress: req.ip,
      details: { work_email: email, employee_number: empNumber },
    });

    const created = db
      .prepare(
        `SELECT e.*, d.name AS department_name, c.code AS cost_center_code
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers c ON c.id = e.cost_center_id
         WHERE e.id = ?`,
      )
      .get(id) as Parameters<typeof formatScimUser>[0];

    res.status(201).setHeader('Content-Type', 'application/scim+json');
    res.json(formatScimUser(created));
  });

  app.patch('/scim/v2/Users/:id', requireScimBearer, (req: ScimRequest, res) => {
    const id = req.params['id'];
    const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as
      | { id: string; first_name: string; last_name: string; job_title: string | null; scim_active: number; employment_status: string }
      | undefined;
    if (!emp) {
      res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '404', detail: 'User not found' });
      return;
    }

    const body = req.body as {
      Operations?: Array<{ op?: string; path?: string; value?: unknown }>;
    };
    let nextActive = emp.scim_active;
    let nextStatus = emp.employment_status;
    let nextTitle = emp.job_title;
    let nextFirst = emp.first_name;
    let nextLast = emp.last_name;

    for (const op of body.Operations || []) {
      const path = (op.path || '').toLowerCase();
      if (path === 'active' && typeof op.value === 'boolean') {
        nextActive = op.value ? 1 : 0;
        nextStatus = op.value ? 'active' : 'inactive';
      } else if (!path && typeof op.value === 'object' && op.value !== null) {
        const valObj = op.value as Record<string, unknown>;
        if (typeof valObj['active'] === 'boolean') {
          nextActive = valObj['active'] ? 1 : 0;
          nextStatus = valObj['active'] ? 'active' : 'inactive';
        }
        if (typeof valObj['title'] === 'string') nextTitle = valObj['title'];
      } else if (path === 'title' && typeof op.value === 'string') {
        nextTitle = op.value;
      } else if (path === 'name.givenname' && typeof op.value === 'string') {
        nextFirst = op.value;
      } else if (path === 'name.familyname' && typeof op.value === 'string') {
        nextLast = op.value;
      }
    }

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE employees SET first_name = ?, last_name = ?, job_title = ?, scim_active = ?, employment_status = ?, updated_at = ? WHERE id = ?',
    ).run(nextFirst, nextLast, nextTitle, nextActive, nextStatus, now, id);

    writeAuditLog({
      actorEmail: `scim:${req.scimTokenName || 'token'}`,
      actorRole: 'SCIM 2.0 Client',
      action: 'SCIM_USER_PATCHED',
      resourceType: 'employee',
      resourceId: id,
      ipAddress: req.ip,
      details: { scim_active: nextActive, employment_status: nextStatus },
    });

    const updated = db
      .prepare(
        `SELECT e.*, d.name AS department_name, c.code AS cost_center_code
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers c ON c.id = e.cost_center_id
         WHERE e.id = ?`,
      )
      .get(id) as Parameters<typeof formatScimUser>[0];

    res.setHeader('Content-Type', 'application/scim+json');
    res.json(formatScimUser(updated));
  });

  app.delete('/scim/v2/Users/:id', requireScimBearer, (req: ScimRequest, res) => {
    const id = req.params['id'];
    const now = new Date().toISOString();
    const info = db
      .prepare("UPDATE employees SET scim_active = 0, employment_status = 'terminated', termination_date = ?, updated_at = ? WHERE id = ?")
      .run(now.slice(0, 10), now, id);
    if (info.changes === 0) {
      res.status(404).json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '404', detail: 'User not found' });
      return;
    }
    writeAuditLog({
      actorEmail: `scim:${req.scimTokenName || 'token'}`,
      actorRole: 'SCIM 2.0 Client',
      action: 'SCIM_USER_DEACTIVATED',
      resourceType: 'employee',
      resourceId: id,
      ipAddress: req.ip,
    });
    res.status(204).send();
  });

  app.get('/scim/v2/Groups', requireScimBearer, (_req, res) => {
    const depts = db.prepare('SELECT id, code, name, created_at FROM departments WHERE active = 1').all() as Array<{
      id: string;
      code: string;
      name: string;
      created_at: string;
    }>;

    const resources = depts.map((d) => {
      const members = db
        .prepare("SELECT id, first_name, last_name FROM employees WHERE department_id = ? AND employment_status != 'terminated'")
        .all(d.id) as Array<{ id: string; first_name: string; last_name: string }>;
      return {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
        id: d.id,
        externalId: d.code,
        displayName: d.name,
        members: members.map((m) => ({ value: m.id, display: `${m.first_name} ${m.last_name}` })),
        meta: { resourceType: 'Group', created: d.created_at },
      };
    });

    res.setHeader('Content-Type', 'application/scim+json');
    res.json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: resources.length,
      startIndex: 1,
      itemsPerPage: resources.length,
      Resources: resources,
    });
  });
}
