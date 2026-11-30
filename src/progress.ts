import { openDB, type DBSchema } from 'idb';
import type { Outcome } from './game';

export const recentQuizLimit = 5;

interface QuizAppearance {
  token: string;
  correct?: boolean;
}

interface QuizProgress {
  seen: number;
  correct: number;
  wrong: number;
  recent: QuizAppearance[];
}

export interface UnitProgress {
  id: string;
  seen: number;
  correct: number;
  wrong: number;
  durationMs: number;
  quiz?: QuizProgress;
}

interface ProgressDatabase extends DBSchema {
  units: { key: string; value: UnitProgress };
}

export function emptyProgress(id: string): UnitProgress {
  return { id, seen: 0, correct: 0, wrong: 0, durationMs: 0 };
}

function quizProgress(entry: UnitProgress): QuizProgress {
  return entry.quiz ?? {
    seen: entry.correct + entry.wrong,
    correct: entry.correct,
    wrong: entry.wrong,
    recent: [],
  };
}

function percentage(correct: number, answered: number) {
  return answered ? Math.round(100 * correct / answered) : null;
}

export function quizPerformance(entry: UnitProgress) {
  const quiz = quizProgress(entry);
  const answered = quiz.recent.filter(appearance => appearance.correct !== undefined);
  return {
    seen: quiz.seen,
    accuracy: percentage(quiz.correct, quiz.correct + quiz.wrong),
    recentAccuracy: percentage(answered.filter(appearance => appearance.correct).length, answered.length),
  };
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

  seenInQuiz(id: string) {
    const token = crypto.getRandomValues(new Uint32Array(4)).join('-');
    this.update(id, entry => {
      const quiz = quizProgress(entry);
      return {
        ...entry,
        seen: entry.seen + 1,
        quiz: { ...quiz, seen: quiz.seen + 1, recent: [...quiz.recent.slice(1 - recentQuizLimit), { token }] },
      };
    });
    return token;
  }

  record({ id, correct, durationMs }: Outcome, token: string, retry: boolean) {
    this.update(id, entry => {
      const quiz = quizProgress(entry);
      return {
        ...entry,
        correct: entry.correct + Number(!retry && correct),
        wrong: entry.wrong + Number(!retry && !correct),
        durationMs: entry.durationMs + (retry ? 0 : durationMs),
        quiz: {
          ...quiz,
          correct: quiz.correct + Number(correct),
          wrong: quiz.wrong + Number(!correct),
          recent: quiz.recent.map(appearance => appearance.token === token ? { token, correct } : appearance),
        },
      };
    });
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
