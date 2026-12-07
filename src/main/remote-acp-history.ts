import { DatabaseSync } from 'node:sqlite';
import type { AcpEntry, AcpSnapshot } from '../shared/workbench';

export class RemoteAcpHistory {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('CREATE TABLE IF NOT EXISTS entries (id TEXT UNIQUE, entry TEXT NOT NULL, prompt TEXT); CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, src TEXT NOT NULL)');
  }
  entries(): AcpEntry[] {
    return this.db.prepare('SELECT entry FROM entries ORDER BY rowid').all().map(row => JSON.parse(String(row.entry)));
  }
  save(entry: AcpEntry, prompt?: string) {
    this.db.prepare('INSERT INTO entries(id, entry, prompt) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET entry=excluded.entry')
      .run(entry.id, JSON.stringify(entry), prompt ?? null);
  }
  saveImage(id: string, src: string) {
    this.db.prepare('INSERT INTO images(id,src) VALUES(?,?)').run(id,src);
  }
  image(id: string) { return this.db.prepare('SELECT src FROM images WHERE id=?').get(id)?.src as string | undefined; }
  context(beforeId: string) {
    const rows = this.db.prepare('SELECT entry, prompt FROM entries WHERE rowid < (SELECT rowid FROM entries WHERE id=?) ORDER BY rowid DESC LIMIT 256').all(beforeId);
    const recent: {role:string;text:string}[] = [];
    let budget = 96000;
    for (const row of rows) {
      const entry: AcpEntry = JSON.parse(String(row.entry));
      if (entry.kind === 'thought') continue;
      const body = [entry.title, row.prompt || entry.text, entry.output].filter(Boolean).join('\n');
      if (!body) continue;
      const text = body.slice(-budget);
      recent.push({role:entry.kind, text});
      budget -= text.length;
      if (budget <= 0) break;
    }
    return recent.reverse();
  }
  snapshot(): AcpSnapshot {
    return { connected:false, working:false, queued:[], queuePaused:false, entries:this.entries() };
  }
  close() { this.db.close(); }
}
