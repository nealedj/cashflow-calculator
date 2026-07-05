/* Hand-computed HMRC examples for the pure tax functions.
   Run with: node --test test/ */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const TAX = require('../js/tax.js');

const cfg = TAX.DEFAULTS;
const close = (got, want, eps = 0.01) =>
  assert.ok(Math.abs(got - want) < eps, `got ${got}, expected ${want}`);

test('earned income: basic + higher bands (£60,000)', () => {
  // 37,700 @ 20% + 9,730 @ 40%
  close(TAX.incomeTax(cfg, 60000, 0, 0, 1).tax, 11432);
});

test('earned income: PA taper at £110,000', () => {
  // PA = 12,570 − 5,000 = 7,570; 7,540 + 64,730 @ 40%
  close(TAX.incomeTax(cfg, 110000, 0, 0, 1).tax, 33432);
});

test('earned income: additional rate at £150,000', () => {
  // PA = 0; 7,540 + 87,440 @ 40% + 24,860 @ 45%
  close(TAX.incomeTax(cfg, 150000, 0, 0, 1).tax, 53703);
});

test('savings-only income uses only £5,000 starting rate + PSA above the PA', () => {
  // £20,000 interest, nothing else: 7,430 taxable above PA;
  // 5,000 starting rate + 1,000 PSA leave 1,430 at the basic savings rate.
  const want = 1430 * cfg.savingsBasic / 100;
  close(TAX.incomeTax(cfg, 0, 20000, 0, 1).tax, want);
});

test('starting rate not inflated by unused PA (earned below PA)', () => {
  // earned 10,000 (below PA) + savings 10,000: same 1,430 taxable as above
  const want = 1430 * cfg.savingsBasic / 100;
  close(TAX.incomeTax(cfg, 10000, 10000, 0, 1).tax, want);
});

test('starting rate eroded by earned income above the PA', () => {
  // earned 16,000: starting band = 5,000 − 3,430 = 1,570;
  // savings 6,000 → 6,000 − 1,570 − 1,000 PSA = 3,430 taxable
  const want = (16000 - 12570) * 0.20 + 3430 * cfg.savingsBasic / 100;
  close(TAX.incomeTax(cfg, 16000, 6000, 0, 1).tax, want);
});

test('savings taxed at ordinary rates when configured (pre-April-2027)', () => {
  const pre2027 = Object.assign({}, cfg, {
    savingsBasic: cfg.basicRate, savingsHigher: cfg.higherRate, savingsAdditional: cfg.additionalRate,
  });
  // as above but 1,430 @ 20%
  close(TAX.incomeTax(pre2027, 0, 20000, 0, 1).tax, 286);
});

test('dividends above the allowance at the higher dividend rate', () => {
  // earned fills the basic band exactly; 9,500 dividends taxable @ 35.75%
  const want = 7540 + 9500 * cfg.dividendHigher / 100;
  close(TAX.incomeTax(cfg, 50270, 0, 10000, 1).tax, want);
});

test('CGT within the basic band', () => {
  // income 30,000 → basic room 20,270; 17,000 chargeable all @ 18%
  close(TAX.cgt(cfg, 20000, 30000, 1), 3060);
});

test('CGT straddling the higher band', () => {
  // income 45,000 → basic room 5,270 @ 18%, rest @ 24%
  const chargeable = 20000 - 3000;
  close(TAX.cgt(cfg, 20000, 45000, 1), 5270 * 0.18 + (chargeable - 5270) * 0.24);
});

test('employee NI: main and upper rates', () => {
  close(TAX.nationalInsurance(cfg, 30000, 1), (30000 - 12570) * 0.08);
  close(TAX.nationalInsurance(cfg, 60000, 1), 37700 * 0.08 + 9730 * 0.02);
  close(TAX.nationalInsurance(cfg, 10000, 1), 0);
});

test('band indexation scales thresholds and nil-rate bands', () => {
  // doubling every threshold doubles the tax on doubled income
  const base = TAX.incomeTax(cfg, 60000, 5000, 2000, 1).tax;
  close(TAX.incomeTax(cfg, 120000, 10000, 4000, 2).tax, base * 2, 0.5);
});
