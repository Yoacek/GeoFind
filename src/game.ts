export type Mode = 'find' | 'identify' | 'learn';
export type QuizMode = Exclude<Mode, 'learn'>;
export const answerCounts = [4, 6, 10] as const;
export type AnswerCount = typeof answerCounts[number];

export interface Outcome {
  id: string;
  correct: boolean;
  durationMs: number;
}

interface GameOptions {
  random?: () => number;
  roundOptionsOnly?: boolean;
  usedQuestions?: ReadonlySet<string>;
  priority?: (id: string) => number;
  answerCount?: AnswerCount;
}

export function shuffle<T>(items: readonly T[], random = Math.random) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

export class Game {
  readonly mode: QuizMode;
  readonly main: Outcome[] = [];
  readonly retries: Outcome[] = [];
  private questions: string[];
  private questionPool: ReadonlySet<string>;
  private candidates: readonly string[];
  private attempts: number;
  private random: () => number;
  private roundOptionsOnly: boolean;
  private answerCount: AnswerCount;
  private index = 0;
  isRetry = false;
  complete = false;
  result: Outcome | null = null;
  wrongGuesses = new Set<string>();
  options: string[] = [];

  constructor(
    mode: QuizMode,
    candidates: readonly string[],
    pool: readonly string[],
    limit: number,
    attempts: number,
    { random = Math.random, roundOptionsOnly = false, usedQuestions, priority, answerCount = 4 }: GameOptions = {},
  ) {
    this.mode = mode;
    this.candidates = candidates;
    this.attempts = attempts;
    this.random = random;
    this.roundOptionsOnly = roundOptionsOnly;
    this.answerCount = answerCount;
    this.questionPool = new Set(pool);
    const available = [...this.questionPool].filter(id => !usedQuestions?.has(id));
    const ordered = shuffle(available, this.random);
    if (priority) ordered.sort((a, b) => priority(a) - priority(b));
    this.questions = ordered.slice(0, limit || undefined);
    if (!this.questions.length) throw new Error('A quiz needs at least one question.');
    this.prepareQuestion();
  }

  get current() { return this.questions[this.index]; }
  get number() { return this.index + 1; }
  get roundIds(): readonly string[] { return this.questions; }
  get total() { return this.questions.length; }
  get attemptsLeft() { return (this.isRetry ? 1 : this.attempts) - this.wrongGuesses.size; }
  get missed() { return this.main.filter(outcome => !outcome.correct).map(outcome => outcome.id); }

  private prepareQuestion() {
    this.result = null;
    this.wrongGuesses = new Set();
    if (this.mode !== 'identify') return;
    const distractors = this.answerCount - 1;
    if (this.roundOptionsOnly) {
      const others = this.questions.filter(id => id !== this.current);
      this.options = shuffle([this.current, ...shuffle(others, this.random).slice(0, distractors)], this.random);
      return;
    }
    const others = this.candidates.filter(id => id !== this.current);
    const inside = shuffle(others.filter(id => this.questionPool.has(id)), this.random);
    const outside = shuffle(others.filter(id => !this.questionPool.has(id)), this.random);
    this.options = shuffle([this.current, ...[...inside, ...outside].slice(0, distractors)], this.random);
  }

  answer(id: string, durationMs: number): Outcome | 'wrong-attempt' | null {
    if (this.complete || this.result || this.wrongGuesses.has(id)) return null;
    const choices = this.mode === 'identify' ? this.options : this.candidates;
    if (!choices.includes(id)) return null;
    if (id === this.current) return this.finish(true, durationMs);
    this.wrongGuesses.add(id);
    if (this.mode === 'find' && this.attemptsLeft > 0) return 'wrong-attempt';
    return this.finish(false, durationMs);
  }

  reveal(durationMs: number) {
    return this.complete || this.result ? null : this.finish(false, durationMs);
  }

  private finish(correct: boolean, durationMs: number): Outcome {
    this.result = { id: this.current, correct, durationMs: Math.max(0, Math.round(durationMs)) };
    (this.isRetry ? this.retries : this.main).push(this.result);
    return this.result;
  }

  next() {
    if (!this.result || this.complete) return false;
    if (this.index + 1 === this.questions.length) {
      this.complete = true;
      return false;
    }
    this.index++;
    this.prepareQuestion();
    return true;
  }

  startRetry() {
    const missed = this.missed;
    if (!this.complete || this.isRetry || !missed.length) return false;
    this.questions = shuffle(missed, this.random);
    this.index = 0;
    this.isRetry = true;
    this.complete = false;
    this.prepareQuestion();
    return true;
  }
}
