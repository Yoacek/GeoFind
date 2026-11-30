import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { geoArea, geoBounds, geoContains } from 'd3-geo';
import { Game } from '../src/game.ts';

test('one result is recorded per question, including under repeated input', () => {
  const game = new Game('find', ['a', 'b', 'c'], ['a'], 10, 2);
  assert.equal(game.answer('b', 50), 'wrong-attempt');
  assert.equal(game.answer('b', 100), null);
  assert.equal(game.attemptsLeft, 1);
  assert.deepEqual(game.answer('a', 1200), { id: 'a', correct: true, durationMs: 1200 });
  assert.equal(game.answer('a', 1250), null);
  assert.equal(game.reveal(1300), null);
  assert.equal(game.main.length, 1);
  assert.equal(game.next(), false);
  assert.equal(game.complete, true);
});

test('exhaustion, reveal, and retry advance without changing the main result', () => {
  const game = new Game('find', ['a', 'b', 'c'], ['a', 'b'], 0, 1, { random: () => 0 });
  assert.equal(game.answer('c', 90)?.correct, false);
  assert.equal(game.next(), true);
  assert.equal(game.reveal(23)?.correct, false);
  game.next();
  assert.equal(game.startRetry(), true);
  assert.equal(game.attemptsLeft, 1);
  game.answer(game.current, 300);
  game.next();
  game.answer(game.current, 400);
  game.next();
  assert.deepEqual(game.main.map(record => record.correct), [false, false]);
  assert.deepEqual(game.retries.map(record => record.correct), [true, true]);
  assert.equal(game.startRetry(), false);
});

test('identify uses four unique choices even with a one-item branch', () => {
  const game = new Game('identify', ['a', 'b', 'c', 'd', 'e'], ['d'], 20, 5);
  assert.equal(game.current, 'd');
  assert.equal(game.total, 1);
  assert.equal(new Set(game.options).size, 4);
  assert.ok(game.options.includes('d'));
  assert.equal(game.answer('outside', 0), null);
  const wrong = game.options.find(id => id !== 'd')!;
  assert.equal(game.answer(wrong, 100)?.correct, false);
  assert.equal(game.answer('d', 200), null);
});

test('visible round IDs follow the question limit and the retry subset', () => {
  const units = ['a', 'b', 'c', 'd'];
  const game = new Game('find', units, ['a', 'b', 'c'], 2, 1, { random: () => 0 });
  assert.deepEqual(game.roundIds, ['b', 'c']);
  game.answer('b', 100);
  game.next();
  game.reveal(200);
  game.next();
  game.startRetry();
  assert.deepEqual(game.roundIds, ['c']);
});

test('identify supports six and ten distinct options and caps them by available choices', () => {
  const units = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'];
  for (const answerCount of [6, 10] as const) {
    const game = new Game('identify', units, ['a'], 10, 1, { answerCount });
    assert.equal(new Set(game.options).size, answerCount);
    assert.ok(game.options.includes('a'));
  }
  const small = new Game('identify', units.slice(0, 4), ['a'], 10, 1, { answerCount: 10 });
  assert.equal(new Set(small.options).size, 4);
});

test('identify can limit answer options to the questions in each round', () => {
  const game = new Game('identify', ['a', 'b', 'c', 'd'], ['a', 'b', 'c'], 2, 1, {
    random: () => 0,
    roundOptionsOnly: true,
    answerCount: 10,
  });
  assert.deepEqual([...game.options].sort(), ['b', 'c']);
  game.answer(game.current, 100);
  game.next();
  assert.deepEqual([...game.options].sort(), ['b', 'c']);
  game.reveal(200);
  game.next();
  assert.ok(game.startRetry());
  assert.deepEqual(game.options, ['c']);
});

test('successive quizzes use only available questions and shorten the final round', () => {
  const units = ['a', 'b', 'c', 'd', 'e'];
  const usedQuestions = new Set<string>();
  const options = { usedQuestions, roundOptionsOnly: true, random: () => 0 };
  for (const expectedLength of [2, 2, 1]) {
    const game = new Game('identify', units, units, 2, 1, options);
    assert.equal(game.total, expectedLength);
    assert.ok(game.options.every(id => game.roundIds.includes(id)));
    for (const id of game.roundIds) {
      assert.ok(!usedQuestions.has(id));
      usedQuestions.add(id);
    }
  }
  assert.deepEqual([...usedQuestions].sort(), units);
  usedQuestions.clear();
  const restarted = new Game('identify', units, units, 2, 1, options);
  assert.equal(restarted.total, 2);
});

test('question priority applies before the round limit and after exclusions', () => {
  const units = ['a', 'b', 'c', 'd'];
  const ranks = new Map([['a', 100], ['b', 0], ['c', 25], ['d', 75]]);
  const game = new Game('find', units, units, 2, 1, {
    usedQuestions: new Set(['b']),
    priority: id => ranks.get(id)!,
  });
  assert.deepEqual(game.roundIds, ['c', 'd']);
});

test('catalog coverage, colors, and spherical geometry', () => {
  const read = (filename: string) => JSON.parse(readFileSync(new URL(`../src/data/${filename}.json`, import.meta.url), 'utf8'));
  const catalog = read('catalog');
  const map = read('map');
  const counts = new Map<string, number>();
  const items = new Map(catalog.map((unit: { id: string }) => [unit.id, unit]));
  for (const unit of catalog) {
    counts.set(unit.level, (counts.get(unit.level) ?? 0) + 1);
    if (unit.parentId) assert.ok(items.has(unit.parentId), unit.name);
    assert.match(unit.color, /^#[a-f0-9]{6}$/, unit.name);
    const geometry = map.units[unit.id];
    assert.ok(geometry, unit.name);
    assert.ok(geoContains(geometry, map.labels[unit.id]), `Popisek mimo jednotku: ${unit.name}`);
    const [[west, south], [east, north]] = geoBounds(geometry);
    assert.ok(west >= 12 && east <= 19 && south >= 48.4 && north <= 51.2, unit.name);
    if (geometry.type !== 'Point') assert.ok(geoArea(geometry) > 0 && geoArea(geometry) < 0.005, unit.name);
  }
  assert.deepEqual(Object.fromEntries(counts), { province: 4, subprovince: 10, area: 25, term: 61 });
  assert.equal(items.size, 100);
  assert.equal(Object.keys(map.units).length, 100);
  assert.equal(map.areas.length, 27);
  for (const area of map.areas) assert.ok(area.geometry || map.units[area.id], area.id);
});
