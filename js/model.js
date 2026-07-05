/* Plan data model: defaults, example plan, localStorage persistence,
   import/export. No personal figures are shipped — the example plan is
   illustrative and everything is editable and stored only in the browser. */
'use strict';

const MODEL = (() => {

  const STORAGE_KEY = 'cashflow-plan-v1';
  const THIS_YEAR = new Date().getFullYear();

  let idSeq = 1;
  const uid = () => 'id' + (idSeq++) + '_' + Math.random().toString(36).slice(2, 7);

  function defaultPerson(name) {
    return {
      id: uid(), name,
      age: 45, retireAge: 60, planToAge: 95,
      salary: 50000,
      pensionContribPct: 8, employerContribPct: 5,
      dcAccessAge: TAX.DEFAULTS.dcMinAccessAge,
      statePension: { include: true, amount: TAX.DEFAULTS.fullNewStatePension, startAge: TAX.DEFAULTS.statePensionAge },
      dcBalance: 150000,
      dbPensions: [],   // {id, name, amount, startAge, indexation, fixedRate, survivorPct}
      isaBalance: 40000,
      giaBalance: 0, giaCostBasis: 0,
      cashBalance: 15000,
      gilts: [],        // {id, name, nominal, coupon, maturityYear}
    };
  }

  function defaultState() {
    return {
      version: 1,
      settings: {
        startYear: THIS_YEAR,
        displayReal: true,
        withdrawalOrder: 'taxEfficient', // taxEfficient | pensionFirst | isaFirst | giaFirst
      },
      assumptions: {
        inflation: 2.5, inflationVol: 1.2,
        salaryGrowth: 3.0,
        statePensionGrowth: 2.5,        // triple-lock floor: SP grows at max(CPI, this)
        bandsFrozenUntil: 2030,         // freeze extended to 2030/31 (Autumn Budget 2025);
                                        // thresholds first rise the following year
        returns: {
          pension: { mean: 5.5, vol: 12 },
          isa:     { mean: 5.5, vol: 12 },
          gia:     { mean: 5.0, vol: 11 },
          cash:    { mean: 2.5, vol: 0.5 },
        },
        giaDividendYield: 2.0,          // % of GIA balance paid (and taxed) as dividends
        cashBufferMonths: 6,            // months of spending kept in cash before sweeping
        mcRuns: 500,
        tax: Object.assign({}, TAX.DEFAULTS),
      },
      people: [defaultPerson('Person 1')],
      household: {
        spendingBase: 36000,            // today's £, net, excl. mortgage
        spendingSteps: [],              // {id, age (person 1), amount}
        survivorSpendPct: 75,
        mortgage: {
          include: false, balance: 150000, rate: 4.0, monthlyPayment: 950,
          overpayMonthly: 0, interestOnly: false,
          lumpSums: [],                 // {id, year, amount}
          repayFullyYear: null,
        },
        events: [],                     // {id, year, amount, type: income|expense, desc}
      },
    };
  }

  /* Illustrative example: a couple in their mid-40s with a mix of DB, DC,
     ISA, GIA, gilts, a mortgage and some one-off events. */
  function examplePlan() {
    const s = defaultState();
    const y = s.settings.startYear;
    const p1 = defaultPerson('Alex');
    Object.assign(p1, {
      age: 47, retireAge: 58, planToAge: 95, salary: 62000,
      pensionContribPct: 10, employerContribPct: 8,
      dcBalance: 260000, isaBalance: 85000,
      giaBalance: 40000, giaCostBasis: 30000, cashBalance: 25000,
    });
    p1.dbPensions.push({ id: uid(), name: 'Old employer DB', amount: 6500, startAge: 65, indexation: 'cpiMax5', fixedRate: 3, survivorPct: 50 });
    p1.gilts.push({ id: uid(), name: 'TN28 0.125%', nominal: 20000, coupon: 0.125, maturityYear: y + 2 });
    p1.gilts.push({ id: uid(), name: 'TG31 0.25%', nominal: 20000, coupon: 0.25, maturityYear: y + 5 });

    const p2 = defaultPerson('Sam');
    Object.assign(p2, {
      age: 45, retireAge: 60, planToAge: 97, salary: 36000,
      pensionContribPct: 7, employerContribPct: 4,
      dcBalance: 110000, isaBalance: 50000,
      giaBalance: 0, giaCostBasis: 0, cashBalance: 15000,
    });
    p2.dbPensions.push({ id: uid(), name: 'NHS 2015', amount: 4200, startAge: 67, indexation: 'cpi', fixedRate: 2.5, survivorPct: 50 });

    s.people = [p1, p2];
    s.household.spendingBase = 54000;
    s.household.spendingSteps = [
      { id: uid(), age: 75, amount: 48000 },
      { id: uid(), age: 85, amount: 42000 },
    ];
    s.household.mortgage = {
      include: true, balance: 180000, rate: 4.1, monthlyPayment: 1150,
      overpayMonthly: 200, interestOnly: false,
      lumpSums: [{ id: uid(), year: y + 3, amount: 20000 }],
      repayFullyYear: null,
    };
    s.household.events = [
      { id: uid(), year: y + 4, amount: 15000, type: 'expense', desc: 'Replace car' },
      { id: uid(), year: y + 12, amount: 60000, type: 'income', desc: 'Expected inheritance' },
      { id: uid(), year: y + 20, amount: 12000, type: 'expense', desc: 'House repairs' },
    ];
    return s;
  }

  /* Deep-merge saved data over fresh defaults so new fields added in later
     versions pick up sensible values. Arrays are taken wholesale. */
  function merge(base, saved) {
    if (Array.isArray(saved)) return saved;
    if (saved === null || typeof saved !== 'object') return saved;
    const out = Array.isArray(base) ? [] : Object.assign({}, base);
    for (const k of Object.keys(saved)) {
      out[k] = (base && typeof base === 'object' && k in base)
        ? merge(base[k], saved[k]) : saved[k];
    }
    return out;
  }

  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!Array.isArray(saved.people)) throw new Error('no people array');
      const state = merge(defaultState(), saved);
      // people need per-person defaults merged too
      state.people = saved.people.map(p => merge(defaultPerson(''), p));
      return state;
    } catch (e) {
      console.warn('Could not load saved plan:', e);
      // keep the unreadable plan around rather than letting the next save
      // overwrite it
      if (raw) try { localStorage.setItem(STORAGE_KEY + '-backup', raw); } catch (e2) { /* ignore */ }
      return null;
    }
  }

  function save(state) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch (e) { console.warn('Could not save plan:', e); }
  }

  function reset() { localStorage.removeItem(STORAGE_KEY); }

  function exportJson(state) {
    return JSON.stringify(state, null, 2);
  }

  function importJson(text) {
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.people)) throw new Error('Not a valid plan file');
    const state = merge(defaultState(), parsed);
    state.people = parsed.people.map(p => merge(defaultPerson(''), p));
    return state;
  }

  return { defaultState, defaultPerson, examplePlan, load, save, reset, exportJson, importJson, uid, THIS_YEAR };
})();

if (typeof module !== 'undefined') module.exports = MODEL;
