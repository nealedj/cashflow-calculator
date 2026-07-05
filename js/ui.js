/* UI: form building bound to the plan state, tab rendering, charts,
   persistence wiring. No frameworks — small DOM helpers only. */
'use strict';

(() => {

  /* ---- state ------------------------------------------------------------ */
  let state = MODEL.load() || MODEL.examplePlan();
  let results = { baseline: null, scenarios: null, mc: null };
  let activeTab = localStorage.getItem('cashflow-tab') || 'plan';
  let mcTimer = null, saveTimer = null;

  /* ---- DOM helpers -------------------------------------------------------- */
  function h(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'html') n.innerHTML = v;
      else if (v !== null && v !== undefined) n.setAttribute(k, v);
    }
    for (const k of kids.flat(9)) if (k !== null && k !== undefined) n.append(k.nodeType ? k : String(k));
    return n;
  }
  const $ = sel => document.querySelector(sel);

  const getPath = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
  function setPath(obj, path, v) {
    const ks = path.split('.'); const last = ks.pop();
    ks.reduce((o, k) => o[k], obj)[last] = v;
  }

  const fmtM = CHARTS.fmtMoney, fmtF = CHARTS.fmtFull;

  /* ---- change pipeline ------------------------------------------------------ */
  function onChange() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => MODEL.save(state), 300);
    recompute();
  }

  function recompute() {
    results.baseline = ENGINE.simulate(state);
    results.scenarios = STRESS.scenarios(state);
    results.mc = null;
    clearTimeout(mcTimer);
    mcTimer = setTimeout(() => {
      results.mc = STRESS.monteCarlo(state);
      if (activeTab !== 'plan') renderTab(activeTab);
    }, 400);
    if (activeTab !== 'plan') renderTab(activeTab);
  }

  /* ---- field builders --------------------------------------------------------- */
  function numField(label, path, opts = {}) {
    const input = h('input', {
      type: 'number', value: getPath(state, path) ?? '',
      step: opts.step ?? 'any', ...(opts.min !== undefined ? { min: opts.min } : {}),
      oninput: e => { setPath(state, path, e.target.value === '' ? (opts.empty ?? 0) : +e.target.value); onChange(); },
    });
    return h('div', { class: 'field' }, h('label', null, label), input,
      opts.unit ? h('span', { class: 'unit' }, opts.unit) : null);
  }
  function textField(label, path) {
    return h('div', { class: 'field' }, h('label', null, label),
      h('input', { type: 'text', value: getPath(state, path) ?? '', oninput: e => { setPath(state, path, e.target.value); onChange(); } }));
  }
  function checkField(label, path, rerender) {
    const input = h('input', {
      type: 'checkbox',
      onchange: e => { setPath(state, path, e.target.checked); onChange(); if (rerender) renderPlan(); },
    });
    input.checked = !!getPath(state, path);
    return h('div', { class: 'field' }, h('label', null, label), input);
  }
  function selectField(label, path, options, rerender) {
    const sel = h('select', {
      onchange: e => { setPath(state, path, e.target.value); onChange(); if (rerender) renderPlan(); },
    }, options.map(o => h('option', { value: o.value }, o.label)));
    sel.value = getPath(state, path);
    return h('div', { class: 'field' }, h('label', null, label), sel);
  }

  /* Small inline input for list rows. */
  function rowInput(item, key, label, opts = {}) {
    const input = h('input', {
      type: opts.type || 'number', value: item[key] ?? '',
      class: opts.wide ? 'wide' : null, step: opts.step ?? 'any',
      oninput: e => {
        item[key] = (opts.type === 'text') ? e.target.value
          : e.target.value === '' ? null : +e.target.value;
        onChange();
      },
    });
    return h('label', null, label, input);
  }
  function rowSelect(item, key, label, options) {
    const sel = h('select', { onchange: e => { item[key] = e.target.value; onChange(); } },
      options.map(o => h('option', { value: o.value }, o.label)));
    sel.value = item[key];
    return h('label', null, label, sel);
  }
  function removeBtn(arr, item, container, renderList) {
    return h('button', {
      class: 'btn small danger', onclick: () => {
        arr.splice(arr.indexOf(item), 1); onChange(); renderList();
      },
    }, 'Remove');
  }

  /* Generic editable list (DB pensions, gilts, events, ...). */
  function rowList(title, hint, arr, makeRow, makeNew, addLabel) {
    const wrap = h('div');
    const listEl = h('div', { class: 'row-list' });
    const render = () => {
      listEl.innerHTML = '';
      for (const item of arr) {
        const row = h('div', { class: 'row-item' }, makeRow(item, render));
        row.append(h('span', { class: 'spacer' }), removeBtn(arr, item, listEl, render));
        listEl.append(row);
      }
    };
    render();
    wrap.append(
      h('h3', null, title),
      hint ? h('p', { class: 'hint' }, hint) : '',
      listEl,
      h('button', { class: 'btn small', onclick: () => { arr.push(makeNew()); onChange(); render(); } }, addLabel),
    );
    return wrap;
  }

  /* ---- Plan tab -------------------------------------------------------------- */
  function personCard(p, idx) {
    const card = h('div', { class: 'card' });
    card.append(
      h('h2', null, p.name || `Person ${idx + 1}`),
      h('div', { class: 'grid2' },
        h('div', null,
          textField('Name', `people.${idx}.name`),
          numField('Age now', `people.${idx}.age`, { min: 18, step: 1 }),
          numField('Retirement age', `people.${idx}.retireAge`, { min: 40, step: 1 }),
          numField('Plan to age', `people.${idx}.planToAge`, { min: 60, step: 1 }),
          numField('Gross salary (£/yr)', `people.${idx}.salary`, { min: 0 }),
          numField('Your pension contribution (% of salary)', `people.${idx}.pensionContribPct`, { min: 0 }),
          numField('Employer contribution (% of salary)', `people.${idx}.employerContribPct`, { min: 0 }),
        ),
        h('div', null,
          numField('DC pension pot today (£)', `people.${idx}.dcBalance`, { min: 0 }),
          numField('ISA balance (£)', `people.${idx}.isaBalance`, { min: 0 }),
          numField('GIA balance (£)', `people.${idx}.giaBalance`, { min: 0 }),
          numField('GIA cost basis (£)', `people.${idx}.giaCostBasis`, { min: 0 }),
          numField('Cash savings (£)', `people.${idx}.cashBalance`, { min: 0 }),
          checkField('Include state pension', `people.${idx}.statePension.include`),
          numField('State pension (£/yr, today)', `people.${idx}.statePension.amount`, { min: 0 }),
          numField('State pension age', `people.${idx}.statePension.startAge`, { min: 60, step: 1 }),
        ),
      ),
      rowList('Defined-benefit pensions',
        'Annual pension in today’s money at the scheme’s normal retirement age. Revalued with inflation until then.',
        p.dbPensions,
        (db) => [
          rowInput(db, 'name', 'Scheme', { type: 'text', wide: true }),
          rowInput(db, 'amount', '£/yr (today)'),
          rowInput(db, 'startAge', 'From age', { step: 1 }),
          rowSelect(db, 'indexation', 'Increases', [
            { value: 'cpi', label: 'CPI' }, { value: 'cpiMax2.5', label: 'CPI max 2.5%' },
            { value: 'cpiMax5', label: 'CPI max 5%' }, { value: 'fixed', label: 'Fixed %' },
            { value: 'none', label: 'None' },
          ]),
          rowInput(db, 'fixedRate', 'Fixed %'),
          rowInput(db, 'survivorPct', 'Survivor %'),
        ],
        () => ({ id: MODEL.uid(), name: 'DB scheme', amount: 5000, startAge: 65, indexation: 'cpi', fixedRate: 3, survivorPct: 50 }),
        '+ Add DB pension'),
      rowList('Gilts & bonds held to maturity',
        'Held at face value; coupons are taxed as savings interest, redemption and sale gains are CGT-free. Proceeds land in cash at maturity.',
        p.gilts,
        (g) => [
          rowInput(g, 'name', 'Holding', { type: 'text', wide: true }),
          rowInput(g, 'nominal', 'Nominal £'),
          rowInput(g, 'coupon', 'Coupon %'),
          rowInput(g, 'maturityYear', 'Matures', { step: 1 }),
        ],
        () => ({ id: MODEL.uid(), name: 'Gilt', nominal: 10000, coupon: 0.5, maturityYear: state.settings.startYear + 3 }),
        '+ Add gilt'),
    );
    return card;
  }

  function renderPlan() {
    const panel = $('#panel-plan');
    panel.innerHTML = '';
    const two = state.people.length === 2;

    // one / two people toggle
    const pplToggle = h('div', { class: 'pill-toggle', role: 'group' },
      h('button', {
        'aria-pressed': String(!two), onclick: () => {
          if (state.people.length > 1) { state.people.length = 1; onChange(); renderPlan(); }
        },
      }, 'One person'),
      h('button', {
        'aria-pressed': String(two), onclick: () => {
          if (state.people.length === 1) { state.people.push(MODEL.defaultPerson('Person 2')); onChange(); renderPlan(); }
        },
      }, 'Two people'),
    );
    panel.append(h('div', { class: 'card' },
      h('h2', null, 'Who is this plan for?'),
      h('p', { class: 'hint' }, 'All figures live only in this browser (localStorage). Use Export for a backup file.'),
      pplToggle));

    state.people.forEach((p, i) => panel.append(personCard(p, i)));

    // household spending
    const hh = h('div', { class: 'card' },
      h('h2', null, 'Household spending'),
      h('p', { class: 'hint' }, 'Net annual spending in today’s money, excluding the mortgage (added separately). It rises with inflation in the projection.'),
      numField('Annual spending (£, today)', 'household.spendingBase', { min: 0 }),
      state.people.length === 2 ? numField('Spending if only one of you is left (%)', 'household.survivorSpendPct', { min: 0 }) : '',
      rowList('Spending changes with age', `Set a new spending level from a given age (${state.people[0].name || 'person 1'}’s age).`,
        state.household.spendingSteps,
        (st) => [rowInput(st, 'age', 'From age', { step: 1 }), rowInput(st, 'amount', '£/yr (today)')],
        () => ({ id: MODEL.uid(), age: 75, amount: Math.round((state.household.spendingBase || 40000) * 0.85) }),
        '+ Add spending change'),
    );
    panel.append(hh);

    // mortgage
    const m = state.household.mortgage;
    const mort = h('div', { class: 'card' },
      h('h2', null, 'Mortgage'),
      checkField('Include a mortgage', 'household.mortgage.include', true),
    );
    if (m.include) {
      mort.append(
        h('div', { class: 'grid2' },
          h('div', null,
            numField('Outstanding balance (£)', 'household.mortgage.balance', { min: 0 }),
            numField('Interest rate (%)', 'household.mortgage.rate', { min: 0 }),
            numField('Monthly payment (£)', 'household.mortgage.monthlyPayment', { min: 0 }),
          ),
          h('div', null,
            numField('Extra monthly overpayment (£)', 'household.mortgage.overpayMonthly', { min: 0 }),
            checkField('Interest-only', 'household.mortgage.interestOnly'),
            numField('Repay in full in year (blank = never)', 'household.mortgage.repayFullyYear', { step: 1, empty: null }),
          ),
        ),
        rowList('One-off lump-sum repayments', 'Paid from your savings/investments in that year.',
          m.lumpSums,
          (ls) => [rowInput(ls, 'year', 'Year', { step: 1 }), rowInput(ls, 'amount', 'Amount £')],
          () => ({ id: MODEL.uid(), year: state.settings.startYear + 2, amount: 10000 }),
          '+ Add lump sum'),
      );
    }
    panel.append(mort);

    // one-off events
    panel.append(h('div', { class: 'card' },
      h('h2', null, 'One-off events'),
      h('p', { class: 'hint' }, 'Ad-hoc additions and costs — an inheritance, a new car, house works. Amounts are in today’s money; income lands in cash and is swept into ISAs/GIA.'),
      rowList('', null, state.household.events,
        (ev) => [
          rowInput(ev, 'desc', 'What', { type: 'text', wide: true }),
          rowInput(ev, 'year', 'Year', { step: 1 }),
          rowSelect(ev, 'type', 'Type', [{ value: 'income', label: 'Money in' }, { value: 'expense', label: 'Money out' }]),
          rowInput(ev, 'amount', 'Amount £ (today)'),
        ],
        () => ({ id: MODEL.uid(), year: state.settings.startYear + 5, amount: 10000, type: 'expense', desc: 'One-off cost' }),
        '+ Add event'),
    ));

    // assumptions
    const A = state.assumptions;
    panel.append(h('div', { class: 'card' },
      h('h2', null, 'Assumptions'),
      h('div', { class: 'grid2' },
        h('div', null,
          numField('Inflation (CPI, %/yr)', 'assumptions.inflation'),
          numField('Salary growth (%/yr)', 'assumptions.salaryGrowth'),
          numField('State pension growth floor (%/yr)', 'assumptions.statePensionGrowth'),
          numField('GIA dividend yield (%/yr)', 'assumptions.giaDividendYield'),
          numField('Cash buffer (months of spending)', 'assumptions.cashBufferMonths', { min: 0 }),
          selectField('Withdrawal order', 'settings.withdrawalOrder', [
            { value: 'taxEfficient', label: 'Tax-efficient (recommended)' },
            { value: 'pensionFirst', label: 'Pension first' },
            { value: 'isaFirst', label: 'ISA first' },
            { value: 'giaFirst', label: 'GIA first' },
          ]),
        ),
        h('div', null,
          numField('Pension return (%/yr)', 'assumptions.returns.pension.mean'),
          numField('ISA return (%/yr)', 'assumptions.returns.isa.mean'),
          numField('GIA return (%/yr)', 'assumptions.returns.gia.mean'),
          numField('Cash interest (%/yr)', 'assumptions.returns.cash.mean'),
          numField('Equity volatility (%, for stress test)', 'assumptions.returns.pension.vol'),
          numField('Inflation volatility (%, for stress test)', 'assumptions.inflationVol'),
          numField('Monte Carlo runs', 'assumptions.mcRuns', { min: 100, step: 100 }),
        ),
      ),
      h('details', { class: 'adv' },
        h('summary', null, 'Tax settings (2026/27 defaults)'),
        h('div', { class: 'grid2' },
          h('div', null,
            numField('Personal allowance (£)', 'assumptions.tax.personalAllowance'),
            numField('Basic-rate band width (£)', 'assumptions.tax.basicBand'),
            numField('Additional-rate threshold (£)', 'assumptions.tax.additionalThreshold'),
            numField('CGT allowance (£)', 'assumptions.tax.cgtAllowance'),
            numField('Dividend allowance (£)', 'assumptions.tax.dividendAllowance'),
            numField('ISA allowance (£/yr each)', 'assumptions.tax.isaAllowance'),
          ),
          h('div', null,
            numField('Pension lump-sum allowance (£)', 'assumptions.tax.lumpSumAllowance'),
            numField('Pension annual allowance (£)', 'assumptions.tax.pensionAnnualAllowance'),
            numField('Minimum pension access age', 'assumptions.tax.dcMinAccessAge', { step: 1 }),
            numField('Tax bands frozen until (year)', 'assumptions.bandsFrozenUntil', { step: 1 }),
            numField('Savings tax rates apply from (year)', 'assumptions.tax.savingsRatesFrom', { step: 1 }),
            numField('Savings tax: basic rate (%)', 'assumptions.tax.savingsBasic'),
            numField('Savings tax: higher rate (%)', 'assumptions.tax.savingsHigher'),
            numField('Savings tax: additional rate (%)', 'assumptions.tax.savingsAdditional'),
            state.people.map((p, i) => numField(`${p.name}: pension access age`, `people.${i}.dcAccessAge`, { step: 1 })),
          ),
        ),
      ),
      h('p', { class: 'hint' }, 'Returns are nominal (before inflation). Thresholds are held at today’s values until the frozen-until year, then rise with inflation.'),
    ));
  }

  /* ---- shared: deflate to today's money if selected ------------------------------ */
  const defl = (v, row) => state.settings.displayReal ? v / row.cumInfl : v;
  const moneyMode = () => state.settings.displayReal ? 'today’s money' : 'future (nominal) money';

  function tile(label, value, opts = {}) {
    return h('div', { class: 'tile' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' + (opts.good ? ' good' : opts.bad ? ' bad' : '') }, value),
      opts.sub ? h('div', { class: 'sub' }, opts.sub) : '');
  }

  /* ---- Results tab ------------------------------------------------------------------ */
  function renderResults() {
    const panel = $('#panel-results');
    panel.innerHTML = '';
    const B = results.baseline;
    if (!B || !B.rows.length) { panel.append(h('p', null, 'Add at least one person to see results.')); return; }
    const rows = B.rows;

    const tiles = h('div', { class: 'tiles' });
    tiles.append(
      B.summary.success
        ? tile('Plan status', 'Works ✓', { good: true, sub: 'spending fully funded on central assumptions' })
        : tile('Plan status', 'Shortfall ✕', { bad: true, sub: `money runs short from ${B.summary.firstUnmetYear}` }),
      tile('Wealth at end of plan', fmtM(B.summary.finalWealthReal), { sub: `in today's money, ${B.summary.endYear}` }),
      tile('Lifetime tax', fmtM(B.summary.lifetimeTax), { sub: 'income tax, NI + CGT, nominal' }),
      state.household.mortgage.include
        ? tile('Mortgage paid off', B.summary.mortgagePayoffYear ?? 'never', { sub: 'with planned overpayments' }) : '',
      tile('Stress-test success', results.mc ? Math.round(results.mc.successRate * 100) + '%' : '…',
        { sub: results.mc ? `${results.mc.runs} simulated histories` : 'computing' }),
    );
    panel.append(tiles);

    // income vs spending
    const years = rows.map(r => r.year);
    const tipTitle = i => `${rows[i].year} · age ${rows[i].ages.filter((a, k) => rows[i].alive[k]).join(' / ')}`;
    const incomeCard = h('div', { class: 'card' },
      h('h2', null, 'Cash flow: income vs spending'),
      h('p', { class: 'hint' }, `Where each year's spending comes from, in ${moneyMode()}. The red line is spending plus tax.`));
    const cfChart = h('div');
    incomeCard.append(cfChart);
    panel.append(incomeCard);
    CHARTS.stackedBars(cfChart, {
      x: years, tipTitle,
      series: [
        { name: 'Salary', color: 'var(--s1)', values: rows.map(r => defl(r.income.salary, r)) },
        { name: 'DB pension', color: 'var(--s2)', values: rows.map(r => defl(r.income.db, r)) },
        { name: 'State pension', color: 'var(--s3)', values: rows.map(r => defl(r.income.statePension, r)) },
        { name: 'DC drawdown', color: 'var(--s5)', values: rows.map(r => defl(r.income.dcWithdrawal, r)) },
        { name: 'Capital withdrawals', color: 'var(--s7)', values: rows.map(r => defl(r.income.isaWithdrawal + r.income.giaWithdrawal + r.income.giltRedemption, r)) },
        { name: 'Interest & dividends', color: 'var(--s8)', values: rows.map(r => defl(r.income.interest + r.income.dividends, r)) },
        { name: 'One-off income', color: 'var(--s4)', values: rows.map(r => defl(r.income.other, r)) },
      ],
      line: { name: 'Spending + tax', color: 'var(--s6)', values: rows.map(r => defl(r.spending.total + r.tax, r)) },
    });

    // wealth by wrapper
    const wealthCard = h('div', { class: 'card' },
      h('h2', null, 'Wealth by tax wrapper'),
      h('p', { class: 'hint' }, `Balances at each year end in ${moneyMode()}.`));
    const wChart = h('div');
    wealthCard.append(wChart);
    panel.append(wealthCard);
    CHARTS.stackedArea(wChart, {
      x: years, tipTitle,
      series: [
        { name: 'DC pensions', color: 'var(--s1)', values: rows.map(r => defl(r.balances.dc, r)) },
        { name: 'ISAs', color: 'var(--s2)', values: rows.map(r => defl(r.balances.isa, r)) },
        { name: 'GIA', color: 'var(--s3)', values: rows.map(r => defl(r.balances.gia, r)) },
        { name: 'Cash', color: 'var(--s4)', values: rows.map(r => defl(r.balances.cash, r)) },
        { name: 'Gilts', color: 'var(--s5)', values: rows.map(r => defl(r.balances.gilts, r)) },
      ],
      lines: state.household.mortgage.include
        ? [{ name: 'Mortgage', color: 'var(--s6)', values: rows.map(r => defl(r.mortgageBalance, r)) }] : [],
    });
  }

  /* ---- Stress tab ------------------------------------------------------------------ */
  function renderStress() {
    const panel = $('#panel-stress');
    panel.innerHTML = '';
    const mc = results.mc;

    const tiles = h('div', { class: 'tiles' });
    if (mc) {
      const pct = Math.round(mc.successRate * 100);
      tiles.append(
        tile('Success rate', pct + '%', { good: pct >= 90, bad: pct < 75, sub: `spending met in full in ${mc.runs} runs` }),
        tile('Median wealth at end', fmtM(mc.medianFinal), { sub: 'today’s money' }),
        tile('Bottom-decile wealth at end', fmtM(mc.p10Final), { sub: '1-in-10 bad outcome' }),
        tile('Earliest money-out age', mc.earliestDepletionAge ?? 'never', { sub: mc.depletionAges.length ? `${mc.depletionAges.length} failing runs` : 'no failing runs' }),
      );
    } else tiles.append(tile('Stress test', '…', { sub: 'computing' }));
    panel.append(tiles);

    if (mc) {
      const fanCard = h('div', { class: 'card' },
        h('h2', null, 'Range of outcomes'),
        h('p', { class: 'hint' }, `Total household wealth across ${mc.runs} simulated market histories, in today's money. Returns are drawn randomly each year using your volatility assumptions; the state pension triple-lock and DB indexation respond to simulated inflation.`));
      const fc = h('div');
      fanCard.append(fc);
      panel.append(fanCard);
      CHARTS.fan(fc, {
        x: mc.years, bands: mc.bands,
        tipTitle: i => String(mc.years[i]),
      });
    }

    if (results.scenarios) {
      const tbl = h('table', { class: 'data' },
        h('thead', null, h('tr', null,
          h('th', null, 'Scenario'), h('th', null, 'What happens'), h('th', null, 'Outcome'),
          h('th', null, 'Money runs out'), h('th', null, 'Lowest wealth'), h('th', null, 'Wealth at end'))),
        h('tbody', null, results.scenarios.map(sc => h('tr', null,
          h('td', null, sc.name),
          h('td', { class: 'muted' }, sc.desc),
          h('td', { class: sc.success ? 'ok-cell' : 'fail-cell' }, sc.success ? 'Funded ✓' : `Short by ${fmtM(sc.unmet)}`),
          h('td', null, sc.depletionAge ? `age ${Math.round(sc.depletionAge)}` : '—'),
          h('td', null, fmtM(sc.minWealthReal)),
          h('td', null, fmtM(sc.finalWealthReal)),
        ))));
      panel.append(h('div', { class: 'card' },
        h('h2', null, 'Named scenarios'),
        h('p', { class: 'hint' }, 'Deterministic what-ifs applied to your plan. Wealth figures are in today’s money.'),
        h('div', { class: 'table-wrap' }, tbl)));
    }
  }

  /* ---- Insights tab --------------------------------------------------------------- */
  function renderInsights() {
    const panel = $('#panel-insights');
    panel.innerHTML = '';
    if (!results.baseline) return;
    const items = INSIGHTS.build(state, results.baseline, results.mc);
    const icons = { good: '✓', warning: '⚠', serious: '⚠', critical: '✕', info: 'ℹ' };
    for (const it of items) {
      panel.append(h('div', { class: 'insight ' + it.level },
        h('span', { class: 'icon' }, icons[it.level]),
        h('div', null,
          h('div', { class: 'title' }, `${it.title}`),
          h('div', { class: 'text' }, it.text))));
    }
    panel.append(h('p', { class: 'muted', style: 'font-size:12.5px' },
      'These are rule-of-thumb observations from the projection, not financial or tax advice.'));
  }

  /* ---- Table tab ------------------------------------------------------------------- */
  function tableColumns() {
    return [
      ['Year', r => r.year],
      ['Ages', r => r.ages.map((a, i) => r.alive[i] ? a : '—').join(' / ')],
      ['Salary', r => fmtF(defl(r.income.salary, r))],
      ['DB', r => fmtF(defl(r.income.db, r))],
      ['State pension', r => fmtF(defl(r.income.statePension, r))],
      ['DC drawdown', r => fmtF(defl(r.income.dcWithdrawal, r))],
      ['ISA/GIA/gilts out', r => fmtF(defl(r.income.isaWithdrawal + r.income.giaWithdrawal + r.income.giltRedemption, r))],
      ['Int + div', r => fmtF(defl(r.income.interest + r.income.dividends, r))],
      ['One-offs', r => fmtF(defl(r.income.other - 0, r))],
      ['Tax', r => fmtF(defl(r.tax, r))],
      ['Spending', r => fmtF(defl(r.spending.total, r))],
      ['Unmet', r => r.unmet > 1 ? fmtF(defl(r.unmet, r)) : ''],
      ['Pensions', r => fmtF(defl(r.balances.dc, r))],
      ['ISAs', r => fmtF(defl(r.balances.isa, r))],
      ['GIA', r => fmtF(defl(r.balances.gia, r))],
      ['Gilts', r => fmtF(defl(r.balances.gilts, r))],
      ['Cash', r => fmtF(defl(r.balances.cash, r))],
      ['Mortgage', r => fmtF(defl(r.mortgageBalance, r))],
    ];
  }

  function renderTable() {
    const panel = $('#panel-table');
    panel.innerHTML = '';
    if (!results.baseline) return;
    const rows = results.baseline.rows;
    const cols = tableColumns();
    const tbl = h('table', { class: 'data' },
      h('thead', null, h('tr', null, cols.map(c => h('th', null, c[0])))),
      h('tbody', null, rows.map(r => h('tr', { class: r.unmet > 1 ? 'bad' : null },
        cols.map(c => h('td', null, String(c[1](r))))))));
    panel.append(h('div', { class: 'card' },
      h('h2', null, 'Year-by-year detail'),
      h('p', { class: 'hint' }, `All figures in ${moneyMode()}. Rows in red have unmet spending.`),
      h('button', {
        class: 'btn small', onclick: () => {
          const esc = s => '"' + String(s).replace(/"/g, '""').replace(/[−£]/g, m => m === '−' ? '-' : '') + '"';
          const csv = [cols.map(c => esc(c[0])).join(',')]
            .concat(rows.map(r => cols.map(c => esc(c[1](r))).join(','))).join('\n');
          download('retirement-plan-projection.csv', csv, 'text/csv');
        },
      }, 'Download CSV'),
      h('div', { class: 'table-wrap', style: 'max-height:70vh;overflow-y:auto;margin-top:10px' }, tbl)));
  }

  /* ---- tabs & header ------------------------------------------------------------------ */
  const TABS = [
    ['plan', 'Plan', renderPlan],
    ['results', 'Results', renderResults],
    ['stress', 'Stress test', renderStress],
    ['insights', 'Tax & insights', renderInsights],
    ['table', 'Year table', renderTable],
  ];

  function renderTab(name) {
    for (const [id, , render] of TABS) {
      const panel = $('#panel-' + id);
      panel.hidden = id !== name;
      if (id === name) render();
    }
    document.querySelectorAll('nav.tabs button').forEach(b =>
      b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    activeTab = name;
    localStorage.setItem('cashflow-tab', name);
  }

  function download(filename, text, type) {
    const blob = new Blob([text], { type: type || 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: filename });
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function buildHeader() {
    const nav = $('nav.tabs');
    for (const [id, label] of TABS) {
      nav.append(h('button', { 'data-tab': id, onclick: () => renderTab(id) }, label));
    }

    // today's / future money
    const moneyToggle = h('div', { class: 'pill-toggle' });
    const setPressed = () => {
      moneyToggle.children[0].setAttribute('aria-pressed', String(state.settings.displayReal));
      moneyToggle.children[1].setAttribute('aria-pressed', String(!state.settings.displayReal));
    };
    moneyToggle.append(
      h('button', { onclick: () => { state.settings.displayReal = true; setPressed(); onChange(); } }, 'Today’s £'),
      h('button', { onclick: () => { state.settings.displayReal = false; setPressed(); onChange(); } }, 'Future £'),
    );
    const actions = $('.header-actions');
    actions.append(moneyToggle);
    setPressed();

    // theme cycle
    const themeBtn = h('button', { class: 'btn small' }, 'Theme: auto');
    const applyTheme = (t) => {
      if (t === 'auto') delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = t;
      themeBtn.textContent = 'Theme: ' + t;
      localStorage.setItem('cashflow-theme', t);
    };
    themeBtn.addEventListener('click', () => {
      const order = ['auto', 'light', 'dark'];
      const cur = localStorage.getItem('cashflow-theme') || 'auto';
      applyTheme(order[(order.indexOf(cur) + 1) % 3]);
    });
    applyTheme(localStorage.getItem('cashflow-theme') || 'auto');
    actions.append(themeBtn);

    actions.append(
      h('button', {
        class: 'btn small', onclick: () => {
          if (confirm('Replace the current plan with the built-in example?')) {
            state = MODEL.examplePlan(); MODEL.save(state); recompute(); renderTab(activeTab);
          }
        },
      }, 'Example'),
      h('button', {
        class: 'btn small',
        onclick: () => download('retirement-plan.json', MODEL.exportJson(state)),
      }, 'Export'),
      h('button', {
        class: 'btn small', onclick: () => $('#import-file').click(),
      }, 'Import'),
      h('button', {
        class: 'btn small danger', onclick: () => {
          if (confirm('Delete the plan stored in this browser and start fresh?')) {
            MODEL.reset(); state = MODEL.defaultState(); MODEL.save(state); recompute(); renderTab(activeTab);
          }
        },
      }, 'Reset'),
    );

    $('#import-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        state = MODEL.importJson(await file.text());
        MODEL.save(state); recompute(); renderTab(activeTab);
      } catch (err) { alert('Could not import that file: ' + err.message); }
      e.target.value = '';
    });
  }

  /* ---- boot ---------------------------------------------------------------------------- */
  window.addEventListener('resize', (() => {
    let t;
    return () => { clearTimeout(t); t = setTimeout(() => { if (activeTab !== 'plan') renderTab(activeTab); }, 200); };
  })());

  document.addEventListener('DOMContentLoaded', () => {
    buildHeader();
    MODEL.save(state);      // persist example on first visit
    recompute();
    renderTab(activeTab);
  });

})();
