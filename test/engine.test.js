/* Engine invariants: conservation of money, withdrawal gross-up, NI,
   savings-rate switchover, death transfers.
   Run with: node --test test/ */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

global.TAX = require('../js/tax.js');
global.ENGINE = require('../js/engine.js');
const ENGINE = global.ENGINE;
const MODEL = require('../js/model.js');

const close = (got, want, eps) =>
  assert.ok(Math.abs(got - want) < eps, `got ${got}, expected ${want} ±${eps}`);

/* A single retiree with flat prices/returns so flows are easy to check. */
function flatRetiree(over = {}) {
  const s = MODEL.defaultState();
  s.settings.startYear = 2030; // past the savings-rate change by default
  const p = s.people[0];
  Object.assign(p, {
    age: 70, retireAge: 60, planToAge: 75, salary: 0,
    dcBalance: 0, isaBalance: 0, giaBalance: 0, giaCostBasis: 0, cashBalance: 0,
  }, over.person || {});
  p.statePension.include = false;
  s.assumptions.inflation = 0;
  s.assumptions.returns = {
    pension: { mean: 0, vol: 0 }, isa: { mean: 0, vol: 0 },
    gia: { mean: 0, vol: 0 }, cash: { mean: 0, vol: 0 },
  };
  s.assumptions.cashBufferMonths = 0;
  s.household.spendingBase = over.spend ?? 30000;
  return s;
}

test('ISA drawdown conserves money exactly and is untaxed', () => {
  const s = flatRetiree({ person: { isaBalance: 500000 } });
  const res = ENGINE.simulate(s);
  for (const r of res.rows) {
    close(r.income.isaWithdrawal, 30000, 0.01);
    close(r.tax, 0, 0.01);
    assert.equal(r.unmet, 0);
  }
  const last = res.rows[res.rows.length - 1];
  close(last.balances.isa, 500000 - 30000 * res.rows.length, 0.01);
});

test('DC drawdown grosses up so net-of-tax meets spending', () => {
  const s = flatRetiree({ person: { dcBalance: 800000 }, spend: 60000 });
  const res = ENGINE.simulate(s);
  const r = res.rows[0];
  // UFPLS: net = gross − tax(0.75·gross); solving for £60,000 net gives
  // gross ≈ £67,760 (taxable 50,820 → tax 7,540 + 550 @ 40% = 7,760)
  close(r.income.dcWithdrawal, 67760, 5);
  close(r.tax, 7760, 5);
  close(r.income.dcWithdrawal - r.tax, 60000, 1);
  assert.ok(r.unmet < 1, 'within the engine\'s £1 tolerance'); // gross-up iterates to ±£0.50
});

test('salary attracts income tax and employee NI', () => {
  const s = flatRetiree({ person: { age: 50, retireAge: 60, planToAge: 60, salary: 50000, cashBalance: 100000 }, spend: 10000 });
  s.assumptions.salaryGrowth = 0;
  const res = ENGINE.simulate(s);
  const pp = res.rows[0].perPerson[0];
  // no pension contributions by default person? defaults have 8/5 — set explicitly
  const contrib = 50000 * 0.08;
  const expectTax = TAX.incomeTax(TAX.DEFAULTS, 50000 - contrib, 0, 0, 1).tax;
  const expectNI = TAX.nationalInsurance(TAX.DEFAULTS, 50000, 1);
  close(pp.ni, expectNI, 0.01);
  close(pp.tax, expectTax + expectNI, 0.01);
});

test('savings income switches to the higher savings rates from savingsRatesFrom', () => {
  const mk = startYear => {
    const s = flatRetiree({ person: { cashBalance: 400000 }, spend: 10000 });
    s.settings.startYear = startYear;
    s.assumptions.returns.cash.mean = 5;
    return ENGINE.simulate(s).rows[0].tax;
  };
  // £20,000 interest: 7,430 above PA − 5,000 starting − 1,000 PSA = 1,430 taxable
  close(mk(2026), 1430 * 0.20, 0.5);  // before April 2027: ordinary rate
  close(mk(2027), 1430 * 0.22, 0.5);  // after: 22%
});

test('death transfer: ISA passes over, GIA basis uplifts (no CGT for survivor)', () => {
  const s = flatRetiree({ person: { planToAge: 71, isaBalance: 100000 } });
  s.people.push(Object.assign(MODEL.defaultPerson('S'), {
    age: 70, retireAge: 60, planToAge: 80, salary: 0,
    dcBalance: 0, isaBalance: 0, giaBalance: 0, giaCostBasis: 0, cashBalance: 0,
  }));
  s.people[0].giaBalance = 300000; s.people[0].giaCostBasis = 50000; // big built-in gain
  s.people[1].statePension.include = false;
  const res = ENGINE.simulate(s);
  // person 1 alive in 2030-31, gone from 2032; survivor spends from GIA
  const after = res.rows.filter(r => !r.alive[0]);
  assert.ok(after.length > 0, 'survivor years exist');
  for (const r of after) {
    assert.ok(r.unmet < 1);
    const pp = r.perPerson[1];
    assert.equal(pp.gains, 0);  // uplifted basis → no gains realised
    close(r.tax, 0, 0.01);      // → no CGT
  }
});

test('inherited DC is drawn without 25% tax-free cash', () => {
  const s = flatRetiree({ person: { planToAge: 71, dcBalance: 400000 }, spend: 20000 });
  s.people.push(Object.assign(MODEL.defaultPerson('S'), {
    age: 70, retireAge: 60, planToAge: 80, salary: 0,
    dcBalance: 0, isaBalance: 0, giaBalance: 0, giaCostBasis: 0, cashBalance: 0,
  }));
  s.people[1].statePension.include = false;
  const res = ENGINE.simulate(s);
  const after = res.rows.filter(r => !r.alive[0]);
  assert.ok(after.length > 0);
  for (const r of after) {
    const pp = r.perPerson[1];
    // whole withdrawal is taxable: within the PA it's tax-free anyway, but
    // no tax-free-cash entitlement is consumed
    assert.equal(pp.tfTaken, 0);
    assert.ok(r.income.dcWithdrawal > 0);
    assert.ok(r.unmet < 1);
  }
});

test('example plan runs clean: no NaNs, no negative balances', () => {
  const s = MODEL.examplePlan();
  const res = ENGINE.simulate(s);
  assert.ok(res.rows.length > 40);
  for (const r of res.rows) {
    for (const v of [r.tax, r.unmet, ...Object.values(r.balances), ...Object.values(r.income)]) {
      assert.ok(Number.isFinite(v), `non-finite value in ${r.year}`);
    }
    for (const [k, v] of Object.entries(r.balances)) {
      assert.ok(v > -0.01, `negative ${k} balance in ${r.year}`);
    }
  }
});
