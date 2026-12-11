import { describe, expect, it } from 'vitest'
import {
  buildWeekSnapshot,
  crossCheckDay,
  estimateProfit,
  isPeakDate,
  isSettled,
  mergeDayFacts,
  parseAdsDay,
  parseReturnsDay,
  parseSalesDay,
  referencePrices,
  sumFacts,
  weekIdOf,
  weekStartOf,
} from '../src/lib/dailyFacts.js'
import { WEEK_COLUMNS } from '../src/lib/weekColumns.js'

const salesRaw = (date, items, extra = {}) => ({
  _meta: { tool: 'get_asin_sales' },
  data: {
    startDate: date,
    endDate: date,
    provisional: false,
    salesDataThrough: '2026-12-07',
    stores: [
      {
        storeCode: 'TZH',
        units: items.reduce((s, i) => s + i.units, 0),
        amount: items.reduce((s, i) => s + i.amount, 0),
        items: items.map((i) => ({ productName: '锅', sellerSkus: ['SKU'], orders: i.units, vineUnits: 0, ...i })),
      },
    ],
    truncated: false,
    ...extra,
  },
})

describe('parseSalesDay', () => {
  it('parses a single day and indexes by shop::asin', () => {
    const s = parseSalesDay(salesRaw('2026-12-01', [{ asin: 'B1', units: 3, amount: 60 }]), '2026-12-01')
    expect(s.errors).toEqual([])
    expect(s.items.get('TZH::B1')).toMatchObject({ units: 3, amount: 60, name: '锅' })
    expect(s.stores.TZH).toEqual({ units: 3, amount: 60 })
  })

  it('rejects wrong range, truncated and mismatched totals', () => {
    const raw = salesRaw('2026-12-01', [{ asin: 'B1', units: 3, amount: 60 }], { truncated: true })
    raw.data.stores[0].units = 4
    const s = parseSalesDay(raw, '2026-12-02')
    expect(s.errors.join('\n')).toMatch(/应为单日 2026-12-02/)
    expect(s.errors.join('\n')).toMatch(/truncated/)
    expect(s.errors.join('\n')).toMatch(/明细件数 3 ≠ 店铺合计 4/)
  })
})

describe('parseAdsDay / parseReturnsDay / crossCheckDay', () => {
  const adsPage = (rows, total = rows.length) => ({
    _meta: { storeCode: 'TZH', startDate: '2026-12-01', endDate: '2026-12-01', pagination: { total } },
    data: { rows },
  })
  it('sums ads and catches unpaged results', () => {
    const a = parseAdsDay([adsPage([{ advertisedAsin: 'B1', cost: 5.5, sales: 20, impressions: 10, clicks: 2, purchases: 1, unitsSold: 1, totalUnits: 3 }], 2)], 'TZH', '2026-12-01')
    expect(a.items.get('TZH::B1')).toMatchObject({ adCost: 5.5, adSales: 20, adUnits: 1 })
    expect(a.errors.join()).toMatch(/没翻完页/)
  })

  it('cross-checks units across tools', () => {
    const sales = parseSalesDay(salesRaw('2026-12-01', [{ asin: 'B1', units: 3, amount: 60 }]), '2026-12-01')
    const ads = parseAdsDay([adsPage([{ advertisedAsin: 'B1', cost: 1, totalUnits: 2 }])], 'TZH', '2026-12-01')
    const ret = parseReturnsDay(
      { data: { startDate: '2026-12-01', endDate: '2026-12-01', stores: [{ storeCode: 'TZH', items: [{ asin: 'B1', salesUnits: 3, refundNetAmount: -9, sellableUnits: 1, returnUnits: 1 }] }] } },
      '2026-12-01',
    )
    expect(ret.items.get('TZH::B1')).toMatchObject({ refundNet: -9, sellableReturns: 1 })
    const errs = crossCheckDay('2026-12-01', sales, ads, ret)
    expect(errs).toHaveLength(1)
    expect(errs[0]).toMatch(/totalUnits 2 ≠ 当天销量 3/)
  })
})

describe('mergeDayFacts', () => {
  it('replaces a whole category and drops empty rows', () => {
    const s1 = parseSalesDay(salesRaw('2026-12-01', [{ asin: 'B1', units: 3, amount: 0 }, { asin: 'B2', units: 1, amount: 9 }]), '2026-12-01')
    let day = mergeDayFacts(null, { date: '2026-12-01', pulledOn: '2026-12-02', salesThrough: '2026-12-01', sales: s1 })
    expect(day.sales.settled).toBe(false)
    expect(Object.keys(day.items)).toEqual(['TZH::B1', 'TZH::B2'])
    const s2 = parseSalesDay(salesRaw('2026-12-01', [{ asin: 'B1', units: 3, amount: 57 }]), '2026-12-01')
    day = mergeDayFacts(day, { date: '2026-12-01', pulledOn: '2026-12-06', salesThrough: '2026-12-05', sales: s2 })
    expect(day.sales.settled).toBe(true)
    expect(day.items['TZH::B1'].amount).toBe(57)
    expect(day.items['TZH::B2']).toBeUndefined()
  })
})

describe('dates', () => {
  it('settles after 4 days and knows peak season', () => {
    expect(isSettled('2026-12-03', '2026-12-07')).toBe(true)
    expect(isSettled('2026-12-04', '2026-12-07')).toBe(false)
    expect(isPeakDate('2026-10-15')).toBe(true)
    expect(isPeakDate('2027-01-14')).toBe(true)
    expect(isPeakDate('2027-01-15')).toBe(false)
  })

  it('numbers weeks like the ERP export', () => {
    expect(weekIdOf('2026-11-29')).toBe('49周')
    expect(weekIdOf('2026-11-22')).toBe('48周')
    expect(weekIdOf('2026-12-27')).toBe('1周')
    expect(weekStartOf('2026-12-05')).toBe('2026-11-29')
  })
})

describe('estimateProfit', () => {
  const day = (date, settled, items) => ({ date, sales: { settled, salesThrough: '2026-12-07' }, items })
  const days = [
    day('2026-12-01', true, { 'TZH::B1': { units: 10, amount: 200, vine: 1, sellableReturns: 1, refundNet: -18, adCost: 30 } }),
    day('2026-12-06', false, { 'TZH::B1': { units: 5, amount: 40 } }),
  ]
  const costs = { 'TZH::B1': { unitCostCny: 33, firstLegCny: 6.6, fbaPeak: 5, fbaOffPeak: 4, price: 25 } }

  it('sums orders and ad orders; organic orders never go below 0', () => {
    const orderDays = [
      day('2026-12-01', true, { 'TZH::B1': { units: 9, orders: 8, adPurchases: 3 }, 'TZH::B2': { units: 1, orders: 1, adPurchases: 2 } }),
      day('2026-12-02', true, { 'TZH::B1': { units: 4, orders: 4, adPurchases: 1 } }),
    ]
    const { rows } = estimateProfit({ days: orderDays, from: '2026-12-01', to: '2026-12-02', costs: {} })
    expect(rows.get('TZH::B1')).toMatchObject({ orders: 12, adOrders: 4, organicOrders: 8 })
    // 广告归因到别的 ASIN 的成交：广告单 2 > 总订单 1，自然单按 0
    expect(rows.get('TZH::B2')).toMatchObject({ orders: 1, adOrders: 2, organicOrders: 0 })
  })

  it('fills pending revenue with the latest listing price first', () => {
    // 已收敛均价 20，listing 最新售价 25：刚调过价时均价跟不上，按最新售价补
    expect(referencePrices(days).get('TZH::B1')).toBe(20)
    const { rows } = estimateProfit({ days, from: '2026-12-06', to: '2026-12-06', costs })
    const r = rows.get('TZH::B1')
    expect(r.revenue).toBe(125)
    expect(r.filled).toBe(85)
  })

  it('falls back to the settled average price when the cost item has no listing price', () => {
    const noPrice = { 'TZH::B1': { ...costs['TZH::B1'], price: undefined } }
    const { rows } = estimateProfit({ days, from: '2026-12-06', to: '2026-12-06', costs: noPrice })
    const r = rows.get('TZH::B1')
    expect(r.revenue).toBe(100)
    expect(r.filled).toBe(60)
  })

  it('prefers calibrated FBA fee and commission rate when the cost item has them', () => {
    const calibrated = { 'TZH::B1': { ...costs['TZH::B1'], fbaPeakActual: 6, fbaOffPeakActual: 4.5, commissionRate: 0.3 } }
    const r = estimateProfit({ days, from: '2026-12-01', to: '2026-12-01', costs: calibrated }).rows.get('TZH::B1')
    // 12-01 是旺季：FBA 按 fbaPeakActual 6；佣金 200 × 30%
    expect(r.fba).toBe(60)
    expect(r.commission).toBe(60)
    // Vine 成本也用校准后的 FBA 费：1 ×（采购 5 + FBA 6）
    expect(r.vineCost).toBe(11)
  })

  it('computes ERP-style gross profit with vine, ignoring first leg', () => {
    const { rows } = estimateProfit({ days, from: '2026-12-01', to: '2026-12-01', costs })
    const r = rows.get('TZH::B1')
    // 200 − 30 佣金 − 50 FBA − 18 退款 − 30 广告 − 45 采购(9件×5) − 10 Vine(1×(5+5))；头程不扣
    expect(r.commission).toBe(30)
    expect(r.fba).toBe(50)
    expect(r.purchase).toBe(45)
    expect(r.firstLeg).toBe(0)
    expect(r.vineCost).toBe(10)
    expect(r.profit).toBe(17)
    expect(r.flags).toEqual([])
  })

  it('flags missing costs and missing days', () => {
    const { rows, missingDays } = estimateProfit({ days, from: '2026-12-01', to: '2026-12-02', costs: {} })
    expect(rows.get('TZH::B1').flags).toContain('缺成本')
    expect(missingDays).toEqual(['2026-12-02'])
  })

  it('builds an ERP-shaped week snapshot', () => {
    const est = estimateProfit({ days, from: '2026-12-01', to: '2026-12-01', costs })
    const week = buildWeekSnapshot({
      weekId: '49周',
      columns: WEEK_COLUMNS,
      estimate: est,
      shopNameOf: () => 'TZH-主店二号',
      countryOf: () => '美国',
      products: new Map(),
    })
    const col = Object.fromEntries(WEEK_COLUMNS.map((c, i) => [c, i]))
    const v = week.rows[0].values
    expect(week.source).toBe('mcp')
    expect(v[col['店铺']]).toBe('TZH-主店二号')
    expect(v[col['毛利润']]).toBe('17.00')
    expect(v[col['采购成本']]).toBe('-45.00')
    expect(v[col['头程成本']]).toBe('0.00')
    expect(v[col['广告费率']]).toBe('15.00%')
  })
})

describe('sumFacts', () => {
  it('adds days and lists missing ones', () => {
    const m = new Map([['2026-12-01', { date: '2026-12-01', sales: {}, items: { 'TZH::B1': { units: 2, amount: 10 } } }]])
    const { totals, missing } = sumFacts(m, '2026-12-01', '2026-12-02')
    expect(totals.get('TZH::B1').units).toBe(2)
    expect(missing).toEqual(['2026-12-02'])
  })
})
