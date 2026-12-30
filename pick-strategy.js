// Inputs are validated, de-duplicated and ordered newest first by strategyDraws.
// The scores describe how a ticket is constructed, not its chance of winning.
(function exposePickStrategy(root) {
  "use strict";

  const WINDOWS = [10, 30, 60, 100];
  const CANDIDATES = 128;
  const SHORTLIST = 16;
  const RED_P = 6 / 33;
  const BLUE_P = 1 / 16;
  const REDS = Array.from({ length: 33 }, (_, i) => i + 1);
  const BLUES = Array.from({ length: 16 }, (_, i) => i + 1);

  function choose(n, k) {
    if (k < 0 || k > n) return 0;
    let value = 1;
    for (let i = 1; i <= k; i++) value = value * (n - i + 1) / i;
    return value;
  }

  // Relative masses give soft preferences for common shapes, never hard exclusions.
  function relativeMass(count) {
    const counts = Array.from({ length: 7 }, (_, k) => count(k));
    const peak = Math.max(...counts);
    return counts.map((v) => v / peak);
  }

  function hypergeometric(successes) {
    return relativeMass((k) => choose(successes, k) * choose(33 - successes, 6 - k));
  }

  const oddMass = hypergeometric(17);
  const smallMass = hypergeometric(16);
  const repeatMass = hypergeometric(6);
  // a adjacent pairs imply 6-a runs. First partition six balls into runs,
  // then place them with mandatory gaps. A triple counts as two adjacent pairs.
  const adjacentMass = relativeMass((a) => choose(5, a) * choose(28, 6 - a));
  const SUM_SD = Math.sqrt(6 * (33 - 6) * (33 + 1) / 12);

  // Pearson goodness-of-fit, upper 1% critical values for 32 and 15 df.
  // Red numbers within a draw are sampled without replacement. The covariance
  // on the zero-sum subspace has scale (33-6)/(33-1) relative to multinomial.
  function frequencyCheck(hits, n, k) {
    const size = hits.length - 1;
    const expected = n * k / size;
    if (expected < 5) return { statistic: null, flagged: false };
    let statistic = 0;
    for (let i = 1; i <= size; i++) statistic += (hits[i] - expected) ** 2 / expected;
    statistic *= (size - 1) / (size - k);
    return { statistic, flagged: statistic > (size === 33 ? 53.4858 : 30.5779) };
  }

  // Geometric survival P(missed at least g draws) = (1-p)^g.
  // Use the midpoint of the probability interval, including the right-censored
  // interval when the number wasn't seen at all. No bonus for being overdue.
  function gapBand(gap, p, n) {
    const midpoint = (1 - p) ** gap * (gap === n ? 0.5 : 1 - p / 2);
    // Compare the survival probability directly: 1 - a tiny tail rounds to 1.
    if (midpoint > 2 / 3) return 0;
    return midpoint > 1 / 3 ? 1 : 2;
  }

  function ballStats(draws, blue, windows) {
    const size = blue ? 16 : 33;
    const k = blue ? 1 : 6;
    const p = k / size;
    const hits = Array(size + 1).fill(0);
    const heat = Array(size + 1).fill(0);
    const gaps = Array(size + 1).fill(draws.length);
    draws.forEach((draw, index) => {
      for (const ball of blue ? [draw.blue] : draw.reds) {
        if (!hits[ball]) gaps[ball] = index;
        hits[ball]++;
      }
      const w = index + 1;
      if (!windows.includes(w)) return;
      const sd = Math.sqrt(w * p * (1 - p));
      // Overlapping windows: mean binomial z is a ranking, not a p-value.
      for (let ball = 1; ball <= size; ball++) {
        heat[ball] += (hits[ball] - w * p) / sd / windows.length;
      }
    });
    return {
      heat, gaps, bands: gaps.map((gap) => gapBand(gap, p, draws.length)),
      check: frequencyCheck(hits, draws.length, k),
    };
  }

  function analyse(history) {
    const draws = history.slice(0, 300);
    const windows = WINDOWS.filter((w) => w <= draws.length);
    if (!windows.length) throw new Error("选号需要最近 10 期开奖记录，数据暂未加载完整");
    const red = ballStats(draws, false, windows);
    const blue = ballStats(draws, true, windows);
    // Each specific red-blue pair occurs with probability 1/88 per draw.
    // Approximate the marginal counts only, never assume the six are independent.
    const pairWindow = Math.min(draws.length, 100);
    const pairs = Array.from({ length: 17 }, () => new Uint8Array(34));
    for (const draw of draws.slice(0, pairWindow)) {
      for (const r of draw.reds) pairs[draw.blue][r]++;
    }
    const lambda = pairWindow * RED_P * BLUE_P;
    const zero = Math.exp(-lambda);
    return {
      issue: draws[0].issue, n: draws.length, windows, latest: new Set(draws[0].reds),
      red, blue, pairs, pairWindow, pairTarget: [zero, lambda * zero, 1 - (1 + lambda) * zero],
    };
  }

  function twoFromEach(groups, randomInt) {
    const result = [];
    for (const group of groups) {
      const i = randomInt(0, group.length - 1);
      const j = randomInt(0, group.length - 2);
      result.push(group[i], group[j >= i ? j + 1 : j]);
    }
    return result.sort((a, b) => a - b);
  }

  function heatGroups(pool, scores, randomInt) {
    // Shuffle only equal ranks, so a tie at a boundary never favors low numbers.
    const ranked = [...pool].sort((a, b) => scores[a] - scores[b]);
    for (let i = 0; i < ranked.length;) {
      let end = i + 1;
      while (end < ranked.length && scores[ranked[end]] === scores[ranked[i]]) end++;
      for (let j = end - 1; j > i; j--) {
        const other = randomInt(i, j);
        [ranked[j], ranked[other]] = [ranked[other], ranked[j]];
      }
      i = end;
    }
    return [ranked.slice(0, 7), ranked.slice(7, 14), ranked.slice(14)];
  }

  // 1 - total variation between the observed six categories and their target.
  function similarity(counts, target) {
    return 1 - counts.reduce((sum, count, i) => sum + Math.abs(count / 6 - target[i]), 0) / 2;
  }

  function describe(line, model) {
    let odd = 0, small = 0, repeats = 0, adjacent = 0, sum = 0, heat = 0;
    const gaps = [0, 0, 0], pairs = [0, 0, 0];
    for (let i = 0; i < 6; i++) {
      const r = line.reds[i];
      odd += r % 2;
      small += Number(r <= 16);
      repeats += Number(model.latest.has(r));
      adjacent += Number(i > 0 && line.reds[i - 1] === r - 1);
      sum += r;
      heat += model.red.heat[r];
      gaps[model.red.bands[r]]++;
      pairs[Math.min(2, model.pairs[line.blue][r])]++;
    }
    const z = (sum - 102) / SUM_SD;
    return {
      odd, small, repeats, adjacent, sum, gaps, pairs,
      features: [odd, small, repeats, adjacent, Math.round(z)],
      balance: (oddMass[odd] + smallMass[small] + repeatMass[repeats]) / 3,
      shape: (adjacentMass[adjacent] + 1 / (1 + z * z)) / 2,
      heat: 1 / (1 + Math.abs(heat / 6)),
      gapMix: similarity(gaps, [1 / 3, 1 / 3, 1 / 3]),
      pairMix: similarity(pairs, model.pairTarget),
    };
  }

  // Inclusion-exclusion for the union of three tagged feature sets: odd count,
  // small count, repeats, adjacent pairs and rounded sum z. This rewards distinct
  // shapes. The actual prize probability is constant for disjoint tickets.
  function shapeCoverage(a, b, c) {
    let union = 3 * a.length;
    for (let i = 0; i < a.length; i++) {
      const ab = a[i] === b[i], ac = a[i] === c[i], bc = b[i] === c[i];
      union -= Number(ab) + Number(ac) + Number(bc) - Number(ab && ac);
    }
    return union;
  }

  function evaluate(lines, model, fixedStats) {
    const a = describe(lines[0], model), b = describe(lines[1], model);
    const fixed = fixedStats || describe(lines[2], model);
    const coverage = shapeCoverage(a.features, b.features, fixed.features);
    const blues = lines.map((l) => l.blue);
    const blueSpread = (new Set(blues.map((n) => model.blue.bands[n])).size - 1) / 2;
    const blueBalance = 1 / (1 + Math.abs(blues.reduce((sum, n) => sum + model.blue.heat[n], 0) / 3));
    // Equal preference per component. If a frequency check flags an imbalance,
    // halve the influence of that history instead of exploiting apparent bias.
    const redWeight = model.red.check.flagged ? 0.5 : 1;
    const blueWeight = model.blue.check.flagged ? 0.5 : 1;
    const components = {
      balance: (a.balance + b.balance) / 2,
      shape: (a.shape + b.shape) / 2,
      heat: redWeight * (a.heat + b.heat) / 2,
      gaps: redWeight * (a.gapMix + b.gapMix) / 2,
      pairs: Math.min(redWeight, blueWeight) * (a.pairMix + b.pairMix) / 2,
      blue: blueWeight * (blueSpread + blueBalance) / 2,
      variation: (coverage - 5) / 10,
    };
    const score = Object.values(components).reduce((sum, v) => sum + v, 0);
    return { lines, score, components, coverage, stats: [a, b] };
  }

  // Only valid under the fixed 18-red / 3-blue coverage contract. A common
  // red-only win needs >= 4 hits. With the optional 3-red award, two lines
  // can win on the same draw in C(6,3)^2 ways per pair; three cannot.
  function unionOdds(lines) {
    if (lines.length !== 3 || new Set(lines.flatMap((l) => l.reds)).size !== 18 ||
        new Set(lines.map((l) => l.blue)).size !== 3) {
      throw new Error("三注号码覆盖校验失败，请重新选号");
    }
    const redDraws = choose(33, 6);
    const fourPlus = choose(6, 4) * choose(27, 2) + choose(6, 5) * 27 + 1;
    const threePlus = fourPlus + choose(6, 3) * choose(27, 3);
    const union = (redWins) => (3 * redDraws + 13 * redWins) / (16 * redDraws);
    return {
      regular: union(3 * fourPlus),
      withFortune: union(3 * threePlus - choose(3, 2) * choose(6, 3) ** 2),
    };
  }

  function select(history, fixed, randomInt) {
    const model = analyse(history);
    const fixedLine = { reds: [...fixed.reds], blue: fixed.blue, type: "fixed" };
    const fixedStats = describe(fixedLine, model);
    const pool = REDS.filter((r) => !fixed.reds.includes(r));
    const zones = [[], [], []];
    for (const r of pool) zones[Math.floor((r - 1) / 11)].push(r);
    const blues = BLUES.filter((b) => b !== fixed.blue);
    const candidates = [];
    // Monte Carlo search over complete pairs. Estimate the top eighth of the
    // preference distribution and pick uniformly within it. No simulated wins
    // or later draws steer the search.
    for (let i = 0; i < CANDIDATES; i++) {
      const first = twoFromEach(zones, randomInt);
      const rest = pool.filter((n) => !first.includes(n));
      const second = twoFromEach(heatGroups(rest, model.red.heat, randomInt), randomInt);
      const u = randomInt(0, blues.length - 1), v = randomInt(0, blues.length - 2);
      const lines = [
        { reds: first, blue: blues[u], type: "ai" },
        { reds: second, blue: blues[v >= u ? v + 1 : v], type: "ai" },
        fixedLine,
      ];
      candidates.push(evaluate(lines, model, fixedStats));
    }
    candidates.sort((a, b) => b.score - a.score);
    const picked = candidates[randomInt(0, SHORTLIST - 1)];
    return {
      ...picked, odds: unionOdds(picked.lines), issue: model.issue, n: model.n, windows: model.windows,
      checks: [model.red.check, model.blue.check],
      blueGaps: picked.lines.map((line) => model.blue.gaps[line.blue]),
      sampled: CANDIDATES, shortlisted: SHORTLIST, cutoff: candidates[SHORTLIST - 1].score,
    };
  }

  const api = { analyse, select, describe, evaluate, shapeCoverage, unionOdds, heatGroups, twoFromEach };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PickStrategy = api;
})(globalThis);
