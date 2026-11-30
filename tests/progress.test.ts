import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyProgress, Progress, quizPerformance } from '../src/progress.ts';

test('older statistics retain their known quiz totals without inventing a recent history', () => {
  const entry = { ...emptyProgress('unit'), seen: 9, correct: 2, wrong: 1 };
  assert.deepEqual(quizPerformance(entry), { seen: 3, accuracy: 67, recentAccuracy: null });
});

test('quiz appearances and the last five results are independent of learning views', async () => {
  const progress = new Progress();
  const id = 'unit';
  progress.seen(id);
  for (const [index, correct] of [true, false, false, true, true].entries()) {
    const token = progress.seenInQuiz(id);
    progress.record({ id, correct, durationMs: 100 }, token, index === 4);
    if (index === 0) assert.equal(quizPerformance((await progress.snapshot()).get(id)!).recentAccuracy, 100);
  }
  const item = (await progress.snapshot()).get(id)!;
  assert.equal(item.seen, 6);
  assert.equal(item.correct, 2);
  assert.equal(item.wrong, 2);
  assert.deepEqual(quizPerformance(item), { seen: 5, accuracy: 60, recentAccuracy: 60 });

  progress.seenInQuiz(id);
  const afterAbandoning = (await progress.snapshot()).get(id)!;
  assert.deepEqual(quizPerformance(afterAbandoning), { seen: 6, accuracy: 60, recentAccuracy: 50 });
  await progress.reset();
  assert.equal((await progress.snapshot()).size, 0);
});
