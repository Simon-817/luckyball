const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const PickStrategy = require("../pick-strategy");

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
    PickStrategy,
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
  renderPickDetails,
  handleAiPick,
  makeCurrentLine,
  randomInt,
  getBetIssue,
  handleBet,
  repairHistoryIssueMismatches,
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
      // Repeatable xorshift32 for test fixtures only.
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      values[0] = seed >>> 0;
      return values;
    },
  };
}

function assertStrategy(lines) {
  assert.equal(lines.length, 3);
  assert.equal(new Set(lines.flatMap((line) => line.reds)).size, 18);
  for (const start of [1, 12, 23]) {
    assert.equal(lines[0].reds.filter((n) => n >= start && n < start + 11).length, 2);
  }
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

test("repeated picks cover 18 reds, preserve the fixed line and vary both AI lines", () => {
  const { handleAiPick, state } = loadGeneratorApi({ crypto: seededCrypto() });
  const blueSets = [new Set(), new Set()];
  const redSets = [new Set(), new Set()];
  for (let i = 0; i < 200; i += 1) {
    handleAiPick();
    assertStrategy(state.currentLines);
    assert.equal(state.generatedLine, state.currentLines[0]);
    for (const j of [0, 1]) {
      blueSets[j].add(state.currentLines[j].blue);
      redSets[j].add(state.currentLines[j].reds.join(","));
    }
  }
  for (const set of blueSets) assert.equal(set.size, 15);
  for (const set of redSets) assert.ok(set.size > 180);
});

test("the rendered strategy labels match the three lines and retain every ball", () => {
  const api = loadGeneratorApi({
    crypto: seededCrypto(),
    document: {
      querySelector() { return {}; },
      querySelectorAll() { return []; },
      createElement() {
        return { children: [], append(...nodes) { this.children.push(...nodes); } };
      },
    },
  });
  const labels = ["第1注（分区）", "第2注（冷热）", "第3注（固定）"];
  api.generateAiLines().forEach((line, index) => {
    const [label, row] = api.makeCurrentLine(line, index).children;
    assert.equal(label.textContent, labels[index]);
    assert.deepEqual(row.children.map((node) => Number(node.textContent)), [...line.reds, line.blue]);
  });
});

test("both generated lines use history, the fixed line stays identical and verified live rows win", () => {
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
  const changed = [false, false];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const a = left.generateAiLines(), b = right.generateAiLines();
    assert.deepEqual([...a[2].reds], [...b[2].reds]);
    assert.equal(a[2].blue, b[2].blue);
    for (const j of [0, 1]) changed[j] ||= a[j].reds.join() !== b[j].reds.join();
  }
  assert.deepEqual(changed, [true, true]);
  assert.deepEqual(right.state.history, history);
});

test("standardized heat uses only completed 10/30/60/100 windows, newest draws first", () => {
  const { strategyDraws } = loadGeneratorApi();
  const redHeatScores = (draws) => PickStrategy.analyse(draws).red.heat;
  const draws = strategyDraws();
  const p = 6 / 33;
  for (const size of [10, 29, 30, 59, 60, 61, 99, 100, 300, draws.length]) {
    const scores = redHeatScores(draws.slice(0, size));
    const windows = [10, 30, 60, 100].filter((w) => w <= size);
    for (let n = 1; n <= 33; n += 1) {
      const z = windows.map((w) => {
        const k = draws.slice(0, w).filter((d) => d.reds.includes(n)).length;
        return (k - w * p) / Math.sqrt(w * p * (1 - p));
      });
      assert.ok(Math.abs(scores[n] - z.reduce((a, b) => a + b, 0) / z.length) < 1e-12);
    }
  }
  assert.throws(() => redHeatScores(draws.slice(0, 9)), /最近 10 期/);
});

test("second line draws two from each relative heat rank after excluding the other lines", () => {
  const api = loadGeneratorApi({ crypto: seededCrypto(10) });
  const pool = Array.from({ length: 21 }, (_, i) => i + 2);
  const scores = Array.from({ length: 34 }, (_, n) => -n);
  const seen = new Set();
  for (let i = 0; i < 100; i += 1) {
    const reds = PickStrategy.twoFromEach(PickStrategy.heatGroups(pool, scores, api.randomInt), api.randomInt);
    for (const start of [2, 9, 16]) {
      assert.equal(reds.filter((r) => r >= start && r < start + 7).length, 2);
    }
    reds.forEach((n) => seen.add(n));
  }
  assert.equal(seen.size, 21);
  const heat = PickStrategy.analyse(api.strategyDraws()).red.heat;
  for (let i = 0; i < 25; i += 1) {
    const [first, second, fixed] = api.generateAiLines();
    const eligible = heat.slice(1).filter((_, i) =>
      !first.reds.includes(i + 1) && !fixed.reds.includes(i + 1)).sort((a, b) => a - b);
    const chosen = second.reds.map((n) => heat[n]).sort((a, b) => a - b);
    // Boundary ties may be assigned to either adjacent rank.
    for (let rank = 0; rank < 3; rank += 1) {
      assert.ok(chosen[rank * 2] >= eligible[rank * 7]);
      assert.ok(chosen[rank * 2 + 1] <= eligible[rank * 7 + 6]);
    }
  }
});

test("equal scores are shuffled before splitting, not tied to low/mid/high numbers", () => {
  const api = loadGeneratorApi({ crypto: seededCrypto(120) });
  const pool = Array.from({ length: 21 }, (_, i) => i + 1);
  const scores = Array(34).fill(0);
  const picks = Array.from({ length: 40 }, () => PickStrategy.twoFromEach(PickStrategy.heatGroups(pool, scores, api.randomInt), api.randomInt));
  assert.ok(picks.some((reds) => reds.filter((n) => n <= 7).length > 2));
  assert.equal(pool.join(","), Array.from({ length: 21 }, (_, i) => i + 1).join(","));
});

test("extreme repeat history still produces three disjoint lines without mutating draws", () => {
  const api = loadGeneratorApi({ crypto: seededCrypto(), SsqStrategyHistory: [] });
  api.state.draws = Array.from({ length: 10 }, (_, i) => ({
    issue: String(2026001 + i), reds: [1, 14, 17, 18, 22, 26], blue: 1,
  }));
  const snapshot = structuredClone(api.state.draws);
  assertStrategy(api.generateAiLines());
  assert.deepEqual(api.state.draws, snapshot);
});

test("insufficient history does not silently return random or keep stale picks", () => {
  const { handleAiPick, state } = loadGeneratorApi({ SsqStrategyHistory: [] });
  state.currentLines = [{ reds: [1, 2, 3, 4, 5, 6], blue: 2 }];
  handleAiPick();
  assert.equal(state.currentLines.length, 0);
  assert.equal(state.generatedLine, null);
  assert.equal(state.pickDetails, null);
  assert.match(state.generationError, /最近 10 期/);
});

test("rolling historical windows use only past draws and retain all portfolio constraints", () => {
  const api = loadGeneratorApi({ crypto: seededCrypto(1987), SsqStrategyHistory: [] });
  const draws = api.strategyDraws([], ARCHIVE).reverse();
  for (let i = 60; i < draws.length; i += 1) {
    api.state.draws = draws.slice(Math.max(0, i - 300), i);
    assertStrategy(api.generateAiLines());
    assert.equal(api.state.pickDetails.issue, draws[i - 1].issue);
    assert.ok(Number.isFinite(api.state.pickDetails.score));
  }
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


test("pick explanation is tied to the current generation and resets on errors", () => {
  const elements = new Map();
  function element() {
    return {
      children: [],
      set innerHTML(text) { if (!text) this.children.length = 0; },
      append(...items) { this.children.push(...items); },
      setAttribute() {},
    };
  }
  const api = loadGeneratorApi({
    crypto: seededCrypto(67), SsqStrategyHistory: [],
    document: {
      querySelector(key) {
        if (!elements.has(key)) elements.set(key, element());
        return elements.get(key);
      },
      querySelectorAll() { return []; },
      createElement: element,
    },
  });
  const details = elements.get("#pickDetails");
  const summary = () => elements.get("#pickExplanation").children.map((p) => p.textContent).join(" ");
  api.renderPickDetails();
  assert.equal(details.hidden, true);
  api.state.draws = api.strategyDraws([], ARCHIVE);
  api.handleAiPick();
  assert.equal(details.hidden, false);
  assert.match(summary(), /2026145/);
  for (const word of ["二项", "几何分布", "泊松", "超几何", "容斥", "卡方", "128", "16"]) {
    assert.ok(summary().includes(word));
  }
  for (const s of api.state.pickDetails.stats) assert.ok(summary().includes("和值 " + s.sum));
  api.state.draws = [];
  api.handleAiPick();
  assert.equal(details.hidden, true);
  assert.equal(summary(), "");
  assert.equal(api.state.pickDetails, null);
});
