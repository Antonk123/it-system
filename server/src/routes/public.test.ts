import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { existsSync, rmSync } from 'fs';

/**
 * Integration tests for server/src/routes/public.ts — the ONLY unauthenticated
 * API surface in IT-Ticket (public ticket-submission form). Audit finding
 * M25: this route had 7.4% coverage and no test file.
 *
 * Coverage:
 *  1. POST /tickets — happy path (ticket + contact), validation, and the
 *     persistent Idempotency-Key store (same key → same ticket, no duplicate row;
 *     different keys → two tickets; TTL expiry → a fresh ticket after 24 hours).
 *  2. Rate limiting — publicWriteRateLimiter (30/min) guards POST /tickets.
 *  3. CSRF exemption — /api/public/* is listed in app.ts's
 *     csrfExemptPrefixes; mutating calls with NO x-csrf-token header must
 *     still succeed (this is asserted implicitly by every test above, which
 *     never sets that header, and explicitly in its own describe block below).
 *
 * Bootstrap ordering follows the repo pattern (see contacts.test.ts /
 * auth.test.ts): vi.hoisted() sets a UNIQUE DB_PATH + 32+ char secrets BEFORE
 * any import pulls in db/connection.ts (a module-level singleton).
 */

const { DB_PATH } = vi.hoisted(() => {
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  const dbPath = join(tmpdir(), `itticket-public-test-${process.pid}-${Date.now()}.sqlite`);
  process.env.UPLOAD_DIR = dbPath + '-uploads';
  process.env.DB_PATH = dbPath;
  process.env.NODE_ENV = 'test';
  process.env.CSRF_SECRET = 'test-csrf-secret-public-0123456789abcdef0123456789abcdef';
  process.env.JWT_SECRET = 'test-jwt-secret-public-0123456789abcdef0123456789abcdef';
  return { DB_PATH: dbPath };
});

vi.mock('../lib/webhookDispatcher.js', () => ({ dispatchWebhook: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/ticketNotifications.js', () => ({
  notifyStaffOfNewTicket: vi.fn().mockResolvedValue(undefined),
  notifyAgentOfCustomerReply: vi.fn().mockResolvedValue(undefined),
}));

import request from 'supertest';
import { dispatchWebhook } from '../lib/webhookDispatcher.js';
import { notifyStaffOfNewTicket } from '../lib/ticketNotifications.js';
import { submitPublicTicket } from './public.js';
import { initializeDatabase, db, closeDatabase } from '../db/connection.js';
import { createApp } from '../app.js';

let app: ReturnType<typeof createApp>;

// A fresh, unique source IP per call. With `trust proxy = 1` (app.ts), req.ip
// is taken from X-Forwarded-For, so this isolates each functional-test request
// into its own rate-limit bucket — the suite stays deterministic regardless of
// test count/order (same pattern as auth.test.ts).
let ipCounter = 0;
function freshIp(): string {
  ipCounter += 1;
  return `203.0.113.${(ipCounter % 250) + 1}`; // TEST-NET-3
}

function validTicketBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Testina Testsson',
    email: `contact-${randomUUID()}@publictest.local`,
    title: `Skrivaren fungerar inte ${randomUUID()}`,
    description: 'Skrivaren på plan 2 ger felkod E04 vid utskrift.',
    ...overrides,
  };
}

function submitDirect(body: Record<string, unknown>, supportIdentity?: { name: string; email: string; issuer: string; subject: string }) {
  const result: { status: number; body: { ticketId?: string } } = { status: 200, body: {} };
  const response = {
    locals: { ticketSubmission: { files: [] }, supportIdentity },
    status(code: number) { result.status = code; return this; },
    json(payload: { ticketId?: string }) { result.body = payload; return this; },
  } as unknown as Parameters<typeof submitPublicTicket>[1];
  submitPublicTicket({ body } as unknown as Parameters<typeof submitPublicTicket>[0], response);
  return result;
}

beforeAll(() => {
  initializeDatabase();
  app = createApp();
});

afterAll(() => {
  rmSync(DB_PATH + '-uploads', { recursive: true, force: true });
  try { closeDatabase(); } catch { /* ignore */ }
  for (const suffix of ['', '-wal', '-shm']) {
    const f = DB_PATH + suffix;
    if (existsSync(f)) { try { rmSync(f); } catch { /* ignore */ } }
  }
});

// Guard against any fake-timer test leaking into the next one.
afterEach(() => {
  vi.useRealTimers();
});

// ───────────────────────────────────────────────────────────────────────────
// 1. POST /api/public/tickets — happy path + validation
// ───────────────────────────────────────────────────────────────────────────
describe('POST /api/public/tickets', () => {
  it('direct handler records creation, then dispatches one created webhook and staff notification', () => {
    vi.mocked(dispatchWebhook).mockClear();
    vi.mocked(notifyStaffOfNewTicket).mockClear();
    const body = validTicketBody();
    const res = submitDirect(body);
    expect(res.status).toBe(201);
    expect(db.prepare('SELECT field_name, old_value, new_value, user_id, changed_at FROM ticket_history WHERE ticket_id=?').get(res.body.ticketId))
      .toMatchObject({ field_name: 'created', old_value: null, new_value: 'public', user_id: null, changed_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
    expect(dispatchWebhook).toHaveBeenCalledExactlyOnceWith('ticket.created', {
      id: res.body.ticketId, title: body.title, status: 'open', priority: 'medium',
    });
    expect(notifyStaffOfNewTicket).toHaveBeenCalledExactlyOnceWith(res.body.ticketId, body.title, body.description);
  });

  it('direct handler rolls back ticket creation when history insertion fails', () => {
    const body = validTicketBody();
    const original = db.prepare.bind(db);
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes('INSERT INTO ticket_history')) return { run: () => { throw new Error('history unavailable'); } };
      return original(sql);
    }) as typeof db.prepare);
    let response;
    try { response = submitDirect(body); }
    finally { spy.mockRestore(); }
    expect(response.status).toBe(500);
    expect(db.prepare('SELECT id FROM tickets WHERE title=?').get(body.title)).toBeUndefined();
    expect(db.prepare('SELECT id FROM contacts WHERE email=?').get(body.email)).toBeUndefined();
  });

  it('direct handler records portal creation through the same submission path', () => {
    vi.mocked(dispatchWebhook).mockClear();
    vi.mocked(notifyStaffOfNewTicket).mockClear();
    const body = validTicketBody({ name: 'Ignored', email: 'ignored@example.test' });
    const res = submitDirect(body, { name: 'Portal User', email: `portal-${randomUUID()}@example.test`, issuer: 'test-issuer', subject: randomUUID() });
    expect(res.status).toBe(201);
    expect(db.prepare('SELECT new_value FROM ticket_history WHERE ticket_id=?').pluck().get(res.body.ticketId)).toBe('navet');
    expect(dispatchWebhook).toHaveBeenCalledExactlyOnceWith('ticket.created', {
      id: res.body.ticketId, title: body.title, status: 'open', priority: 'medium',
    });
    expect(notifyStaffOfNewTicket).toHaveBeenCalledExactlyOnceWith(res.body.ticketId, body.title, body.description);
  });

  it('creates a ticket and a new contact when the email is unseen → 201', async () => {
    const body = validTicketBody();
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(body);

    expect(res.status).toBe(201);
    expect(res.body.ticketId).toBeDefined();
    expect(res.body.message).toBe('Ticket submitted successfully');

    const ticket = db.prepare('SELECT id, title, description, status, priority FROM tickets WHERE id = ?')
      .get(res.body.ticketId) as { id: string; title: string; description: string; status: string; priority: string } | undefined;
    expect(ticket).toBeDefined();
    expect(ticket!.title).toBe(body.title);
    expect(ticket!.description).toBe(body.description);
    expect(ticket!.status).toBe('open');
    expect(ticket!.priority).toBe('medium'); // default when no priority sent

    const contact = db.prepare('SELECT id, name FROM contacts WHERE email = ?').get(body.email) as { id: string; name: string } | undefined;
    expect(contact).toBeDefined();
    expect(contact!.name).toBe(body.name);
  });

  it('reuses an existing contact when the email already exists (no duplicate contact row)', async () => {
    const email = `repeat-${randomUUID()}@publictest.local`;

    const first = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ email, name: 'Först Sson' }));
    expect(first.status).toBe(201);

    const second = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ email, name: 'Andra Gången' }));
    expect(second.status).toBe(201);
    expect(second.body.ticketId).not.toBe(first.body.ticketId);

    const contacts = db.prepare('SELECT id FROM contacts WHERE email = ?').all(email) as { id: string }[];
    expect(contacts).toHaveLength(1);

    const tickets = db.prepare('SELECT requester_id FROM tickets WHERE id IN (?, ?)').all(first.body.ticketId, second.body.ticketId) as { requester_id: string }[];
    expect(tickets).toHaveLength(2);
    expect(tickets[0].requester_id).toBe(contacts[0].id);
    expect(tickets[1].requester_id).toBe(contacts[0].id);
  });

  it('accepts customFields in place of a description → 201, composes the description from them', async () => {
    const body = validTicketBody({
      description: undefined,
      customFields: [
        { fieldName: 'room', fieldLabel: 'Rum', fieldValue: 'B204' },
        { fieldName: 'urgent', fieldLabel: 'Brådskande', fieldValue: 'Ja' },
      ],
    });
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(body);

    expect(res.status).toBe(201);
    const ticket = db.prepare('SELECT description FROM tickets WHERE id = ?').get(res.body.ticketId) as { description: string };
    expect(ticket.description).toContain('Rum');
    expect(ticket.description).toContain('B204');

    const fieldRows = db.prepare('SELECT field_label, field_value FROM ticket_field_values WHERE ticket_id = ?').all(res.body.ticketId) as { field_label: string; field_value: string }[];
    expect(fieldRows).toHaveLength(2);
  });

  it('accepts an attachment without a description or custom fields → 201', async () => {
    const body = validTicketBody({ description: '' });
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .field('payload', JSON.stringify(body))
      .attach('attachment-0', Buffer.from('%PDF-1.4 test document'), { filename: 'fel.pdf', contentType: 'application/pdf' });

    expect(res.status).toBe(201);
    const ticket = db.prepare('SELECT description FROM tickets WHERE id = ?').get(res.body.ticketId) as { description: string } | undefined;
    expect(ticket?.description).toBe('');
    const attachments = db.prepare('SELECT file_name, file_path FROM ticket_attachments WHERE ticket_id = ?').all(res.body.ticketId) as { file_name: string; file_path: string }[];
    expect(attachments).toHaveLength(1);
    expect(attachments[0].file_name).toBe('fel.pdf');
  });

  // ─── customFields sanitization & caps ────────────────────────────────────
  // Security fix: the customFields path used to store field_label/field_value
  // (and the composed description built from them) completely unsanitized,
  // unlike name/title/description which always went through
  // sanitizePlainText/sanitizeRichText. It also had no cap on field count or
  // field lengths, unlike the 5000-char description cap right above.
  describe('customFields sanitization & caps', () => {
    it('sanitizes fieldLabel/fieldValue before storing — no raw HTML/script survives in DB', async () => {
      const body = validTicketBody({
        description: undefined,
        customFields: [
          { fieldName: 'note', fieldLabel: '<b>Rum</b>', fieldValue: '<script>alert(1)</script>B204' },
        ],
      });
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(body);

      expect(res.status).toBe(201);

      const fieldRows = db.prepare('SELECT field_label, field_value FROM ticket_field_values WHERE ticket_id = ?').all(res.body.ticketId) as { field_label: string; field_value: string }[];
      expect(fieldRows).toHaveLength(1);
      expect(fieldRows[0].field_label).toBe('Rum');
      expect(fieldRows[0].field_value).toBe('B204'); // sanitizePlainText strips <script> AND its content

      const ticket = db.prepare('SELECT description FROM tickets WHERE id = ?').get(res.body.ticketId) as { description: string };
      expect(ticket.description).not.toContain('<script>');
      expect(ticket.description).not.toContain('<b>');
      expect(ticket.description).toContain('Rum');
      expect(ticket.description).toContain('B204');
    });

    it('400 when more than 30 customFields are submitted', async () => {
      const body = validTicketBody({
        description: undefined,
        customFields: Array.from({ length: 31 }, (_, i) => ({
          fieldName: `field${i}`,
          fieldLabel: `Fält ${i}`,
          fieldValue: 'x',
        })),
      });
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/högst 30 mallfält/i);
    });

    it('400 when a fieldValue exceeds 2000 characters', async () => {
      const body = validTicketBody({
        description: undefined,
        customFields: [
          { fieldName: 'note', fieldLabel: 'Anteckning', fieldValue: 'x'.repeat(2001) },
        ],
      });
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/högst 2000 tecken/i);
    });

    it('400 (not 500) when fieldLabel/fieldValue/fieldName are non-strings — type confusion must not reach the sanitizer', async () => {
      // Objekt/array/boolean kringgick tidigare längd-capsen (typeof-gate) och
      // kraschade sanitize-html till en opak 500. Nu ska alla tre avvisas rent.
      const cases = [
        { fieldName: 'x', fieldLabel: {}, fieldValue: 'y' },
        { fieldName: 'x', fieldLabel: 'Etikett', fieldValue: ['a', 'b'] },
        { fieldName: true, fieldLabel: 'Etikett', fieldValue: 'y' },
      ];
      for (const badField of cases) {
        const res = await request(app)
          .post('/api/public/tickets')
          .set('X-Forwarded-For', freshIp())
          .send(validTicketBody({ description: undefined, customFields: [badField] }));
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/måste vara text/i);
      }
    });

    it('400 when the composed description from customFields exceeds 5000 characters', async () => {
      // Individual fields stay under the per-field cap (2000) but enough of
      // them push the composed finalDescription over the 5000-char limit.
      const body = validTicketBody({
        description: undefined,
        customFields: Array.from({ length: 4 }, (_, i) => ({
          fieldName: `field${i}`,
          fieldLabel: `Fält ${i}`,
          fieldValue: 'x'.repeat(1500),
        })),
      });
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/högst 5000 tecken/i);
    });
  });

  it('400 when name, email or title is missing', async () => {
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send({ description: 'Ofullständigt formulär' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Namn, e-post och ärenderubrik krävs/i);
  });

  it.each([
    ['name', { name: { first: 'A' } }],
    ['email', { email: ['a@b.se'] }],
    ['title', { title: 123 }],
    ['description', { description: { html: '<p>x</p>' } }],
  ])('400 (not 500) when %s is not a string', async (_field, override) => {
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(validTicketBody(override));
    expect(res.status).toBe(400);
  });

  it('400 when neither description nor customFields is provided', async () => {
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ description: undefined, customFields: undefined }));

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Skriv en kort beskrivning eller bifoga en bild.');
  });

  it('rejects a completely empty submission without a staged file → 400', async () => {
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ description: '', customFields: undefined }));

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Skriv en kort beskrivning eller bifoga en bild.');
  });

  it.each([
    ['empty HTML', '<p></p>', undefined],
    ['whitespace', '  \n ', undefined],
    ['empty custom fields', '<p> </p>', [{ fieldName: 'room', fieldLabel: 'Rum', fieldValue: '<p></p>' }]],
  ])('rejects %s without a staged file → 400', async (_case, description, customFields) => {
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ description, customFields }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Skriv en kort beskrivning eller bifoga en bild.');
  });

  it('rejects an image whose src is removed by sanitization', async () => {
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ description: '<img src="javascript:alert(1)">' }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Skriv en kort beskrivning eller bifoga en bild.');
  });

  it('rejects blank custom fields even when a client placeholder description was sent', async () => {
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ description: 'Klientens platshållare',
        customFields: [{ fieldName: 'room', fieldLabel: 'Rum', fieldValue: '<p></p>' }] }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Skriv en kort beskrivning eller bifoga en bild.');
  });

  it('400 when the email format is invalid', async () => {
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      .send(validTicketBody({ email: 'not-an-email' }));

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Ogiltigt e-postformat/i);
  });

  // ─── Idempotency-Key ────────────────────────────────────────────────────
  describe('Idempotency-Key', () => {
    it('the same key submitted twice returns the same ticketId and inserts only one ticket row', async () => {
      const key = `idem-${randomUUID()}`;
      const body = validTicketBody();

      const first = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', key)
        .send(body);
      expect(first.status).toBe(201);

      const second = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', key)
        .send(body);
      expect(second.status).toBe(201);
      expect(second.body.ticketId).toBe(first.body.ticketId);

      const rows = db.prepare('SELECT id FROM tickets WHERE title = ?').all(body.title) as { id: string }[];
      expect(rows).toHaveLength(1);
    });

    it('does not falsely acknowledge changed content from another tab as saved', async () => {
      const key = randomUUID(); const body = validTicketBody();
      const send = (payload: typeof body) => request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).set('Idempotency-Key', key).send(payload);
      expect((await send(body)).status).toBe(201);
      const second = await send({ ...body, title: 'Ändrat ärende från en annan flik' });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get('Ändrat ärende från en annan flik')).toBeUndefined();
    });

    it('different keys create two distinct tickets', async () => {
      const bodyA = validTicketBody();
      const bodyB = validTicketBody();

      const resA = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', `idem-${randomUUID()}`)
        .send(bodyA);
      const resB = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', `idem-${randomUUID()}`)
        .send(bodyB);

      expect(resA.status).toBe(201);
      expect(resB.status).toBe(201);
      expect(resA.body.ticketId).not.toBe(resB.body.ticketId);
    });

    it('a key reused after the 24-hour TTL expires creates a NEW ticket instead of returning the stale one', async () => {
      const key = `idem-ttl-${randomUUID()}`;
      const body = validTicketBody();

      const realNow = Date.now();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(realNow);

      try {
        const first = await request(app)
          .post('/api/public/tickets')
          .set('X-Forwarded-For', freshIp())
          .set('Idempotency-Key', key)
          .send(body);
        expect(first.status).toBe(201);

        // Jump past the 24-hour TTL (IDEMPOTENCY_TTL_MS in public.ts).
        vi.setSystemTime(realNow + 24 * 60 * 60 * 1000 + 1_000);

        const second = await request(app)
          .post('/api/public/tickets')
          .set('X-Forwarded-For', freshIp())
          .set('Idempotency-Key', key)
          .send(body);
        expect(second.status).toBe(201);
        expect(second.body.ticketId).not.toBe(first.body.ticketId);

        const rows = db.prepare('SELECT id FROM tickets WHERE title = ?').all(body.title) as { id: string }[];
        expect(rows).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // ─── Rate limiting: publicTicketSubmitRateLimiter (5/min per IP) ─────────
  describe('rate limiting', () => {
    it('allows 5 requests per IP, then 429s on the 6th', async () => {
      const RATE_LIMIT_IP = '192.0.2.201'; // TEST-NET-1, dedicated to this test only
      const statuses: number[] = [];

      for (let i = 0; i < 6; i++) {
        // Deliberately invalid body (cheap 400) — the limiter runs BEFORE
        // handler validation, so it still consumes the rate-limit budget
        // without writing ticket rows to the DB.
        const res = await request(app)
          .post('/api/public/tickets')
          .set('X-Forwarded-For', RATE_LIMIT_IP)
          .send({});
        statuses.push(res.status);
      }

      expect(statuses.slice(0, 5).every((s) => s === 400)).toBe(true);
      expect(statuses[5]).toBe(429);
    });

    it('rate limits GET /templates and GET /categories (120/min per IP)', async () => {
      // En gemensam lyssnande server undviker flaky "socket hang up" vid många anrop.
      const server = app.listen(0);
      try {
        for (const path of ['/api/public/templates', '/api/public/categories']) {
          const ip = path.endsWith('templates') ? '192.0.2.202' : '192.0.2.203';
          let last = 0;
          for (let i = 0; i < 121; i++) {
            last = (await request(server).get(path).set('X-Forwarded-For', ip)).status;
          }
          expect(last).toBe(429);
        }
      } finally {
        server.close();
      }
    });
  });

  // ─── Bot protection: honeypot + minimum fill time ────────────────────────
  describe('bot protection', () => {
    it('honeypot "website" filled → fake 200 success and NOTHING is stored', async () => {
      const body = validTicketBody({ website: 'http://spam.example' });
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(body);
      expect(res.status).toBe(200);
      expect(typeof res.body.ticketId).toBe('string');
      expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
      expect(db.prepare('SELECT id FROM contacts WHERE email = ?').get(body.email)).toBeUndefined();
    });

    it('an empty honeypot ("") is accepted as a normal submission', async () => {
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(validTicketBody({ website: '', formStartedAt: Date.now() - 10_000 }));
      expect(res.status).toBe(201);
    });

    it('formStartedAt less than 3 s ago → 400 and nothing stored', async () => {
      const body = validTicketBody({ formStartedAt: Date.now() - 500 });
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(body);
      expect(res.status).toBe(400);
      expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
    });

    it('accepts formStartedAt as an ISO string older than 3 s', async () => {
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(validTicketBody({ formStartedAt: new Date(Date.now() - 5_000).toISOString() }));
      expect(res.status).toBe(201);
    });

    it('ignores an unparseable formStartedAt and a missing one (legacy clients)', async () => {
      const bad = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .send(validTicketBody({ formStartedAt: 'garbage' }));
      expect(bad.status).toBe(201);
    });

    it('rejects an Idempotency-Key longer than 128 characters (400)', async () => {
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', 'k'.repeat(129))
        .send(validTicketBody());
      expect(res.status).toBe(400);
    });

    it('accepts an Idempotency-Key of exactly 128 characters', async () => {
      const res = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', 'k'.repeat(128))
        .send(validTicketBody());
      expect(res.status).toBe(201);
    });
  });

  // ─── Atomicity: contact + ticket + field values in ONE transaction ────────
  describe('transaction', () => {
    it('a failure while storing custom field values rolls back contact and ticket, and the idempotency key is NOT stored', async () => {
      const body = validTicketBody({
        description: undefined,
        customFields: [{ fieldName: 'f1', fieldLabel: 'Fält', fieldValue: 'v' }],
      });
      const key = `idem-rollback-${randomUUID()}`;
      const realPrepare = db.prepare.bind(db);
      const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
        if (sql.includes('INSERT INTO ticket_field_values')) {
          return { run: () => { throw new Error('disk full'); } };
        }
        return realPrepare(sql);
      }) as unknown as typeof db.prepare);

      let res;
      try {
        res = await request(app)
          .post('/api/public/tickets')
          .set('X-Forwarded-For', freshIp())
          .set('Idempotency-Key', key)
          .send(body);
      } finally {
        spy.mockRestore();
      }
      expect(res.status).toBe(500);
      expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
      expect(db.prepare('SELECT id FROM contacts WHERE email = ?').get(body.email)).toBeUndefined();

      // Samma nyckel kan användas igen eftersom den inte sparades.
      const retry = await request(app)
        .post('/api/public/tickets')
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', key)
        .send(body);
      expect(retry.status).toBe(201);
    });

    it('matches an existing contact case-insensitively', async () => {
      const email = `MiXeD-${randomUUID()}@publictest.local`;
      await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).send(validTicketBody({ email }));
      await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).send(validTicketBody({ email: email.toLowerCase() }));
      const rows = db.prepare('SELECT id FROM contacts WHERE lower(email) = ?').all(email.toLowerCase());
      expect(rows).toHaveLength(1);
    });
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. CSRF exemption — /api/public/* invariant (app.ts csrfExemptPrefixes)
// ───────────────────────────────────────────────────────────────────────────
describe('CSRF exemption for /api/public/*', () => {
  it('POST /tickets succeeds with no x-csrf-token header and no CSRF cookie', async () => {
    const res = await request(app)
      .post('/api/public/tickets')
      .set('X-Forwarded-For', freshIp())
      // Explicitly NOT setting x-csrf-token — a non-exempt mutating route
      // would reject this with 403 EBADCSRFTOKEN.
      .send(validTicketBody());

    expect(res.status).toBe(201);
  });
});

describe('public inline images — atomic submission and retry', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=', 'base64');
  it('accepts a staged image as the entire description', async () => {
    const id = randomUUID();
    const body = validTicketBody({ description: `<p><img src="/api/attachments/file/${id}"></p>` });
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp())
      .field('payload', JSON.stringify(body))
      .attach(id, png, { filename: 'screen.png', contentType: 'image/png' });
    expect(res.status).toBe(201);
    const ticket = db.prepare('SELECT description FROM tickets WHERE id = ?').get(res.body.ticketId) as { description: string };
    expect(ticket.description).toMatch(/<img\b/);
    expect(db.prepare('SELECT id FROM ticket_attachments WHERE ticket_id = ?').all(res.body.ticketId)).toHaveLength(1);
  });
  it('stores original bytes and rich field HTML, then replays without duplicate files', async () => {
    const id = randomUUID(); const key = randomUUID();
    const body = validTicketBody({ description: '', customFields: [{ fieldName: 'reason', fieldLabel: 'Motivering', fieldValue: `<p>Behöver tillgång</p><img src="/api/attachments/file/${id}" width="50%">` }] });
    const send = () => request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).set('Idempotency-Key', key).field('payload', JSON.stringify(body)).attach(id, png, { filename: 'screen.png', contentType: 'image/png' });
    const first = await send(); expect(first.status).toBe(201);
    const second = await send(); expect(second.status).toBe(201); expect(second.body.ticketId).toBe(first.body.ticketId);
    const attachments = db.prepare('SELECT * FROM ticket_attachments WHERE ticket_id = ?').all(first.body.ticketId) as Array<{ id: string; file_path: string }>;
    expect(attachments).toHaveLength(1);
    const row = db.prepare('SELECT field_value FROM ticket_field_values WHERE ticket_id = ?').get(first.body.ticketId) as { field_value: string };
    expect(row.field_value).toContain(`<p>Behöver tillgång</p>`);
    expect(row.field_value).toContain(`/api/attachments/file/${attachments[0].id}`);
    expect(row.field_value).toContain('width="50%"');
    const { readFileSync, readdirSync } = await import('node:fs');
    expect(readFileSync(`${DB_PATH}-uploads/${attachments[0].file_path}`)).toEqual(png);
    expect(readdirSync(`${DB_PATH}-uploads`).filter(name => name === attachments[0].file_path)).toHaveLength(1);
    expect((await request(app).get(`/api/attachments/file/${attachments[0].id}`)).status).toBe(401);
  });
  it('rejects missing local image bytes without creating an incomplete ticket', async () => {
    const body = validTicketBody({ description: `<p>Text kvar</p><img src="/api/attachments/file/${randomUUID()}">` });
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).send(body);
    expect(res.status).toBe(400); expect(res.body.error).toContain('bild saknas');
    expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
  });
  it('rejects a spoofed image without storing ticket or file', async () => {
    const id = randomUUID(); const body = validTicketBody({ description: `<img src="/api/attachments/file/${id}">` });
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).field('payload', JSON.stringify(body)).attach(id, Buffer.from('not an image'), { filename: 'fake.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
  });
  it('cleans up validated files when form validation fails', async () => {
    const id = randomUUID(); const body = validTicketBody({ email: 'invalid', description: `<img src="/api/attachments/file/${id}">` });
    const { readdirSync } = await import('node:fs'); const before = readdirSync(`${DB_PATH}-uploads`);
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).field('payload', JSON.stringify(body)).attach(id, png, { filename: 'screen.png', contentType: 'image/png' });
    expect(res.status).toBe(400); expect(readdirSync(`${DB_PATH}-uploads`)).toEqual(before);
  });
  it('rejects more than ten images before creating a ticket', async () => {
    const ids = Array.from({ length: 11 }, () => randomUUID());
    const body = validTicketBody({ description: ids.map(id => `<img src="/api/attachments/file/${id}">`).join('') });
    let req = request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).field('payload', JSON.stringify(body));
    for (const id of ids) req = req.attach(id, png, { filename: 'screen.png', contentType: 'image/png' });
    expect((await req).status).toBe(413);
    expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
  });
});

describe('inline image byte limits', () => {
  it.each([[1, 10 * 1024 * 1024 + 1, 413], [3, 9 * 1024 * 1024, 400]])('rejects %i oversized payloads and removes temporary files', async (count, size, status) => {
    const { readdirSync } = await import('node:fs');
    const before = readdirSync(`${DB_PATH}-uploads`);
    const ids = Array.from({ length: count }, () => randomUUID());
    const body = validTicketBody({ description: ids.map(id => `<img src="/api/attachments/file/${id}">`).join('') });
    const bytes = Buffer.alloc(size); Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
    let req = request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).field('payload', JSON.stringify(body));
    for (const id of ids) req = req.attach(id, bytes, { filename: 'screen.png', contentType: 'image/png' });
    expect((await req).status).toBe(status);
    expect(readdirSync(`${DB_PATH}-uploads`)).toEqual(before);
    expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
  });
});


describe('Public file attachments', () => {
  it('saves a PDF atomically and replays without duplicate attachments', async () => {
    const key = randomUUID(); const body = validTicketBody();
    const companyId = randomUUID();
    db.prepare('INSERT INTO companies (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(companyId, 'Test Company', new Date().toISOString(), new Date().toISOString());
    db.prepare('INSERT INTO contacts (id, name, email, company_id, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), body.name, body.email, companyId, new Date().toISOString());
    const send = () => request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp()).set('Idempotency-Key', key)
      .field('payload', JSON.stringify(body)).attach('attachment-0', Buffer.from('%PDF-1.4 test document'), { filename: 'Fel på skärmen.pdf', contentType: 'application/pdf' });
    const first = await send(); expect(first.status).toBe(201);
    const second = await send(); expect(second.status).toBe(201);
    expect(second.body.ticketId).toBe(first.body.ticketId);
    const files = db.prepare('SELECT id, file_name FROM ticket_attachments WHERE ticket_id = ?').all(first.body.ticketId) as { id: string; file_name: string }[];
    expect(files).toHaveLength(1); expect(files[0].file_name).toBe('Fel på skärmen.pdf');
    expect(db.prepare('SELECT company_id FROM tickets WHERE id = ?').get(first.body.ticketId)).toEqual({ company_id: companyId });
    expect((await request(app).get(`/api/attachments/file/${files[0].id}`)).status).toBe(401);
  });
  it('rejects a spoofed PDF before creating a ticket', async () => {
    const body = validTicketBody({ title: 'Spoofed attachment' });
    const res = await request(app).post('/api/public/tickets').set('X-Forwarded-For', freshIp())
      .field('payload', JSON.stringify(body)).attach('attachment-0', Buffer.from('not PDF'), { filename: 'error.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(400);
    expect(db.prepare('SELECT id FROM tickets WHERE title = ?').get(body.title)).toBeUndefined();
  });
});
