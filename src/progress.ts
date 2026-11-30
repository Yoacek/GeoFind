import { openDB, type DBSchema } from 'idb';
import type { Outcome } from './game';

export interface UnitProgress {
  id: string;
  seen: number;
  correct: number;
  wrong: number;
  durationMs: number;
}

interface ProgressDatabase extends DBSchema {
  units: { key: string; value: UnitProgress };
}

export function emptyProgress(id: string): UnitProgress {
  return { id, seen: 0, correct: 0, wrong: 0, durationMs: 0 };
}

export class Progress {
  private db = Promise.resolve().then(() => openDB<ProgressDatabase>('geofind-progress', 1, {
    upgrade(db) { db.createObjectStore('units', { keyPath: 'id' }); },
  })).catch(() => null);
  private queue: Promise<void> = Promise.resolve();
  private memory = new Map<string, UnitProgress>();
  unavailable = false;

  seen(id: string) {
    this.update(id, entry => ({ ...entry, seen: entry.seen + 1 }));
  }

  record({ id, correct, durationMs }: Outcome) {
    this.update(id, entry => ({
      ...entry,
      correct: entry.correct + Number(correct),
      wrong: entry.wrong + Number(!correct),
      durationMs: entry.durationMs + durationMs,
    }));
  }

  private async getDb() {
    return this.unavailable ? null : this.db;
  }

  private update(id: string, change: (entry: UnitProgress) => UnitProgress) {
    this.queue = this.queue.then(async () => {
      try {
        const db = await this.getDb();
        if (db) {
          const tx = db.transaction('units', 'readwrite');
          const completed = tx.done.catch(() => false);
          const current = await tx.store.get(id);
          const next = change(current ?? emptyProgress(id));
          await tx.store.put(next);
          if (await completed === false) throw new Error('The progress transaction failed.');
          this.memory.set(id, next);
          return;
        }
      } catch {
        this.unavailable = true;
      }
      this.unavailable = true;
      this.memory.set(id, change(this.memory.get(id) ?? emptyProgress(id)));
    });
  }

  async snapshot() {
    await this.queue;
    try {
      const db = await this.getDb();
      if (db) {
        this.memory = new Map((await db.getAll('units')).map(entry => [entry.id, entry]));
        return new Map(this.memory);
      }
    } catch {
      this.unavailable = true;
    }
    this.unavailable = true;
    return new Map(this.memory);
  }

  reset() {
    this.queue = this.queue.then(async () => {
      const db = await this.getDb();
      try {
        await db?.clear('units');
      } catch {
        this.unavailable = true;
      }
      this.memory.clear();
    });
    return this.queue;
  }
}
