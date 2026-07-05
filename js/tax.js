/* UK tax engine (2026/27 figures, editable in Assumptions).
   All functions are pure; band thresholds are scaled by an index factor so
   fiscal drag (frozen bands, CPI-indexed after the freeze ends) can be
   modelled. */
'use strict';

const TAX = (() => {

  const DEFAULTS = {
    personalAllowance: 12570,
    paTaperThreshold: 100000,   // PA reduced £1 per £2 above this
    basicBand: 37700,           // width of basic-rate band above the PA
    additionalThreshold: 125140,
    basicRate: 20, higherRate: 40, additionalRate: 45,
    // Savings income gets its own rates from April 2027 (Autumn Budget 2025:
    // 22/42/47). Before savingsRatesFrom the ordinary rates apply.
    savingsBasic: 22, savingsHigher: 42, savingsAdditional: 47,
    savingsRatesFrom: 2027,
    psaBasic: 1000, psaHigher: 500, psaAdditional: 0,
    startingSavingsBand: 5000,  // 0% savings band eaten by non-savings income
    dividendAllowance: 500,
    dividendBasic: 10.75, dividendHigher: 35.75, dividendAdditional: 39.35,
    cgtAllowance: 3000, cgtBasic: 18, cgtHigher: 24,
    lumpSumAllowance: 268275,   // cap on 25% tax-free pension cash (frozen in law)
    isaAllowance: 20000,
    pensionAnnualAllowance: 60000,
    dcMinAccessAge: 57,
    statePensionAge: 67,
    fullNewStatePension: 12547.60, // £241.30/wk, 2026/27
    // Employee (Class 1) NI on salary, payable below state pension age.
    // Net-pay pension contributions do not reduce NICable pay.
    niPrimaryThreshold: 12570, niUpperLimit: 50270,
    niMainRate: 8, niUpperRate: 2,
  };

  /* Income tax on one person's year.
     earned    – salary + DB + state pension + taxable DC withdrawals (non-savings)
     savings   – bank interest + gilt/bond coupons
     dividends – GIA dividends
     idx       – band indexation factor (1 = today's thresholds)
     Returns { tax, nonSavingsTax, savingsTax, dividendTax, pa, marginalRate, bands } */
  function incomeTax(cfg, earned, savings, dividends, idx) {
    const PA0 = cfg.personalAllowance * idx;
    const taper = cfg.paTaperThreshold * idx;
    const basicTop = cfg.basicBand * idx;            // width above PA
    const addlThreshold = cfg.additionalThreshold * idx;

    const totalIncome = earned + savings + dividends;
    const pa = Math.max(0, PA0 - Math.max(0, (totalIncome - taper)) / 2);

    // Slice income into the rate bands in statutory order:
    // non-savings first, then savings, then dividends.
    const basicLimit = pa + basicTop;                // top of basic band
    const higherLimit = addlThreshold;               // top of higher band
    function slice(amount, floor) {
      // returns tax bands used by `amount` of income starting at `floor`
      const atBasic = Math.max(0, Math.min(floor + amount, basicLimit) - Math.max(floor, pa));
      const atHigher = Math.max(0, Math.min(floor + amount, higherLimit) - Math.max(floor, basicLimit));
      const atAddl = Math.max(0, (floor + amount) - Math.max(floor, higherLimit));
      return { atBasic, atHigher, atAddl, next: floor + amount };
    }

    let floor = 0;
    const ns = slice(earned, floor); floor = ns.next;
    const sv = slice(savings, floor); floor = sv.next;
    const dv = slice(dividends, floor); floor = dv.next;

    const nonSavingsTax = ns.atBasic * cfg.basicRate / 100 +
                          ns.atHigher * cfg.higherRate / 100 +
                          ns.atAddl * cfg.additionalRate / 100;

    // Savings: starting rate band (0%) covers the first £5,000 of taxable
    // income above the PA, reduced by taxable non-savings income; then the
    // personal savings allowance, then band rates. (The slices in `sv`
    // already exclude income covered by the PA.)
    const startingBand = Math.max(0, cfg.startingSavingsBand * idx - Math.max(0, earned - pa));
    const inAdditional = totalIncome > higherLimit;
    const inHigher = !inAdditional && totalIncome > basicLimit;
    const psa = (inAdditional ? cfg.psaAdditional : inHigher ? cfg.psaHigher : cfg.psaBasic) * idx;
    let svTaxable = { atBasic: sv.atBasic, atHigher: sv.atHigher, atAddl: sv.atAddl };
    let exempt = startingBand + psa;
    for (const k of ['atBasic', 'atHigher', 'atAddl']) {
      const used = Math.min(svTaxable[k], exempt);
      svTaxable[k] -= used; exempt -= used;
    }
    const savingsTax = svTaxable.atBasic * (cfg.savingsBasic ?? cfg.basicRate) / 100 +
                       svTaxable.atHigher * (cfg.savingsHigher ?? cfg.higherRate) / 100 +
                       svTaxable.atAddl * (cfg.savingsAdditional ?? cfg.additionalRate) / 100;

    // Dividends: allowance uses up band space at 0%.
    let dvTaxable = { atBasic: dv.atBasic, atHigher: dv.atHigher, atAddl: dv.atAddl };
    let dAllow = cfg.dividendAllowance * idx;
    for (const k of ['atBasic', 'atHigher', 'atAddl']) {
      const used = Math.min(dvTaxable[k], dAllow);
      dvTaxable[k] -= used; dAllow -= used;
    }
    const dividendTax = dvTaxable.atBasic * cfg.dividendBasic / 100 +
                        dvTaxable.atHigher * cfg.dividendHigher / 100 +
                        dvTaxable.atAddl * cfg.dividendAdditional / 100;

    const marginalRate = totalIncome > higherLimit ? cfg.additionalRate
      : totalIncome > taper && totalIncome < taper + PA0 * 2 ? 60
      : totalIncome > basicLimit ? cfg.higherRate
      : totalIncome > pa ? cfg.basicRate : 0;

    return {
      tax: nonSavingsTax + savingsTax + dividendTax,
      nonSavingsTax, savingsTax, dividendTax, pa, marginalRate,
      basicLimit, higherLimit,
    };
  }

  /* Capital gains tax on realised gains, given the person's taxable income. */
  function cgt(cfg, gains, taxableIncome, idx) {
    const chargeable = Math.max(0, gains - cfg.cgtAllowance * idx);
    if (chargeable <= 0) return 0;
    const basicLimit = (cfg.personalAllowance + cfg.basicBand) * idx;
    const basicRoom = Math.max(0, basicLimit - taxableIncome);
    const atBasic = Math.min(chargeable, basicRoom);
    return atBasic * cfg.cgtBasic / 100 + (chargeable - atBasic) * cfg.cgtHigher / 100;
  }

  /* Employee (Class 1) NI on gross salary. Not payable from state pension
     age; the caller applies that check. */
  function nationalInsurance(cfg, salary, idx) {
    const pt = cfg.niPrimaryThreshold * idx;
    const uel = cfg.niUpperLimit * idx;
    return Math.max(0, Math.min(salary, uel) - pt) * cfg.niMainRate / 100 +
           Math.max(0, salary - uel) * cfg.niUpperRate / 100;
  }

  return { DEFAULTS, incomeTax, cgt, nationalInsurance };
})();

if (typeof module !== 'undefined') module.exports = TAX;
