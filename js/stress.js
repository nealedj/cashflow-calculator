/* Stress testing: Monte Carlo simulation plus named deterministic scenarios,
   both driven through the same yearly engine via a returnsFn. */
'use strict';

const STRESS = (() => {

  /* Deterministic, seedable RNG (mulberry32) so results are reproducible
     for a given plan. */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gaussPair(rand) {
    const u = Math.max(rand(), 1e-12), v = rand();
    const m = Math.sqrt(-2 * Math.log(u));
    return [m * Math.cos(2 * Math.PI * v), m * Math.sin(2 * Math.PI * v)];
  }

  function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  /* ---- Monte Carlo ------------------------------------------------------ */

  function monteCarlo(state, runs) {
    const A = state.assumptions;
    runs = runs || A.mcRuns || 500;
    const rand = rng(0xC0FFEE);

    // horizon from a deterministic pass
    const base = ENGINE.simulate(state);
    const H = base.rows.length;

    const wealthByYear = Array.from({ length: H }, () => []);
    let successes = 0;
    const depletionAges = [];
    const finals = [];

    for (let run = 0; run < runs; run++) {
      // pre-generate the return path: one common equity shock per year,
      // independent cash and inflation shocks
      const path = [];
      for (let t = 0; t < H; t++) {
        const [z1, z2] = gaussPair(rand);
        const [z3] = gaussPair(rand);
        const eq = z1;
        const inflation = Math.max(-0.02, Math.min(0.15, A.inflation / 100 + (A.inflationVol / 100) * z3));
        path.push({
          pension: A.returns.pension.mean / 100 + (A.returns.pension.vol / 100) * eq,
          isa: A.returns.isa.mean / 100 + (A.returns.isa.vol / 100) * eq,
          gia: A.returns.gia.mean / 100 + (A.returns.gia.vol / 100) * eq,
          cash: Math.max(0, A.returns.cash.mean / 100 + (A.returns.cash.vol / 100) * z2),
          inflation,
        });
      }
      const res = ENGINE.simulate(state, { returnsFn: (t) => path[Math.min(t, H - 1)] });
      if (res.summary.success) successes++;
      if (res.summary.firstUnmetYear !== null) {
        const t = res.summary.firstUnmetYear - state.settings.startYear;
        depletionAges.push((+state.people[0].age) + t);
      }
      finals.push(res.summary.finalWealthReal);
      res.rows.forEach((row, t) => {
        if (t < H) wealthByYear[t].push(res.totalWealth(row) / row.cumInfl);
      });
    }

    const bands = { p10: [], p25: [], p50: [], p75: [], p90: [] };
    wealthByYear.forEach(vals => {
      vals.sort((a, b) => a - b);
      bands.p10.push(percentile(vals, 0.10));
      bands.p25.push(percentile(vals, 0.25));
      bands.p50.push(percentile(vals, 0.50));
      bands.p75.push(percentile(vals, 0.75));
      bands.p90.push(percentile(vals, 0.90));
    });
    finals.sort((a, b) => a - b);
    depletionAges.sort((a, b) => a - b);

    return {
      runs,
      years: base.rows.map(r => r.year),
      successRate: successes / runs,
      bands,
      medianFinal: percentile(finals, 0.5),
      p10Final: percentile(finals, 0.1),
      depletionAges,
      earliestDepletionAge: depletionAges.length ? depletionAges[0] : null,
      medianDepletionAge: depletionAges.length ? percentile(depletionAges, 0.5) : null,
      baseline: base,
    };
  }

  /* ---- named scenarios --------------------------------------------------- */

  function scenarios(state) {
    const A = state.assumptions;
    const det = {
      pension: A.returns.pension.mean / 100,
      isa: A.returns.isa.mean / 100,
      gia: A.returns.gia.mean / 100,
      cash: A.returns.cash.mean / 100,
      inflation: A.inflation / 100,
    };
    const shift = (d, eq = 0, infl = 0) => ({
      pension: d.pension + eq, isa: d.isa + eq, gia: d.gia + eq,
      cash: d.cash, inflation: d.inflation + infl,
    });

    const list = [
      { name: 'Baseline', desc: 'Your central assumptions', opts: {} },
      {
        name: 'Early crash', desc: '−30% markets in year 1, −10% in year 2, then normal',
        opts: { returnsFn: (t) => t === 0 ? shift(det, -0.30 - det.pension) : t === 1 ? shift(det, -0.10 - det.pension) : det },
      },
      {
        name: 'Low returns', desc: 'All investment returns 2% lower for good',
        opts: { returnsFn: () => shift(det, -0.02) },
      },
      {
        name: 'High inflation', desc: 'Inflation 3% higher for the first 10 years',
        opts: { returnsFn: (t) => t < 10 ? shift(det, 0, 0.03) : det },
      },
      {
        name: 'Long life', desc: 'Both of you live 5 years longer than planned',
        opts: { planToAgeDelta: 5 },
      },
      {
        name: 'Crash + inflation', desc: '−30% in year 1 and 3% extra inflation for 5 years',
        opts: { returnsFn: (t) => t === 0 ? shift(det, -0.30 - det.pension, 0.03) : t < 5 ? shift(det, 0, 0.03) : det },
      },
    ];

    return list.map(sc => {
      const res = ENGINE.simulate(state, sc.opts);
      const t = res.summary.firstUnmetYear !== null ? res.summary.firstUnmetYear - state.settings.startYear : null;
      return {
        name: sc.name, desc: sc.desc,
        success: res.summary.success,
        unmet: res.summary.totalUnmet,
        depletionAge: t !== null ? (+state.people[0].age) + t : null,
        finalWealthReal: res.summary.finalWealthReal,
        minWealthReal: res.summary.minWealthReal,
      };
    });
  }

  return { monteCarlo, scenarios };
})();

if (typeof module !== 'undefined') module.exports = STRESS;
