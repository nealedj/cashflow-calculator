/* Rule-based tax-efficiency and resilience insights, derived from the
   baseline projection, the Monte Carlo result and the plan itself. */
'use strict';

const INSIGHTS = (() => {

  const fmt = (v) => '£' + Math.round(v).toLocaleString('en-GB');

  function build(state, baseline, mc) {
    const out = [];
    const add = (level, title, text) => out.push({ level, title, text });
    const rows = baseline.rows;
    const cfg = state.assumptions.tax;
    const twoPeople = state.people.length === 2;

    /* -- plan viability -------------------------------------------------- */
    if (baseline.summary.success) {
      add('good', 'The plan works on your central assumptions',
        `Spending is fully funded to ${baseline.summary.endYear} with ${fmt(baseline.summary.finalWealthReal)} left over in today's money.`);
    } else {
      add('critical', 'Spending is not fully funded',
        `On your central assumptions the money runs short from ${baseline.summary.firstUnmetYear}, with a lifetime gap of ${fmt(baseline.summary.totalUnmet)}. Consider spending less, retiring later or saving more.`);
    }
    if (mc) {
      const pct = Math.round(mc.successRate * 100);
      if (pct >= 90) add('good', `Stress test: ${pct}% success`, `In ${mc.runs} simulated market histories the plan met all spending in ${pct}% of cases.`);
      else if (pct >= 75) add('warning', `Stress test: ${pct}% success`, `The plan fails in ${100 - pct}% of simulated histories, typically after poor early returns. A larger cash buffer or slightly lower spending would improve resilience.`);
      else add('serious', `Stress test: only ${pct}% success`, `The plan fails in ${100 - pct}% of simulated histories. It is sensitive to market returns — look at spending, retirement dates or guaranteed income.`);
    }

    /* -- lifetime tax ----------------------------------------------------- */
    const retirementRows = rows.filter(r => r.perPerson.every(p => !p.alive || p.retired));
    const retTax = retirementRows.reduce((s, r) => s + r.tax, 0);
    add('info', `Lifetime tax: ${fmt(baseline.summary.lifetimeTax)}`,
      `Of which ${fmt(retTax)} is paid after everyone has retired. The withdrawal-order setting changes this — try the alternatives under Assumptions.`);

    /* -- unused personal allowance ---------------------------------------- */
    let paWasted = 0, paYears = 0;
    for (const r of retirementRows) {
      r.perPerson.forEach(p => {
        if (!p.alive || !p.retired) return;
        const taxable = p.earned + p.savings + p.divs;
        const unused = Math.max(0, p.pa - taxable);
        if (unused > 500 && p.dc > 0) { paWasted += unused; paYears++; }
      });
    }
    if (paWasted > 5000) {
      add('warning', 'Personal allowance going unused',
        `Across the plan about ${fmt(paWasted)} of tax-free personal allowance goes unused in ${paYears} person-years while pension money is still invested. Drawing taxable pension income up to the allowance in those years (even if reinvested in an ISA) is effectively tax-free.`);
    }

    /* -- higher-rate tax in retirement ------------------------------------ */
    const hrYears = new Set();
    for (const r of retirementRows) {
      r.perPerson.forEach(p => {
        if (p.alive && p.retired && (p.earned + p.savings + p.divs) > p.basicLimit + 1) hrYears.add(r.year);
      });
    }
    if (hrYears.size > 0) {
      add('warning', `Higher-rate tax in ${hrYears.size} retirement year${hrYears.size > 1 ? 's' : ''}`,
        'Some retirement years push income into the 40% band, often around large one-off withdrawals. Spreading withdrawals across more years — or across both of you — usually keeps everything at 20% or below.');
    }

    /* -- GIA vs ISA -------------------------------------------------------- */
    const giaNow = state.people.reduce((s, p) => s + (+p.giaBalance || 0), 0);
    if (giaNow > 10000) {
      const divTax = rows.reduce((s, r) => s + r.perPerson.reduce((q, p) => q + p.divs, 0), 0);
      add('info', 'Move GIA money into ISAs over time ("Bed & ISA")',
        `You hold ${fmt(giaNow)} outside tax shelters. Each person can move £${cfg.isaAllowance.toLocaleString('en-GB')} a year into an ISA; the projection already sweeps surplus cash this way, but selling GIA holdings up to the £${cfg.cgtAllowance.toLocaleString('en-GB')} CGT allowance each year and re-buying inside the ISA shelters them faster.`);
    }

    /* -- gilts ------------------------------------------------------------- */
    const giltsNow = state.people.reduce((s, p) => s + (p.gilts || []).reduce((g, x) => g + (+x.nominal || 0), 0), 0);
    if (giltsNow > 0) {
      const highCoupon = state.people.some(p => (p.gilts || []).some(g => +g.coupon > 1.5));
      add(highCoupon ? 'warning' : 'good', 'Gilts held directly',
        'Capital gains on gilts are CGT-exempt but coupons are taxed as savings income. ' +
        (highCoupon
          ? 'Some of your holdings have coupons above 1.5% — for taxable accounts, low-coupon gilts bought below par deliver most of their return as tax-free gain instead.'
          : 'Your low-coupon holdings are tax-efficient: most of the return arrives as tax-free capital gain at maturity.'));
    }

    /* -- tax-free cash ------------------------------------------------------ */
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      lastRow.perPerson.forEach((p, i) => {
        if (p.tfTaken > 0) {
          add('info', `${state.people[i].name}: tax-free cash used`,
            `${fmt(p.tfTaken)} of the £${cfg.lumpSumAllowance.toLocaleString('en-GB')} lump-sum allowance is used by the plan (withdrawals are modelled as 25% tax-free / 75% taxable).`);
        }
      });
    }

    /* -- annual allowance ---------------------------------------------------- */
    state.people.forEach(p => {
      const contrib = (+p.salary || 0) * (((+p.pensionContribPct || 0) + (+p.employerContribPct || 0)) / 100);
      if (contrib > cfg.pensionAnnualAllowance) {
        add('serious', `${p.name}: pension contributions above the annual allowance`,
          `Contributions of ${fmt(contrib)} a year exceed the £${cfg.pensionAnnualAllowance.toLocaleString('en-GB')} annual allowance — the excess would face a tax charge unless carry-forward is available.`);
      }
    });

    /* -- income balance between partners ------------------------------------ */
    if (twoPeople) {
      let tax0 = 0, tax1 = 0;
      for (const r of retirementRows) { tax0 += r.perPerson[0].tax; tax1 += r.perPerson[1].tax; }
      const hi = Math.max(tax0, tax1), lo = Math.min(tax0, tax1);
      if (hi > 10000 && hi > lo * 2) {
        const who = tax0 > tax1 ? state.people[0].name : state.people[1].name;
        add('warning', 'Retirement income is unevenly taxed',
          `${who} pays ${fmt(hi)} of the couple's retirement tax versus ${fmt(lo)} for the other. Shifting savings (ISA transfers between spouses are tax-free) or drawing more from the lower earner's pension uses both personal allowances and basic-rate bands.`);
      }
    }

    /* -- mortgage ------------------------------------------------------------ */
    const m = state.household.mortgage;
    if (m.include && (+m.balance || 0) > 0) {
      const horizon = rows.length;
      const withPlan = ENGINE.mortgageSchedule(m, state.settings.startYear, horizon);
      const noOverpay = ENGINE.mortgageSchedule(m, state.settings.startYear, horizon, { ignoreOverpay: true });
      if (withPlan.payoffYear && noOverpay.payoffYear && withPlan.payoffYear < noOverpay.payoffYear) {
        add('good', `Mortgage cleared ${noOverpay.payoffYear - withPlan.payoffYear} year${noOverpay.payoffYear - withPlan.payoffYear > 1 ? 's' : ''} early`,
          `Your overpayments and lump sums clear the mortgage in ${withPlan.payoffYear} instead of ${noOverpay.payoffYear}, saving about ${fmt(noOverpay.totalInterest - withPlan.totalInterest)} in interest.`);
      } else if (withPlan.payoffYear) {
        add('info', `Mortgage cleared in ${withPlan.payoffYear}`,
          `Total interest over the remaining term is about ${fmt(withPlan.totalInterest)}. Add monthly overpayments or lump sums in the Mortgage section to see the effect of repaying early.`);
      } else {
        add('serious', 'Mortgage never cleared',
          'On the payment entered the balance is not repaid within the plan horizon — check the monthly payment against the interest rate.');
      }
      const isaMean = state.assumptions.returns.isa.mean;
      if (+m.rate > isaMean) {
        add('info', 'Overpaying beats expected investment returns',
          `The mortgage rate (${m.rate}%) is above your assumed investment return (${isaMean}%), so overpaying is the better guaranteed use of spare cash right now.`);
      } else {
        add('info', 'Investing may beat overpaying',
          `Your assumed investment return (${isaMean}%) is above the mortgage rate (${m.rate}%) — investing spare cash may end up ahead, though overpaying is risk-free. The stress test shows how much that gap can vary.`);
      }
    }

    /* -- state pension --------------------------------------------------------- */
    state.people.forEach(p => {
      if (!p.statePension.include) {
        add('warning', `${p.name}: no state pension in the plan`,
          'The full new state pension is worth about £12,500 a year. Check your forecast and National Insurance record at gov.uk/check-state-pension — voluntary contributions to fill gaps are usually excellent value.');
      } else if ((+p.statePension.amount || 0) < cfg.fullNewStatePension * 0.95) {
        add('info', `${p.name}: state pension below the full rate`,
          'You have entered less than the full new state pension. If the shortfall is due to National Insurance gaps, voluntary Class 3 contributions may top it up cheaply — check gov.uk/check-state-pension.');
      }
    });

    const order = { critical: 0, serious: 1, warning: 2, good: 3, info: 4 };
    out.sort((a, b) => order[a.level] - order[b.level]);
    return out;
  }

  return { build };
})();

if (typeof module !== 'undefined') module.exports = INSIGHTS;
