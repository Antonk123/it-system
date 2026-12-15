import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import unzipper from 'unzipper';
import { buildBackupArchive } from './backupArchive.js';
import { logger } from './logger.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'itticket-archive-integrity-'));
  roots.push(root);
  const uploads = join(root, 'uploads');
  mkdirSync(uploads);
  const db = new Database(join(root, 'source.sqlite'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE tickets (id TEXT PRIMARY KEY, description TEXT, notes TEXT, solution TEXT);
    CREATE TABLE ticket_attachments (id TEXT, ticket_id TEXT, file_path TEXT);
    CREATE TABLE kb_articles (content TEXT);
    CREATE TABLE ticket_field_values (field_value TEXT);
    CREATE TABLE ticket_comments (content TEXT);
    CREATE TABLE ticket_templates (description_template TEXT, notes_template TEXT, solution_template TEXT);
    CREATE TABLE template_fields (default_value TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  const snapshot = join(root, 'snapshot.sqlite');
  const zip = join(root, 'backup.zip');
  return { root, uploads, db, snapshot, zip };
}

describe('verified DB and upload backup archives', () => {
  it('keeps WAL data, referenced attachments, rich-text images and nested branding files in the same verified archive', async () => {
    const f = fixture();
    try {
      f.db.prepare('INSERT INTO tickets VALUES (?,?,?,?)').run('ticket', 'Only in WAL', '', '');
      f.db.prepare('INSERT INTO ticket_attachments VALUES (?,?,?)').run('file', 'ticket', 'document.txt');
      f.db.prepare('INSERT INTO ticket_field_values VALUES (?)').run('<img src="/api/kb/images/kb-field.png">');
      f.db.prepare('INSERT INTO app_settings VALUES (?,?)').run('branding_logo_filename', 'logo.png');
      mkdirSync(join(f.uploads, 'branding'));
      writeFileSync(join(f.uploads, 'document.txt'), 'original attachment');
      writeFileSync(join(f.uploads, 'kb-field.png'), 'original image');
      writeFileSync(join(f.uploads, 'branding/logo.png'), 'original logo');

      await buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads);

      const archive = await unzipper.Open.file(f.zip);
      expect(archive.files.map(file => file.path)).toEqual(expect.arrayContaining([
        'data/database.sqlite', 'data/uploads/document.txt', 'data/uploads/kb-field.png', 'data/uploads/branding/logo.png',
      ]));
      const restoredPath = join(f.root, 'restored.sqlite');
      writeFileSync(restoredPath, await archive.files.find(file => file.path === 'data/database.sqlite')!.buffer());
      const restored = new Database(restoredPath, { readonly: true });
      try { expect(restored.prepare('SELECT description FROM tickets').pluck().get()).toBe('Only in WAL'); }
      finally { restored.close(); }
      expect((await archive.files.find(file => file.path === 'data/uploads/document.txt')!.buffer()).toString()).toBe('original attachment');
    } finally { f.db.close(); }
  });

  it('rejects a concurrent attachment deletion after the real DB snapshot, rather than accepting a broken backup', async () => {
    const f = fixture();
    try {
      f.db.prepare('INSERT INTO tickets VALUES (?,?,?,?)').run('ticket', 'Description', '', '');
      f.db.prepare('INSERT INTO ticket_attachments VALUES (?,?,?)').run('file', 'ticket', 'document.txt');
      writeFileSync(join(f.uploads, 'document.txt'), 'must not silently disappear');
      const backup = f.db.backup.bind(f.db);
      vi.spyOn(f.db, 'backup').mockImplementationOnce(async destination => {
        const result = await backup(destination);
        f.db.prepare('DELETE FROM ticket_attachments WHERE id=?').run('file');
        unlinkSync(join(f.uploads, 'document.txt'));
        return result;
      });
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).rejects.toThrow(/ofullständig/);
      const snap = new Database(f.snapshot, { readonly: true });
      try { expect(snap.prepare('SELECT COUNT(*) FROM ticket_attachments').pluck().get()).toBe(1); }
      finally { snap.close(); }
    } finally { f.db.close(); }
  });

  it.each([
    ['kb_articles', 'content'], ['tickets', 'description'], ['tickets', 'notes'], ['tickets', 'solution'],
    ['ticket_comments', 'content'], ['ticket_field_values', 'field_value'],
    ['ticket_templates', 'description_template'], ['ticket_templates', 'notes_template'], ['ticket_templates', 'solution_template'],
    ['template_fields', 'default_value'],
  ])('skips a missing KB image referenced by %s.%s and warns once', async (table, column) => {
    const f = fixture();
    try {
      const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const html = '<img src="/api/kb/images/kb-missing.png">';
      if (table === 'tickets') f.db.prepare(`INSERT INTO tickets(id,${column}) VALUES (?,?)`).run('ticket', html);
      else f.db.prepare(`INSERT INTO ${table}(${column}) VALUES (?)`).run(html);
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).resolves.toBeUndefined();
      expect(warning).toHaveBeenCalledOnce();
      expect(warning.mock.calls[0][1]).toMatchObject({ count: 1, examples: ['kb-missing.png'] });
      expect(JSON.stringify(warning.mock.calls)).not.toContain(html);
    } finally { f.db.close(); }
  });

  it('skips a missing attachment row that was already gone before the snapshot, with one warning', async () => {
    const f = fixture();
    try {
      const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      f.db.prepare('INSERT INTO ticket_attachments VALUES (?,?,?)').run('f', 'ticket', 'gone.txt');
      await buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads);
      expect(warning).toHaveBeenCalledOnce();
      expect(warning.mock.calls[0][1]).toMatchObject({ count: 1, examples: ['gone.txt'] });
    } finally { f.db.close(); }
  });

  it('counts distinct stale rich-text names without limit, caps examples at five and truncates each to 80 characters', async () => {
    const f = fixture();
    try {
      const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const html = Array.from({ length: 20 }, (_, i) => `<img src="/api/kb/images/kb-${i}-${'x'.repeat(120)}.png">`).join('')
        + '<img src="/api/kb/images/kb-0-' + 'x'.repeat(120) + '.png">';
      f.db.prepare('INSERT INTO kb_articles VALUES (?)').run(html);
      await buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads);
      expect(warning).toHaveBeenCalledOnce();
      const details = warning.mock.calls[0][1] as { count: number; examples: string[] };
      expect(details.count).toBe(20);
      expect(details.examples).toHaveLength(5);
      for (const example of details.examples) expect(example.length).toBeLessThanOrEqual(80);
    } finally { f.db.close(); }
  });

  const insertAttachments = (f: ReturnType<typeof fixture>, total: number, stale: number) => {
    for (let i = 0; i < total; i++) {
      const name = i < stale ? `gone-${i}.txt` : `kept-${i}.txt`;
      if (i >= stale) writeFileSync(join(f.uploads, name), 'kept');
      f.db.prepare('INSERT INTO ticket_attachments VALUES (?,?,?)').run(`f${i}`, 'ticket', name);
    }
  };

  it.each([[5, 5], [10, 100]])('tolerates %i stale attachment rows out of %i', async (stale, total) => {
    const f = fixture();
    try {
      vi.spyOn(logger, 'warn').mockImplementation(() => {});
      insertAttachments(f, total, stale);
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).resolves.toBeUndefined();
    } finally { f.db.close(); }
  });

  it.each([[6, 6], [11, 100]])('fails the wipe guard with %i stale attachment rows out of %i', async (stale, total) => {
    const f = fixture();
    try {
      vi.spyOn(logger, 'warn').mockImplementation(() => {});
      insertAttachments(f, total, stale);
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).rejects.toThrow(/uppladdningsvolymen/);
    } finally { f.db.close(); }
  });

  it('counts a stale branding logo toward the attachment wipe limit', async () => {
    const f = fixture();
    try {
      vi.spyOn(logger, 'warn').mockImplementation(() => {});
      insertAttachments(f, 5, 5);
      f.db.prepare('INSERT INTO app_settings VALUES (?,?)').run('branding_logo_filename', 'logo.png');
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).rejects.toThrow(/uppladdningsvolymen/);
    } finally { f.db.close(); }
  });

  it('never counts stale rich-text images toward the wipe limit', async () => {
    const f = fixture();
    try {
      vi.spyOn(logger, 'warn').mockImplementation(() => {});
      f.db.prepare('INSERT INTO kb_articles VALUES (?)')
        .run(Array.from({ length: 50 }, (_, i) => `<img src="/api/kb/images/kb-gone-${i}.png">`).join(''));
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).resolves.toBeUndefined();
    } finally { f.db.close(); }
  });

  it.each(['attachment', 'kb image', 'branding logo'])('fails when the uploads directory is missing but a %s is referenced', async kind => {
    const f = fixture();
    try {
      if (kind === 'attachment') f.db.prepare('INSERT INTO ticket_attachments VALUES (?,?,?)').run('f', 'ticket', 'document.txt');
      else if (kind === 'kb image') f.db.prepare('INSERT INTO kb_articles VALUES (?)').run('<img src="/api/kb/images/kb-a.png">');
      else f.db.prepare('INSERT INTO app_settings VALUES (?,?)').run('branding_logo_filename', 'logo.png');
      rmSync(f.uploads, { recursive: true });
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).rejects.toThrow(/ofullständig/);
    } finally { f.db.close(); }
  });

  it('still backs up when the uploads directory is missing and nothing references an upload', async () => {
    const f = fixture();
    try {
      rmSync(f.uploads, { recursive: true });
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).resolves.toBeUndefined();
    } finally { f.db.close(); }
  });

  it('requires, and does not warn about, a file that appeared after the pre-snapshot listing', async () => {
    const f = fixture();
    try {
      const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      f.db.prepare('INSERT INTO ticket_attachments VALUES (?,?,?)').run('f', 'ticket', 'late.txt');
      const backup = f.db.backup.bind(f.db);
      vi.spyOn(f.db, 'backup').mockImplementationOnce(async destination => {
        const result = await backup(destination);
        writeFileSync(join(f.uploads, 'late.txt'), 'uploaded during the snapshot');
        return result;
      });
      await buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads);
      expect(warning).not.toHaveBeenCalled();
      const archive = await unzipper.Open.file(f.zip);
      expect(archive.files.map(file => file.path)).toContain('data/uploads/late.txt');
    } finally { f.db.close(); }
  });

  it('fails when a KB image that existed before the snapshot is missing from the archive', async () => {
    const f = fixture();
    try {
      f.db.prepare('INSERT INTO kb_articles VALUES (?)').run('<img src="/api/kb/images/kb-present.png">');
      writeFileSync(join(f.uploads, 'kb-present.png'), 'image');
      const backup = f.db.backup.bind(f.db);
      vi.spyOn(f.db, 'backup').mockImplementationOnce(async destination => {
        const result = await backup(destination);
        unlinkSync(join(f.uploads, 'kb-present.png'));
        return result;
      });
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).rejects.toThrow(/ofullständig/);
    } finally { f.db.close(); }
  });

  it('fails when the branding logo that existed before the snapshot is missing from the archive', async () => {
    const f = fixture();
    try {
      f.db.prepare('INSERT INTO app_settings VALUES (?,?)').run('branding_logo_filename', 'logo.png');
      mkdirSync(join(f.uploads, 'branding'));
      writeFileSync(join(f.uploads, 'branding/logo.png'), 'logo');
      const backup = f.db.backup.bind(f.db);
      vi.spyOn(f.db, 'backup').mockImplementationOnce(async destination => {
        const result = await backup(destination);
        unlinkSync(join(f.uploads, 'branding/logo.png'));
        return result;
      });
      await expect(buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads)).rejects.toThrow(/ofullständig/);
    } finally { f.db.close(); }
  });

  it('does not mistake deleted, unreferenced upload bytes for missing required content', async () => {
    const f = fixture();
    try {
      writeFileSync(join(f.uploads, 'unused.txt'), 'orphan');
      const backup = f.db.backup.bind(f.db);
      vi.spyOn(f.db, 'backup').mockImplementationOnce(async destination => {
        const result = await backup(destination);
        unlinkSync(join(f.uploads, 'unused.txt'));
        return result;
      });
      await buildBackupArchive(f.db, f.snapshot, f.zip, f.uploads);
      expect(readdirSync(f.root)).toContain('backup.zip');
      expect(readFileSync(f.zip).subarray(0, 2).toString()).toBe('PK');
    } finally { f.db.close(); }
  });
});
