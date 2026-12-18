const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");

const APP_JS = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const ARCHIVE = vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, "..", "data", "ssq-strategy-history.js"), "utf8"),
);

function loadGeneratorApi(overrides = {}) {
  const noopElement = {
    addEventListener() {},
    append() {},
    classList: { toggle() {} },
    contains() { return true; },
    focus() {},
    getAttribute() { return "false"; },
    querySelector() { return noopElement; },
    setAttribute() {},
  };
  const context = {
    SsqStrategyHistory: ARCHIVE,
    document: {
      activeElement: noopElement,
      addEventListener() {},
      createElement() { return { ...noopElement }; },
      querySelector() { return noopElement; },
      querySelectorAll() { return []; },
    },
    HistoryUtils: {
      calculateWinningStats() { return { winCount: 0, totalAmount: 0, unresolvedAmountCount: 0 }; },
      evaluateLine() { return "未开奖"; },
      filterHistory(records) { return records; },
      matchedNumbers() { return { reds: [], blue: false }; },
      normalizePrizeRows() { return []; },
      paginateHistory(records) { return records; },
      recordTimestamp(record) { return Date.parse(record?.betAt || "") || 0; },
    },
    localStorage: {
      getItem() { return null; },
      setItem() {},
    },
  };
  const source = `${APP_JS.replace(/\nbindEvents\(\);[\s\S]*$/, "")}
globalThis.__testApi = {
  generateAiLines,
  strategyDraws,
  hotColdLine,
  pickTrendBlue,
  handleAiPick,
  randomInt,
  getBetIssue,
  handleBet,
  repairHistoryIssueMismatches,
  sampleConsecutivePattern,
  sampleRunZone,
  classifyConsecutiveReds,
  matchesConsecutiveTarget,
  generateRedsForTarget,
  shouldRefreshPendingDraw,
  mergeDrawSets,
  state,
};`;

  Object.assign(context, overrides);
  vm.runInNewContext(source, context);
  return context.__testApi;
}

function seededCrypto(seed = 12345) {
  return {
    getRandomValues(values) {
      values[0] = createHash("sha256").update(String(seed++)).digest().readUInt32LE(0);
      return values;
    },
  };
}

function assertStrategy(lines) {
  assert.equal(lines.length, 3);
  assert.equal(new Set(lines.map((line) => line.blue)).size, 3);
  for (const line of lines) {
    assert.equal(line.reds.length, 6);
    assert.ok(line.reds.every((num) => Number.isInteger(num) && num >= 1 && num <= 33));
    assert.deepEqual(Array.from(line.reds), Array.from(line.reds).sort((a, b) => a - b));
    assert.ok(Number.isInteger(line.blue) && line.blue >= 1 && line.blue <= 16);
  }
  assert.ok(lines.slice(0, 2).every((line) => line.type === "ai" && line.blue >= 2));
  assert.deepEqual(Array.from(lines[2].reds), [1, 14, 17, 18, 22, 26]);
  assert.equal(lines[2].blue, 1);
  assert.equal(lines[2].type, "fixed");
}

test("draw history prioritizes the live CORS-enabled source over cached history", () => {
  assert.match(APP_JS, /const LOCAL_DATA_URL = "\.\/data\/lottery_history\.json";/);
  assert.match(APP_JS, /const DATA_SOURCES = \[LOCAL_DATA_URL, DATA_URL, CDN_DATA_URL, LIVE_HTML_DATA_URL\];/);
  assert.match(APP_JS, /const REFRESH_DATA_SOURCES = \[LOCAL_DATA_URL, LIVE_HTML_DATA_URL\];/);
});

test("new draw balls take precedence without discarding synced prize metadata", () => {
  const { mergeDrawSets } = loadGeneratorApi();
  const old = { issue: "2026113", date: "2026-09-29", reds: [1, 2, 3, 4, 5, 6], blue: 7,
    poolMoney: 321000000, prizes: { 一等奖: 5000000 } };
  const live = { issue: "2026113", date: "2026-09-29", reds: [2, 4, 6, 8, 10, 12], blue: 9,
    poolMoney: 0, prizes: {} };
  const [merged] = mergeDrawSets([[old], [live]]);
  assert.deepEqual(Array.from(merged.reds), live.reds);
  assert.equal(merged.blue, 9);
  assert.equal(merged.poolMoney, old.poolMoney);
  assert.equal(merged.prizes.一等奖, 5000000);
});

test("pending results poll from 21:16, stop once the expected draw is present", () => {
  const { shouldRefreshPendingDraw, state } = loadGeneratorApi();
  state.latestDraw = { issue: "2026112", date: "2026-09-27" };
  assert.equal(shouldRefreshPendingDraw(Date.parse("2026-09-29T13:15:59Z")), false);
  assert.equal(shouldRefreshPendingDraw(Date.parse("2026-09-29T13:16:00Z")), true);
  state.loadingDraw = true;
  assert.equal(shouldRefreshPendingDraw(Date.parse("2026-09-29T13:16:30Z")), false);
  state.loadingDraw = false;
  state.latestDraw = { issue: "2026113", date: "2026-09-29" };
  assert.equal(shouldRefreshPendingDraw(Date.parse("2026-09-29T13:17:00Z")), false);
});

test("first line keeps weighted run shapes; reds can overlap and all blues stay distinct", () => {
  const { handleAiPick, classifyConsecutiveReds, strategyDraws, hotColdLine, state } = loadGeneratorApi({ crypto: seededCrypto() });
  const seenPatterns = new Set();
  const seenFirstBlues = new Set();
  let sawOverlap = false;
  const draws = strategyDraws();
  const expectedSecondReds = hotColdLine(draws, new Set([1])).reds;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    handleAiPick();
    const lines = state.currentLines;
    assertStrategy(lines);
    assert.equal(state.generatedLine, lines[0]);
    seenPatterns.add(classifyConsecutiveReds(lines[0].reds).patternId);
    seenFirstBlues.add(lines[0].blue);
    sawOverlap ||= lines[0].reds.some((n) => lines[1].reds.includes(n));
    assert.deepEqual(lines[1].reds, expectedSecondReds);
    assert.equal(lines[1].blue, hotColdLine(draws, new Set([1, lines[0].blue])).blue);
  }
  assert.equal(seenFirstBlues.size, 15);
  assert.ok(sawOverlap);
  for (const pattern of ["none", "onePair", "twoPairs", "oneTriple"]) assert.ok(seenPatterns.has(pattern));
});

test("first and fixed lines ignore history; scoring merges by issue, preferring verified live rows", () => {
  const left = loadGeneratorApi({ crypto: seededCrypto() });
  const right = loadGeneratorApi({ crypto: seededCrypto() });
  const history = [{ issue: "2026082", lines: [{ reds: [2, 4, 6, 8, 10, 12], blue: 2 }] }];
  right.state.draws = [
    { issue: "2026145", reds: [2, 3, 4, 5, 6, 7], blue: 16 },
    { issue: "2026146", reds: [13, 15, 17, 19, 21, 23], blue: 12 },
    { issue: "2026147", reds: [2, 2, 4, 5, 6, 7], blue: 17 },
  ];
  right.state.history = structuredClone(history);
  const draws = right.strategyDraws();
  assert.equal(draws.length, 3543);
  assert.equal(draws[0].issue, "2026146");
  assert.equal(draws[1].blue, 16);
  assert.equal(right.strategyDraws([], ARCHIVE).length, 3542);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const a = left.generateAiLines(), b = right.generateAiLines();
    assert.equal(JSON.stringify([a[0],a[2]]), JSON.stringify([b[0],b[2]]));
  }
  assert.deepEqual(right.state.history, history);
});

test("second line honors every red filter on the actual latest 10 draws", () => {
  const api = loadGeneratorApi();
  const draws = api.strategyDraws();
  const recent = draws.slice(0, 10);
  assert.equal(recent[0].issue, "2026145");
  const line = api.hotColdLine(draws, new Set([1]));
  const count = (n) => recent.filter((draw) => draw.reds.includes(n)).length;
  const hot = line.reds.filter((n) => count(n) >= 3).length;
  const cold = line.reds.filter((n) => count(n) === 0).length;
  assert.ok(hot >= 2 && hot <= 3);
  assert.ok(cold <= 1);
  const zoneCounts = [1, 12, 23].map((low) => line.reds.filter((n) => n >= low && n < low + 11).length);
  assert.ok(["2,2,2", "1,2,3"].includes(zoneCounts.sort().join(",")));
  const odds = line.reds.filter((n) => n % 2).length;
  const smalls = line.reds.filter((n) => n <= 16).length;
  assert.ok(odds >= 2 && odds <= 4);
  assert.ok(smalls >= 2 && smalls <= 4);
  assert.equal(api.classifyConsecutiveReds(line.reds).patternId, "onePair");
  const repeats = line.reds.filter((n) => recent[0].reds.includes(n)).length;
  assert.ok(repeats >= 1 && repeats <= 2);
  const sum = line.reds.reduce((a, b) => a + b, 0);
  assert.ok(sum >= 90 && sum <= 130);
  // Records outside the ten-draw window cannot change the red result.
  assert.deepEqual(api.hotColdLine(recent, new Set([1])).reds, line.reds);
});

test("blue reverses a run of three or more, rotates away from the latest hot ball, and honors exclusions", () => {
  const { pickTrendBlue } = loadGeneratorApi();
  const mk = (values) => values.map((blue) => ({blue}));
  const streak = mk([2, 4, 6, 2, 3, 9, 11, 13, 15, 16]);
  const result = pickTrendBlue(streak, new Set([1, 3]));
  assert.equal(result, 9);
  assert.equal(pickTrendBlue(mk([2, 4, 2, 5, 4, 6, 8, 7, 9, 10]), new Set([1])), 5);
  assert.equal(pickTrendBlue(mk([2, 3, 4, 4, 6, 6, 8, 9, 10, 11]), new Set([1, 4])), 6);
  assert.equal(pickTrendBlue(mk([2, 4, 5, 4, 4, 6, 8, 7, 9, 10]), new Set([1])), 4);
});

test("strict red filters do not degrade to an unqualified line", () => {
  const { hotColdLine } = loadGeneratorApi();
  const draws = Array.from({length: 10}, () => ({ reds: [1, 2, 3, 4, 5, 6], blue: 2 }));
  assert.throws(() => hotColdLine(draws, new Set([1])), /未降级为随机/);
});

test("insufficient history does not silently return random or keep stale picks", () => {
  const { handleAiPick, state } = loadGeneratorApi({ SsqStrategyHistory: [] });
  state.currentLines = [{ reds: [1, 2, 3, 4, 5, 6], blue: 2 }];
  handleAiPick();
  assert.equal(state.currentLines.length, 0);
  assert.equal(state.generatedLine, null);
  assert.match(state.generationError, /最近 10 期/);
});

test("pattern weights use the requested ten-thousandth boundaries", () => {
  const rolls = [1, 3486, 7913, 8961, 8984, 9895, 9995];
  const expected = ["none", "onePair", "twoPairs", "threePairs", "oneTriple", "oneQuad", "oneQuint"];
  rolls.forEach((roll, index) => {
    const { sampleConsecutivePattern } = loadGeneratorApi({
      crypto: { getRandomValues(values) { values[0] = roll - 1; } },
    });
    assert.equal(sampleConsecutivePattern().id, expected[index]);
  });
});

test("run zones use the exact historical occurrence weights", () => {
  const cases = [
    [2, [1, 739, 1439, 2170], ["low", "mid", "high", "cross"]],
    [3, [1, 85, 191, 273], ["low", "mid", "high", "cross"]],
    [4, [1, 10, 18, 27], ["low", "mid", "high", "cross"]],
    [5, [1, 2], ["low", "cross"]],
  ];
  cases.forEach(([runLength, rolls, expected]) => {
    rolls.forEach((roll, index) => {
      const { sampleRunZone } = loadGeneratorApi({
        crypto: { getRandomValues(values) { values[0] = roll - 1; } },
      });
      assert.equal(sampleRunZone(runLength), expected[index]);
    });
  });
});

test("red construction honors every supported consecutive structure", () => {
  const api = loadGeneratorApi({ crypto: seededCrypto(7000) });
  const targets = [
    { patternId: "none", runLength: 1, runCount: 0, zones: [] },
    { patternId: "onePair", runLength: 2, runCount: 1, zones: ["low"] },
    { patternId: "twoPairs", runLength: 2, runCount: 2, zones: ["low", "mid"] },
    { patternId: "threePairs", runLength: 2, runCount: 3, zones: ["low", "mid", "high"] },
    { patternId: "oneTriple", runLength: 3, runCount: 1, zones: ["cross"] },
    { patternId: "oneQuad", runLength: 4, runCount: 1, zones: ["mid"] },
    { patternId: "oneQuint", runLength: 5, runCount: 1, zones: ["cross"] },
  ];
  targets.forEach((target) => {
    const reds = api.generateRedsForTarget(target);
    assert.ok(reds, `failed to construct ${target.patternId}`);
    assert.equal(api.matchesConsecutiveTarget(reds, target), true);
  });
});

test("integer sampling rejects the partial crypto bucket", () => {
  const values = [4294967295, 26, 0];
  const { randomInt } = loadGeneratorApi({
    crypto: { getRandomValues(array) { array[0] = values.shift(); return array; } },
  });
  assert.equal(randomInt(0, 26), 26);
  assert.equal(randomInt(2, 16), 2);
  assert.equal(values.length, 0);
});

test("generation supports browsers without crypto and returns fresh fixed reds", () => {
  const { generateAiLines } = loadGeneratorApi();
  const first = generateAiLines();
  assertStrategy(first);
  first[2].reds[0] = 33;
  assertStrategy(generateAiLines());
});

test("bet issue is not calculated before latest draw data is loaded", () => {
  const { getBetIssue, state } = loadGeneratorApi();

  state.latestDraw = null;

  assert.equal(getBetIssue(Date.parse("2026-07-17T12:00:00+08:00")), "");
});

test("bet issue uses the synced latest draw for the next draw", () => {
  const { getBetIssue, state } = loadGeneratorApi();

  state.latestDraw = { issue: "2026081", date: "2026-07-16" };
  state.draws = [{ issue: "2026081", date: "2026-07-16", reds: [1, 2, 3, 4, 5, 6], blue: 7 }];

  assert.equal(getBetIssue(Date.parse("2026-07-17T12:00:00+08:00")), "2026082");
});

test("saved fallback issue is repaired after draw data loads", () => {
  const { repairHistoryIssueMismatches, state } = loadGeneratorApi();

  state.latestDraw = { issue: "2026081", date: "2026-07-16" };
  state.draws = [
    { issue: "2026081", date: "2026-07-16", reds: [1, 2, 3, 4, 5, 6], blue: 7 },
    { issue: "2026061", date: "2026-05-31", reds: [1, 2, 3, 4, 5, 6], blue: 7 },
  ];
  state.history = [
    {
      id: "bad",
      issue: "2026061",
      betAt: "2026-07-17T12:00:00+08:00",
      lines: [{ reds: [1, 14, 17, 18, 22, 26], blue: 1 }],
    },
    {
      id: "legit",
      issue: "2026061",
      betAt: "2026-05-31T12:00:00+08:00",
      lines: [{ reds: [1, 2, 3, 4, 5, 6], blue: 7 }],
    },
  ];

  assert.equal(repairHistoryIssueMismatches(), true);
  assert.equal(state.history.find((record) => record.id === "bad").issue, "2026082");
  assert.equal(state.history.find((record) => record.id === "legit").issue, "2026061");
});

test("bet history is not saved before latest draw data is loaded", () => {
  const { handleBet, state } = loadGeneratorApi();

  state.latestDraw = null;
  state.loadingDraw = true;
  state.currentLines = [{ reds: [1, 14, 17, 18, 22, 26], blue: 1, type: "fixed" }];

  handleBet();

  assert.equal(state.history.length, 0);
});
