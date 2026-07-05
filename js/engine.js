/* Deterministic yearly cash-flow projection.
   Everything is modelled in NOMINAL terms; each row carries the cumulative
   inflation index so the UI can deflate to today's money.

   The same engine drives the Monte Carlo / scenario runs: pass a
   `returnsFn(t)` that supplies that year's returns and inflation. */
'use strict';

const ENGINE = (() => {

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /* ---- mortgage ------------------------------------------------------- */

  /* One year of a repayment (or interest-only) mortgage with monthly
     compounding. Mutates nothing; returns new balance and cash paid. */
  function mortgageYear(balance, m, year, opts = {}) {
    if (balance <= 0) return { balance: 0, paid: 0, interest: 0 };
    let bal = balance, paid = 0, interest = 0;
    const useOverpay = !opts.ignoreOverpay;
    let lump = 0;
    if (useOverpay) {
      for (const ls of (m.lumpSums || [])) if (+ls.year === year) lump += +ls.amount || 0;
      if (m.repayFullyYear && +m.repayFullyYear === year) lump += bal;
    }
    lump = Math.min(lump, bal);
    bal -= lump; paid += lump;
    const rate = (+m.rate || 0) / 100 / 12;
    const overpay = useOverpay ? (+m.overpayMonthly || 0) : 0;
    for (let i = 0; i < 12 && bal > 0.005; i++) {
      const int = bal * rate;
      interest += int;
      let pay = m.interestOnly ? int + overpay : (+m.monthlyPayment || 0) + overpay;
      pay = Math.min(pay, bal + int);
      bal = bal + int - pay;
      paid += pay;
    }
    return { balance: bal, paid, interest };
  }

  /* Full schedule, for the overpayment-vs-baseline insight. */
  function mortgageSchedule(m, startYear, horizonYears, opts = {}) {
    let bal = +m.balance || 0, totalInterest = 0, payoffYear = null;
    const balances = [];
    for (let t = 0; t < horizonYears; t++) {
      const r = mortgageYear(bal, m, startYear + t, opts);
      totalInterest += r.interest;
      bal = r.balance;
      balances.push(bal);
      if (bal <= 0.005 && payoffYear === null) payoffYear = startYear + t;
    }
    return { totalInterest, payoffYear, balances };
  }

  /* ---- withdrawal strategies ------------------------------------------ */

  const STRATEGIES = {
    taxEfficient: ['cashAbove', 'dcToPA', 'giaInAllowance', 'dcToBasic', 'isa', 'gilts', 'giaAll', 'dcAll', 'cashAll'],
    pensionFirst: ['cashAbove', 'dcToPA', 'dcToBasic', 'dcAll', 'isa', 'giaInAllowance', 'gilts', 'giaAll', 'cashAll'],
    isaFirst:     ['cashAbove', 'isa', 'giaInAllowance', 'gilts', 'dcToPA', 'dcToBasic', 'dcAll', 'giaAll', 'cashAll'],
    giaFirst:     ['cashAbove', 'giaInAllowance', 'giaAll', 'gilts', 'dcToPA', 'isa', 'dcToBasic', 'dcAll', 'cashAll'],
  };

  /* ---- main simulation ------------------------------------------------- */

  function simulate(state, opts = {}) {
    const A = state.assumptions;
    const cfg = A.tax;
    const startYear = +state.settings.startYear;

    const detReturns = {
      pension: A.returns.pension.mean / 100,
      isa: A.returns.isa.mean / 100,
      gia: A.returns.gia.mean / 100,
      cash: A.returns.cash.mean / 100,
      inflation: A.inflation / 100,
    };
    const returnsFn = opts.returnsFn || (() => detReturns);
    const planToDelta = opts.planToAgeDelta || 0;

    // runtime person state
    const people = state.people.map(def => ({
      def,
      planTo: (+def.planToAge || 95) + planToDelta,
      dc: +def.dcBalance || 0,
      dcInh: 0,        // DC inherited from a deceased partner: no 25% tax-free
      salFactor: 1,    // cumulative salary growth (responds to realised inflation)
      isa: +def.isaBalance || 0,
      gia: +def.giaBalance || 0,
      giaBasis: Math.min(+def.giaCostBasis || 0, +def.giaBalance || 0),
      cash: +def.cashBalance || 0,
      gilts: (def.gilts || []).map(g => ({ nominal: +g.nominal || 0, coupon: +g.coupon || 0, maturityYear: +g.maturityYear || 0 })),
      dbs: (def.dbPensions || []).map(db => ({ def: db, amount: +db.amount || 0, inPayment: false })),
      spAmount: +def.statePension.amount || 0,
      lsaLeft: cfg.lumpSumAllowance,
      tfTaken: 0,
      inc: null, // per-year tax accumulator
    }));

    const horizon = Math.max(...people.map(p => p.planTo - (+p.def.age))) + 1;
    const H = state.household;
    let mortBal = H.mortgage.include ? (+H.mortgage.balance || 0) : 0;
    let mortPayoffYear = mortBal <= 0 ? null : undefined;

    let cumInfl = 1;    // price level vs start
    let bandIdx = 1;    // tax-band indexation factor
    const rows = [];
    let lifetimeTax = 0, totalUnmet = 0, firstUnmetYear = null;
    const twoPeople = people.length === 2;

    // Savings income keeps the ordinary rates until cfg.savingsRatesFrom
    // (22/42/47 from April 2027), so the effective config varies by year.
    let taxCfg = cfg;
    const personTax = (p) => {
      const it = TAX.incomeTax(taxCfg, p.inc.earned, p.inc.savings, p.inc.divs, bandIdx);
      const totalIncome = p.inc.earned + p.inc.savings + p.inc.divs;
      const ct = TAX.cgt(taxCfg, p.inc.gains, totalIncome, bandIdx);
      return it.tax + ct + p.inc.ni;
    };

    for (let t = 0; t < horizon; t++) {
      const year = startYear + t;
      const r = returnsFn(t, year);
      const infl = r.inflation;
      taxCfg = year >= (+cfg.savingsRatesFrom || 0) ? cfg
        : Object.assign({}, cfg, { savingsBasic: cfg.basicRate, savingsHigher: cfg.higherRate, savingsAdditional: cfg.additionalRate });

      const ages = people.map(p => (+p.def.age) + t);
      const alive = people.map((p, i) => ages[i] <= p.planTo);
      const aliveN = alive.filter(Boolean).length;
      if (aliveN === 0) break;

      // On a death, transfer assets to the survivor (spouse exemption / APS).
      // Inherited DC carries no 25% tax-free entitlement (post-75 death
      // rules assumed); GIA cost basis is uplifted to market value at death.
      if (twoPeople) {
        for (let i = 0; i < 2; i++) {
          const p = people[i], q = people[1 - i];
          if (!alive[i] && p.transferred !== true && alive[1 - i]) {
            q.dcInh += p.dc + p.dcInh;
            q.isa += p.isa; q.gia += p.gia; q.giaBasis += p.gia;
            q.cash += p.cash; q.gilts.push(...p.gilts);
            p.dc = p.dcInh = p.isa = p.gia = p.giaBasis = p.cash = 0; p.gilts = [];
            p.transferred = true;
          }
        }
      }

      const income = { salary: 0, db: 0, statePension: 0, interest: 0, dividends: 0, dcWithdrawal: 0, isaWithdrawal: 0, giaWithdrawal: 0, giltRedemption: 0, other: 0 };
      let yearCash = 0;

      people.forEach((p, i) => {
        p.inc = { earned: 0, savings: 0, divs: 0, gains: 0, ni: 0 };
        const rp = r;

        // investment growth on opening balances
        p.dc *= 1 + rp.pension;
        p.dcInh *= 1 + rp.pension;
        p.isa *= 1 + rp.isa;
        const divs = alive[i] ? p.gia * (A.giaDividendYield / 100) : 0;
        p.gia = p.gia * (1 + rp.gia - A.giaDividendYield / 100) + divs; // dividends reinvested
        p.giaBasis += divs;
        if (divs > 0) { p.inc.divs += divs; income.dividends += divs; }

        // cash interest paid out (taxable)
        const int = p.cash * rp.cash;
        if (alive[i] && int > 0) { p.inc.savings += int; income.interest += int; yearCash += int; }
        else p.cash += int;

        if (!alive[i]) return;
        const age = ages[i];

        // salary + DC contributions while working. Salary grows at the
        // assumed real rate over realised inflation, so stress-test paths
        // move pay and prices together.
        if (age < +p.def.retireAge && p.def.salary > 0) {
          if (t > 0) p.salFactor *= 1 + (A.salaryGrowth - A.inflation) / 100 + infl;
          const sal = (+p.def.salary) * p.salFactor;
          const contrib = sal * (+p.def.pensionContribPct || 0) / 100;
          const employer = sal * (+p.def.employerContribPct || 0) / 100;
          p.dc += contrib + employer;
          // employee NI on gross pay (net-pay contributions don't reduce it),
          // not payable from state pension age
          const ni = age < (+p.def.statePension.startAge || 67)
            ? TAX.nationalInsurance(cfg, sal, bandIdx) : 0;
          p.inc.ni += ni;
          p.inc.earned += sal - contrib;   // net-pay arrangement
          yearCash += sal - contrib;
          income.salary += sal - contrib;
          p.yearContrib = contrib + employer;
        } else p.yearContrib = 0;

        // DB pensions: revalue before payment, index in payment
        for (const db of p.dbs) {
          const startAge = +db.def.startAge || 65;
          if (!db.inPayment) {
            if (age >= startAge) { db.inPayment = true; db.startT = t; }
            else { db.amount *= 1 + infl; continue; } // revaluation (CPI)
          }
          const mode = db.def.indexation || 'cpi';
          const esc = mode === 'cpi' ? infl
            : mode === 'cpiMax2.5' ? Math.min(infl, 0.025)
            : mode === 'cpiMax5' ? Math.min(infl, 0.05)
            : mode === 'fixed' ? (+db.def.fixedRate || 0) / 100
            : 0;
          if (t > 0 && t !== db.startT) db.amount *= 1 + Math.max(0, esc);
          const pay = db.amount;
          p.inc.earned += pay; yearCash += pay; income.db += pay;
        }

        // state pension: triple-lock floor
        if (t > 0) p.spAmount *= 1 + Math.max(infl, A.statePensionGrowth / 100);
        if (p.def.statePension.include && age >= (+p.def.statePension.startAge || 67)) {
          p.inc.earned += p.spAmount; yearCash += p.spAmount; income.statePension += p.spAmount;
        }

        // gilts: coupons while held; redeem at face on maturity
        for (const g of p.gilts) {
          if (g.nominal <= 0) continue;
          if (year <= g.maturityYear) {
            const c = g.nominal * g.coupon / 100;
            if (c > 0) { p.inc.savings += c; yearCash += c; income.interest += c; }
          }
          if (year === g.maturityYear) {
            yearCash += g.nominal; income.giltRedemption += g.nominal; g.nominal = 0;
          }
        }
      });

      // Survivor DB benefit from a deceased partner's schemes
      if (twoPeople) {
        for (let i = 0; i < 2; i++) {
          const p = people[i], q = people[1 - i];
          if (alive[i] || !alive[1 - i]) continue;
          for (const db of p.dbs) {
            const age = ages[i];
            const startAge = +db.def.startAge || 65;
            if (!db.inPayment) {
              if (age >= startAge) { db.inPayment = true; db.startT = t; }
              else { db.amount *= 1 + infl; continue; } // deferred revaluation (CPI)
            }
            const esc = (db.def.indexation || 'cpi') === 'cpi' ? infl
              : db.def.indexation === 'cpiMax2.5' ? Math.min(infl, 0.025)
              : db.def.indexation === 'cpiMax5' ? Math.min(infl, 0.05)
              : db.def.indexation === 'fixed' ? (+db.def.fixedRate || 0) / 100 : 0;
            if (t > 0 && t !== db.startT) db.amount *= 1 + Math.max(0, esc);
            const pay = db.amount * ((+db.def.survivorPct || 0) / 100);
            if (pay > 0) { q.inc.earned += pay; yearCash += pay; income.db += pay; }
          }
        }
      }

      // one-off events (entered in today's money)
      let eventExpense = 0;
      for (const ev of H.events) {
        if (+ev.year !== year) continue;
        const amt = (+ev.amount || 0) * cumInfl;
        if (ev.type === 'income') { yearCash += amt; income.other += amt; }
        else eventExpense += amt;
      }

      // spending target (today's money, stepped by person 1's age)
      let spendToday = +H.spendingBase || 0;
      for (const st of [...H.spendingSteps].sort((a, b) => a.age - b.age)) {
        if (ages[0] >= +st.age) spendToday = +st.amount;
      }
      if (twoPeople && aliveN === 1) spendToday *= (+H.survivorSpendPct || 100) / 100;
      const baseSpend = spendToday * cumInfl;

      // mortgage
      let mortPaid = 0;
      if (H.mortgage.include && mortBal > 0) {
        const mr = mortgageYear(mortBal, H.mortgage, year);
        mortPaid = mr.paid; mortBal = mr.balance;
        if (mortBal <= 0.005 && mortPayoffYear === undefined) mortPayoffYear = year;
      }

      const need = baseSpend + mortPaid + eventExpense;

      // tax on income received so far
      let taxSoFar = people.reduce((s, p) => s + personTax(p), 0);
      let shortfall = need + taxSoFar - yearCash;

      // ---- withdrawals to cover any shortfall --------------------------
      const stepOrder = STRATEGIES[state.settings.withdrawalOrder] || STRATEGIES.taxEfficient;
      const householdTax = () => people.reduce((s, p) => s + personTax(p), 0);

      /* Withdraw up to `grossCap` from a source so that the *net* addition
         (cash received minus extra tax) approaches `netTarget`. The person's
         own pot is drawn first (25% tax-free per withdrawal, LSA-capped);
         any inherited pot is fully taxable. */
      function drawDC(p, netTarget, grossCap) {
        const avail = p.dc + p.dcInh;
        if (avail <= 0 || grossCap <= 0) return 0;
        const tfOf = g => Math.min(Math.min(g, p.dc) * 0.25, p.lsaLeft);
        let gross = Math.min(netTarget, grossCap, avail);
        for (let k = 0; k < 5; k++) {
          const before = householdTax();
          const tf = tfOf(gross);
          p.inc.earned += gross - tf;
          const delta = householdTax() - before;
          p.inc.earned -= gross - tf;
          const next = Math.min(netTarget + delta, grossCap, avail);
          if (Math.abs(next - gross) < 0.5) { gross = next; break; }
          gross = next;
        }
        const tf = tfOf(gross);
        const before = householdTax();
        p.inc.earned += gross - tf;
        const delta = householdTax() - before;
        p.lsaLeft -= tf; p.tfTaken += tf;
        const fromOwn = Math.min(gross, p.dc);
        p.dc -= fromOwn; p.dcInh -= gross - fromOwn;
        income.dcWithdrawal += gross;
        return gross - delta;
      }

      function drawGIA(p, netTarget, capByAllowance) {
        if (p.gia <= 0) return 0;
        const gainFrac = clamp(1 - (p.giaBasis / p.gia), 0, 1);
        let cap = p.gia;
        if (capByAllowance) {
          const allowanceLeft = Math.max(0, cfg.cgtAllowance * bandIdx - p.inc.gains);
          cap = gainFrac <= 0.0001 ? p.gia : Math.min(p.gia, allowanceLeft / gainFrac);
        }
        if (cap <= 0) return 0;
        let gross = Math.min(netTarget, cap);
        for (let k = 0; k < 5; k++) {
          const before = householdTax();
          p.inc.gains += gross * gainFrac;
          const delta = householdTax() - before;
          p.inc.gains -= gross * gainFrac;
          const next = Math.min(netTarget + delta, cap);
          if (Math.abs(next - gross) < 0.5) { gross = next; break; }
          gross = next;
        }
        const before = householdTax();
        p.inc.gains += gross * gainFrac;
        const delta = householdTax() - before;
        p.giaBasis = Math.max(0, p.giaBasis - gross * (1 - gainFrac));
        p.gia -= gross;
        income.giaWithdrawal += gross;
        return gross - delta;
      }

      const buffer = need * (A.cashBufferMonths / 12);
      const bufferShare = buffer / aliveN;

      const stepFns = {
        cashAbove(p, targetNet) {
          const avail = Math.max(0, p.cash - bufferShare);
          const take = Math.min(avail, targetNet);
          p.cash -= take; return take;
        },
        cashAll(p, targetNet) {
          const take = Math.min(p.cash, targetNet);
          p.cash -= take; return take;
        },
        isa(p, targetNet) {
          const take = Math.min(p.isa, targetNet);
          p.isa -= take; income.isaWithdrawal += take; return take;
        },
        gilts(p, targetNet) {
          let got = 0;
          const held = p.gilts.filter(g => g.nominal > 0).sort((a, b) => a.maturityYear - b.maturityYear);
          for (const g of held) {
            if (got >= targetNet) break;
            const sell = Math.min(g.nominal, targetNet - got);
            g.nominal -= sell; got += sell;
            income.giltRedemption += sell;
          }
          return got;
        },
        dcToPA(p, targetNet, i) {
          if (ages[i] < (+p.def.dcAccessAge || 57)) return 0;
          const it = TAX.incomeTax(taxCfg, p.inc.earned, p.inc.savings, p.inc.divs, bandIdx);
          const room = Math.max(0, it.pa - p.inc.earned);
          if (room <= 0) return 0;
          const grossCap = (p.lsaLeft > 0 && p.dc > 0) ? room / 0.75 : room;
          return drawDC(p, targetNet, grossCap);
        },
        dcToBasic(p, targetNet, i) {
          if (ages[i] < (+p.def.dcAccessAge || 57)) return 0;
          const it = TAX.incomeTax(taxCfg, p.inc.earned, p.inc.savings, p.inc.divs, bandIdx);
          // savings + dividends stack above earned income, so leave room for
          // them below the higher-rate threshold too
          const room = Math.max(0, it.basicLimit - (p.inc.earned + p.inc.savings + p.inc.divs));
          if (room <= 0) return 0;
          const grossCap = (p.lsaLeft > 0 && p.dc > 0) ? room / 0.75 : room;
          return drawDC(p, targetNet, grossCap);
        },
        dcAll(p, targetNet, i) {
          if (ages[i] < (+p.def.dcAccessAge || 57)) return 0;
          return drawDC(p, targetNet, p.dc + p.dcInh);
        },
        giaInAllowance(p, targetNet) { return drawGIA(p, targetNet, true); },
        giaAll(p, targetNet) { return drawGIA(p, targetNet, false); },
      };

      let withdrawnNet = 0;
      for (const stepName of stepOrder) {
        if (shortfall - withdrawnNet <= 0.01) break;
        for (let i = 0; i < people.length; i++) {
          if (!alive[i]) continue;
          const remaining = shortfall - withdrawnNet;
          if (remaining <= 0.01) break;
          withdrawnNet += stepFns[stepName](people[i], remaining, i);
        }
      }

      const finalTax = householdTax();
      // withdrawals are already net of the extra tax they trigger, so only
      // the pre-withdrawal tax bill is deducted here
      let leftover = yearCash + withdrawnNet - need - taxSoFar;
      let unmet = 0;
      if (leftover < -0.01) { unmet = -leftover; leftover = 0; }

      // surplus: split between alive people, then sweep cash → ISA → GIA
      if (leftover > 0) {
        people.forEach((p, i) => { if (alive[i]) p.cash += leftover / aliveN; });
      }
      people.forEach((p, i) => {
        if (!alive[i]) return;
        const excess = p.cash - bufferShare;
        if (excess > 0) {
          // ISA allowance assumed frozen until the band freeze ends, CPI after
          const toIsa = Math.min(excess, cfg.isaAllowance * bandIdx);
          p.isa += toIsa; p.cash -= toIsa;
          const rest = p.cash - bufferShare;
          if (rest > 0) { p.gia += rest; p.giaBasis += rest; p.cash -= rest; }
        }
      });

      lifetimeTax += finalTax;
      totalUnmet += unmet;
      if (unmet > 1 && firstUnmetYear === null) firstUnmetYear = year;

      rows.push({
        year, t, cumInfl, ages: ages.slice(), alive: alive.slice(),
        income, tax: finalTax,
        spending: { base: baseSpend, mortgage: mortPaid, events: eventExpense, total: need },
        unmet,
        balances: {
          dc: people.reduce((s, p) => s + p.dc + p.dcInh, 0),
          isa: people.reduce((s, p) => s + p.isa, 0),
          gia: people.reduce((s, p) => s + p.gia, 0),
          cash: people.reduce((s, p) => s + p.cash, 0),
          gilts: people.reduce((s, p) => s + p.gilts.reduce((g, x) => g + x.nominal, 0), 0),
        },
        mortgageBalance: mortBal,
        perPerson: people.map((p, i) => {
          const it = TAX.incomeTax(taxCfg, p.inc.earned, p.inc.savings, p.inc.divs, bandIdx);
          const ct = TAX.cgt(taxCfg, p.inc.gains, p.inc.earned + p.inc.savings + p.inc.divs, bandIdx);
          return {
            alive: alive[i], age: ages[i],
            earned: p.inc.earned, savings: p.inc.savings, divs: p.inc.divs, gains: p.inc.gains,
            tax: it.tax + ct + p.inc.ni, ni: p.inc.ni,
            pa: it.pa, basicLimit: it.basicLimit,
            dc: p.dc + p.dcInh, isa: p.isa, gia: p.gia, cash: p.cash,
            lsaLeft: p.lsaLeft, tfTaken: p.tfTaken,
            contrib: p.yearContrib || 0,
            retired: ages[i] >= +p.def.retireAge,
          };
        }),
      });

      // advance indices
      cumInfl *= 1 + infl;
      if (year >= +A.bandsFrozenUntil) bandIdx *= 1 + infl;
    }

    const last = rows[rows.length - 1];
    const totalWealth = (row) => row.balances.dc + row.balances.isa + row.balances.gia + row.balances.cash + row.balances.gilts;
    return {
      rows,
      summary: {
        success: totalUnmet < 1,
        totalUnmet,
        firstUnmetYear,
        lifetimeTax,
        finalWealthNominal: last ? totalWealth(last) : 0,
        finalWealthReal: last ? totalWealth(last) / last.cumInfl : 0,
        minWealthReal: Math.min(...rows.map(r => totalWealth(r) / r.cumInfl)),
        mortgagePayoffYear: mortPayoffYear === undefined ? null : mortPayoffYear,
        horizon: rows.length,
        endYear: last ? last.year : startYear,
      },
      totalWealth,
    };
  }

  return { simulate, mortgageYear, mortgageSchedule, STRATEGIES };
})();

if (typeof module !== 'undefined') module.exports = ENGINE;
