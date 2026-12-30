const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const strategy = require("../pick-strategy");
const source = fs.readFileSync(path.join(__dirname, "..", "pick-strategy.js"), "utf8");
const fixed = Object.freeze({ reds: Object.freeze([1, 14, 17, 18, 22, 26]), blue: 1 });
const rows = vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "data", "ssq-strategy-history.js"), "utf8"));
const history = Array.from(rows, ([issue, ...numbers]) => ({
  issue: String(issue), reds: numbers.slice(0, 6), blue: numbers[6],
})).reverse();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + " != " + b);

function rng(seed) {
  return (min, max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return min + Math.floor(seed / 4294967296 * (max + 1 - min));
  };
}

test("browser export runs the same preference search as the Node module", () => {
  const context = {};
  vm.runInNewContext(source, context);
  const a = strategy.select(history, fixed, rng(19));
  const b = context.PickStrategy.select(history, fixed, rng(19));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.sampled, 128);
  assert.equal(a.shortlisted, 16);
  assert.ok(a.score >= a.cutoff);
  assert.ok(a.components.heat > 0 && a.components.blue > 0);
  assert.deepEqual(a.windows, [10, 30, 60, 100]);
  assert.deepEqual(a, strategy.select(history.slice(0, 300), fixed, rng(19)));
});

test("binomial z and geometric bands apply to both colors, including unseen balls", () => {
  const draws = history.slice(0, 100);
  const model = strategy.analyse(draws);
  for (const [color, p, size] of [["red", 6 / 33, 33], ["blue", 1 / 16, 16]]) {
    for (let n = 1; n <= size; n++) {
      const present = (d) => color === "red" ? d.reds.includes(n) : d.blue === n;
      const z = [10, 30, 60, 100].map((w) =>
        (draws.slice(0, w).filter(present).length - w * p) / Math.sqrt(w * p * (1 - p)));
      near(model[color].heat[n], z.reduce((sum, v) => sum + v, 0) / 4);
      const first = draws.findIndex(present);
      const gap = first < 0 ? draws.length : first;
      assert.equal(model[color].gaps[n], gap);
      const before = (1 - p) ** gap;
      const after = first < 0 ? 0 : (1 - p) ** (gap + 1);
      assert.equal(model[color].bands[n], Math.floor(3 * (1 - (before + after) / 2)));
    }
  }
  const short = strategy.analyse(Array(10).fill(fixed));
  assert.equal(short.blue.gaps[2], 10);
  assert.equal(short.blue.bands[2], 2);
  assert.equal(short.red.bands[1], 0);
  assert.equal(short.blue.check.statistic, null);
  assert.equal(short.red.check.statistic, null);
});

test("Poisson means use 1/88 per red-blue pair and the latest 100 draws only", () => {
  const model = strategy.analyse(history);
  const lambda = 100 / 88;
  near(model.pairTarget[0], Math.exp(-lambda));
  near(model.pairTarget[1], lambda * Math.exp(-lambda));
  near(model.pairTarget.reduce((a, b) => a + b), 1);
  const bins = [0, 0, 0];
  for (const r of fixed.reds) {
    const hits = history.slice(0, 100).filter((d) => d.blue === 1 && d.reds.includes(r)).length;
    bins[Math.min(2, hits)]++;
  }
  const stats = strategy.describe(fixed, model);
  assert.deepEqual(stats.pairs, bins);
  near(stats.pairMix, bins.reduce((s, v, i) => s + Math.min(v / 6, model.pairTarget[i]), 0));
});

test("chi-square corrects the red finite population and damps historical terms only", () => {
  const draws = Array(300).fill(fixed);
  const model = strategy.analyse(draws);
  near(model.red.check.statistic, 300 * 32);
  near(model.blue.check.statistic, 300 * 15);
  assert.ok(model.red.check.flagged && model.blue.check.flagged);
  assert.equal(model.red.bands[2], 2);
  assert.ok(Number.isFinite(strategy.select(draws, fixed, rng(8)).score));
  const { lines } = strategy.select(history, fixed, rng(7));
  const damped = strategy.evaluate(lines, model).components;
  model.red.check.flagged = false;
  model.blue.check.flagged = false;
  const normal = strategy.evaluate(lines, model).components;
  for (const key of ["heat", "gaps", "pairs", "blue"]) near(damped[key] * 2, normal[key]);
  for (const key of ["variation", "shape", "balance"]) near(damped[key], normal[key]);
  const check = strategy.analyse(history);
  assert.equal(check.red.check.flagged, false);
  assert.equal(check.blue.check.flagged, false);
});

test("hypergeometric mass handles repeated balls, odd and small counts; a triple has two edges", () => {
  const model = strategy.analyse(Array(100).fill({ reds: [1, 2, 3, 4, 5, 6], blue: 2 }));
  const line = { reds: [1, 2, 3, 18, 23, 32], blue: 4 };
  const stats = strategy.describe(line, model);
  assert.deepEqual([stats.odd, stats.small, stats.repeats, stats.adjacent, stats.sum], [3, 3, 3, 2, 79]);
  // P(K=3) / P(K=1), where 6 of 33 balls are from the last draw.
  near(stats.balance, (2 + (20 * 2925) / (6 * 80730)) / 3);
  near(stats.shape, ((10 * 20475) / (5 * 98280) + 1 / (1 + 23 ** 2 / 459)) / 2);
});

test("inclusion-exclusion counts distinct shape features across all three lines", () => {
  const a = [2, 1, 1, 2, 0], b = [3, 2, 1, 2, -1], c = [4, 3, 1, 2, 1];
  assert.equal(strategy.shapeCoverage(a, b, c), 11);
  assert.equal(strategy.shapeCoverage(a, a, a), 5);
  assert.equal(strategy.shapeCoverage(a, b, b), 8);
});

test("exact joint odds agree with all 1,107,568 red draws and 16 blue possibilities", () => {
  const { lines, odds } = strategy.select(history, fixed, rng(6));
  const group = new Int8Array(34).fill(3);
  lines.forEach((line, i) => line.reds.forEach((n) => { group[n] = i; }));
  const hits = [0, 0, 0, 0];
  let total = 0, regular = 0, withFortune = 0;
  function enumerate(start, remaining) {
    if (!remaining) {
      const max = Math.max(hits[0], hits[1], hits[2]);
      total += 16;
      regular += max >= 4 ? 16 : 3;
      withFortune += max >= 3 ? 16 : 3;
      return;
    }
    for (let n = start; n <= 34 - remaining; n++) {
      hits[group[n]]++;
      enumerate(n + 1, remaining - 1);
      hits[group[n]]--;
    }
  }
  enumerate(1, 6);
  assert.equal(total, 17721088);
  near(odds.regular, regular / total);
  near(odds.withFortune, withFortune / total);
  assert.throws(() => strategy.unionOdds([lines[0], lines[0], fixed]), /覆盖/);
});

test("search actually selects within the first 16 ranks of a common 128-pair sample", () => {
  const start = rng(845);
  const draws = history.slice(0, 300);
  const log = [];
  const original = strategy.select(draws, fixed, (lo, hi) => {
    const value = start(lo, hi);
    log.push([lo, hi, value]);
    return value;
  });
  assert.deepEqual(log.at(-1).slice(0, 2), [0, 15]);
  let previous = Infinity;
  for (let index = 0; index < 16; index++) {
    let cursor = 0;
    const selected = strategy.select(draws, fixed, () => {
      const value = log[cursor++][2];
      return cursor === log.length ? index : value;
    });
    assert.equal(cursor, log.length);
    assert.ok(selected.score <= previous);
    previous = selected.score;
    near(selected.score, strategy.evaluate(selected.lines, strategy.analyse(draws)).score);
    if (index === 15) near(selected.score, original.cutoff);
  }
});
