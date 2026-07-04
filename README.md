# Retirement Cashflow Planner

A single-page, fully client-side UK retirement calculator. Open `index.html` (or the
GitHub Pages site) and everything — projection engine, Monte Carlo stress testing,
charts — runs in your browser. **No data ever leaves the browser**: the plan is saved
to `localStorage`, with JSON export/import for backups.

## Features

- **One or two people**, each with their own retirement age, life expectancy and accounts
- **DC pensions** with salary contributions, growth, minimum access age, and withdrawals
  modelled as 25% tax-free / 75% taxable (lump-sum allowance tracked)
- **DB pensions** (multiple schemes): CPI revaluation before payment, CPI / capped /
  fixed indexation in payment, survivor percentages
- **State pension** per person with a triple-lock-style growth floor
- **ISAs, GIAs and cash**, with a configurable cash buffer and automatic tax-efficient
  sweeping of surplus cash into ISAs (up to the allowance) then GIA
- **Gilts held to maturity**: coupons taxed as interest, CGT-free redemption, proceeds to cash
- **Mortgage** with monthly amortisation, regular overpayments, ad-hoc lump-sum
  repayments and full-early-repayment planning, plus interest-saved analysis
- **Ad-hoc one-off events** (inheritances, cars, house works) in today's money
- **Cash-flow model**: year-by-year income vs spending, spending steps by age,
  survivor spending adjustment
- **Tax engine**: income tax with PA taper, savings starting rate + PSA, dividend rates,
  CGT with allowance, fiscal drag (frozen bands until a chosen year, CPI-indexed after)
- **Withdrawal strategies**: tax-efficient (fill personal allowance from pension, use CGT
  allowance, then pension to top of basic rate, then ISA), pension-first, ISA-first, GIA-first
- **Stress testing**: seeded Monte Carlo (fan chart, success rate, depletion ages) and named
  deterministic scenarios (early crash, low returns, high inflation, long life, combined)
- **Tax & insights**: rule-based observations — unused personal allowances, higher-rate
  years, Bed & ISA, gilt coupon efficiency, spouse income balance, annual allowance,
  overpay-vs-invest, state pension top-ups
- Today's-money / nominal display toggle, light & dark themes, year-by-year table with CSV export

## Hosting on GitHub Pages

The site is pure static files, deployed by `.github/workflows/pages.yml` on every push
to `main`. One-time setup: in the repository go to **Settings → Pages** and set
**Source** to **GitHub Actions**. The site then publishes to
`https://<user>.github.io/cashflow-calculator/`.

(Deploying from a branch also works — set Source to "Deploy from a branch", pick `main`
and `/ (root)` — the workflow is just faster and needs no Jekyll.)

## Development

No build step. Open `index.html` in a browser, or serve locally:

```sh
python3 -m http.server 8000
```

The engine files run under Node too, which is handy for testing:
each `js/*.js` file exports its module when `module` is defined.

## Model notes

Deliberate simplifications — check anything that matters against real rules:

- Yearly time steps; investment growth is applied to opening balances.
- DC withdrawals are modelled UFPLS-style (25% tax-free / 75% taxable per withdrawal),
  capped by the lump-sum allowance. Drawdown-with-PCLS-upfront isn't modelled separately.
- GIA taxation: a fixed dividend yield is taxed annually and reinvested; capital gains are
  realised proportionally on withdrawal against a pooled cost basis.
- Gilts are held at face value (no mark-to-market); selling before maturity realises face value.
- On a first death, assets pass to the survivor (spouse exemption / ISA APS assumed);
  DB schemes pay their survivor percentage; state pension stops; spending drops to the
  configured survivor percentage. Inheritance tax is out of scope.
- National Insurance, Scottish tax bands, student loans, child benefit and
  tapered annual allowance are not modelled.
- Salary contributions use a net-pay arrangement (contributions reduce taxable pay).

This is a planning tool, not financial, tax or investment advice.
