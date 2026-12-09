import { describe, expect, it } from 'vitest'
import {
  buildWeekSnapshot,
  crossCheckDay,
  estimateProfit,
  factKey,
  isSettled,
  mergeDayFacts,
  parseAdsDay,
  parseReturnsDay,
  parseSalesDay,
  referencePrices,
  sumFacts,
  sumProfitRows,
} from '../src/lib/dailyFacts.js'

// 边界情况：空字段、非数字、缺省参数，补齐分支覆盖

describe('parsers with sparse / malformed input', () => {
  it('parseSalesDay tolerates missing stores, items and fields', () => {
    const s = parseSalesDay({ data: { startDate: '2026-12-01', endDate: '2026-12-01' } }, '2026-12-01')
    expect(s.errors).toEqual([])
    expect(s.salesDataThrough).toBe('')
    expect(s.items.size).toBe(0)

    const s2 = parseSalesDay(
      {
        data: {
          startDate: '2026-12-01',
          endDate: '2026-12-01',
          provisional: true,
          stores: [
            { storeCode: 'TZH', units: 'x', amount: 5 },
            { storeCode: 'CZH', units: 1, amount: 1, items: [{ asin: 'B9', units: 1, amount: 'abc' }] },
          ],
        },
      },
      '2026-12-01',
    )
    const errs = s2.errors.join('\n')
    expect(errs).toMatch(/provisional/)
    expect(errs).toMatch(/明细金额 0.00 ≠ 店铺合计 5/)
    expect(s2.stores.TZH).toEqual({ units: 0, amount: 5 })
    expect(s2.items.get('CZH::B9')).toEqual({ name: '', sku: '', units: 1, amount: 0, orders: 0, vine: 0 })
  })

  it('parseAdsDay checks store / range metadata and accumulates rows of one ASIN', () => {
    const a = parseAdsDay(
      [
        { _meta: { storeCode: 'CZH', startDate: '2026-11-30', endDate: '2026-12-01' }, data: { total: 3, rows: [{ asin: 'B1', storeCode: 'CZH', cost: 1 }] } },
        { data: { rows: [{ advertisedAsin: 'B1', cost: 2, impressions: 'n/a' }] } },
        null,
      ],
      'TZH',
      '2026-12-01',
    )
    const errs = a.errors.join('\n')
    expect(errs).toMatch(/区间 2026-11-30~2026-12-01/)
    expect(errs).toMatch(/文件里是店铺 CZH/)
    expect(errs).toMatch(/行里出现店铺 CZH/)
    expect(errs).toMatch(/行数 2 ≠ 接口 total 3/)
    expect(a.items.get('TZH::B1')).toMatchObject({ adCost: 3, adImpressions: 0 })

    const ok = parseAdsDay([{ _meta: { endDate: '2026-12-02' }, data: {} }], 'TZH', '2026-12-01')
    expect(ok.errors[0]).toMatch(/应为单日/)
    expect(parseAdsDay([], 'TZH', '2026-12-01')).toEqual({ items: new Map(), errors: [] })
  })

  it('parseReturnsDay flags wrong range and truncation and tolerates empty stores', () => {
    const r = parseReturnsDay({ data: { startDate: '2026-12-01', endDate: '2026-12-02', truncated: true, stores: [{ storeCode: 'TZH' }] } }, '2026-12-01')
    expect(r.errors).toHaveLength(2)
    expect(r.items.size).toBe(0)
    expect(parseReturnsDay({ data: { startDate: '2026-12-01', endDate: '2026-12-01' } }, '2026-12-01').errors).toEqual([])
  })

  it('crossCheckDay skips without sales and treats unknown keys as 0 units', () => {
    expect(crossCheckDay('2026-12-01', null, { items: new Map([['TZH::B1', { totalUnits: 9 }]]) }, null)).toEqual([])
    const sales = { items: new Map() }
    const errs = crossCheckDay('2026-12-01', sales, null, { items: new Map([['TZH::B2', { salesUnits: 2 }]]) })
    expect(errs[0]).toMatch(/salesUnits 2 ≠ 当天销量 0/)
    expect(crossCheckDay('2026-12-01', sales, undefined, undefined)).toEqual([])
  })

  it('factKey trims and handles empty parts; isSettled needs both dates', () => {
    expect(factKey(' TZH ', null)).toBe('TZH::')
    expect(factKey(undefined, 'B1')).toBe('::B1')
    expect(isSettled('', '2026-12-07')).toBe(false)
    expect(isSettled('2026-12-01', '')).toBe(false)
  })
})

describe('mergeDayFacts per category', () => {
  const adsOf = (entries) => ({ items: new Map(entries) })
  it('replaces ads per store and returns as a whole, keeping other data', () => {
    let day = mergeDayFacts(
      { date: '2026-12-01', sales: null, items: { 'TZH::B1': { units: 1, adCost: 5 }, 'CZH::B2': { adCost: 2 } } },
      {
        date: '2026-12-01',
        pulledOn: '2026-12-02',
        adsByStore: { TZH: adsOf([['TZH::B3', { adCost: 4, adClicks: 1 }]]) },
        returns: { items: new Map([['TZH::B1', { refundNet: -3, returnUnits: 1 }]]) },
      },
    )
    expect(day.items['TZH::B1']).toMatchObject({ units: 1, adCost: 0, refundNet: -3 })
    expect(day.items['CZH::B2'].adCost).toBe(2)
    expect(day.items['TZH::B3'].adCost).toBe(4)
    expect(day.ads.TZH).toEqual({ pulledOn: '2026-12-02' })
    expect(day.returns).toEqual({ pulledOn: '2026-12-02' })

    // 没有 items / ads 字段的旧文件也能合并；销量行不带品名 / SKU 时不覆盖
    day = mergeDayFacts({ date: '2026-12-01' }, {
      date: '2026-12-01',
      pulledOn: '2026-12-03',
      salesThrough: '2026-12-02',
      sales: { stores: {}, items: new Map([['TZH::B1', { units: 2, amount: 4, orders: 2, vine: 0, name: '', sku: '' }]]) },
    })
    expect(day.items['TZH::B1']).not.toHaveProperty('name')
    expect(day.ads).toEqual({})
  })
})

describe('sumFacts / referencePrices edge cases', () => {
  it('sums days that have items but no sales block, and keeps the latest name', () => {
    const m = new Map([
      ['2026-12-01', { date: '2026-12-01', items: { 'TZH::B1': { adCost: 3, name: '旧名' } } }],
      ['2026-12-02', { date: '2026-12-02', sales: {}, items: { 'TZH::B1': { units: 1, name: '新名' } } }],
      ['2026-12-03', { date: '2026-12-03', sales: {} }],
    ])
    const { totals, missing } = sumFacts(m, '2026-12-01', '2026-12-03')
    expect(missing).toEqual(['2026-12-01'])
    expect(totals.get('TZH::B1')).toMatchObject({ adCost: 3, units: 1, name: '新名' })
  })

  it('referencePrices: empty input, falls back to date, skips old / unsettled / zero rows', () => {
    expect(referencePrices([]).size).toBe(0)
    expect(referencePrices([null, { date: '2026-12-01' }]).size).toBe(0)
    const days = [
      { date: '2026-12-09', sales: { settled: false }, items: { 'TZH::B1': { units: 1, amount: 99 } } },
      { date: '2026-10-01', sales: { settled: true }, items: { 'TZH::B1': { units: 1, amount: 1 } } },
      { date: '2026-12-05', sales: { settled: true }, items: { 'TZH::B1': { units: 2, amount: 30 }, 'TZH::B2': { units: 1, amount: 0 } } },
      { date: '2026-12-04', sales: { settled: true } },
    ]
    const refs = referencePrices(days)
    expect(refs.get('TZH::B1')).toBe(15)
    expect(refs.has('TZH::B2')).toBe(false)
  })
})

describe('estimateProfit edge cases', () => {
  const pend = (items) => ({ date: '2026-08-01', sales: { settled: false }, items })

  it('off-peak FBA fee, listing-price fallback, no-reference flag and missing cost parts', () => {
    const days = [
      pend({
        'TZH::P': { units: 2, amount: 0 },
        'TZH::N': { units: 1, amount: 0 },
        'TZH::C': { units: 1, amount: 10 },
        'TZH::F': { vine: 1 },
        'TZH::Z': { adCost: 2 },
      }),
      { date: '2026-08-02' },
    ]
    const costs = {
      'TZH::P': { unitCostCny: 6.6, fbaOffPeak: 3, fbaOffPeakActual: 2.5, price: 12 },
      'TZH::N': { unitCostCny: 6.6, fbaOffPeak: 3 },
      'TZH::C': { fbaOffPeak: 3, commissionRate: 'x' },
      'TZH::F': { unitCostCny: 6.6 },
    }
    const { rows, missingDays } = estimateProfit({ days, from: '2026-08-01', to: '2026-08-02', costs })
    expect(missingDays).toEqual(['2026-08-02'])

    const p = rows.get('TZH::P')
    expect(p.revenue).toBe(24)
    expect(p.fba).toBe(5)
    expect(p.flags).toEqual([])

    expect(rows.get('TZH::N').flags).toEqual(['Pending 无参考价'])
    expect(rows.get('TZH::N').margin).toBeNull()

    const c = rows.get('TZH::C')
    expect(c.flags).toEqual(['缺采购成本'])
    expect(c.commission).toBe(0)
    expect(c.roi).toBeNull()

    expect(rows.get('TZH::F').flags).toEqual(['缺FBA费'])

    const z = rows.get('TZH::Z')
    expect(z.flags).toEqual([])
    expect(z.refundRate).toBeNull()
    expect(z.returnRate).toBeNull()
    expect(z.adRate).toBeNull()
  })

  it('uses given refPrices and keeps a backfilled amount larger than the estimate', () => {
    const days = [pend({ 'TZH::P': { units: 1, amount: 50, name: '锅' } })]
    const r = estimateProfit({ days, from: '2026-08-01', to: '2026-08-01', refPrices: new Map([['TZH::P', 20]]) }).rows.get('TZH::P')
    expect(r.revenue).toBe(50)
    expect(r.filled).toBe(0)
    expect(r.name).toBe('锅')
    expect(r.flags).toEqual(['缺成本'])
  })
})

describe('sumProfitRows / buildWeekSnapshot edge cases', () => {
  it('sumProfitRows on empty input gives null ratios', () => {
    const t = sumProfitRows([])
    expect(t.margin).toBeNull()
    expect(t.roi).toBeNull()
    expect(t.adRate).toBeNull()
    expect(t.refundRate).toBeNull()
  })

  it('skips empty rows, uses product master data, and handles zero-unit rows', () => {
    const days = [
      {
        date: '2026-12-01',
        sales: { settled: true },
        items: {
          'TZH::B1': { units: 2, amount: 40, refundNet: -5 },
          'TZH::B2': { adCost: 3 },
          'TZH::B3': { units: 1, sellableReturns: 1, amount: 10 },
        },
      },
    ]
    const est = estimateProfit({ days, from: '2026-12-01', to: '2026-12-01', costs: { 'TZH::B3': { unitCostCny: 6.6, fbaPeak: 1 } } })
    est.rows.set('TZH::B0', { key: 'TZH::B0', units: 0, vine: 0, adCost: 0, refundNet: 0 })
    const columns = ['ASIN', '父ASIN', '品名', 'SKU', '销量', '平均毛利润', '平均售价', '退款金额', '平台费占比', 'FBA发货费占比', '采购均价', '头程均价', '毛利率']
    const week = buildWeekSnapshot({
      weekId: '49周',
      columns,
      estimate: est,
      shopNameOf: (c) => c,
      countryOf: () => '美国',
      products: new Map([['TZH::B1', { parentAsin: 'P1', name: '主数据名', sku: 'SKU1' }]]),
    })
    const col = Object.fromEntries(columns.map((c, i) => [c, i]))
    expect(week.notes).toEqual({})
    expect(week.rows.map((r) => r.asin)).toEqual(['B1', 'B3', 'B2'])
    const [b1, b3, b2] = week.rows.map((r) => r.values)
    expect(b1[col['父ASIN']]).toBe('P1')
    expect(b1[col['品名']]).toBe('主数据名')
    expect(b1[col['SKU']]).toBe('SKU1')
    expect(b1[col['退款金额']]).toBe('-5.00')
    expect(b3[col['采购均价']]).toBe('0.00')
    expect(b2[col['父ASIN']]).toBe('B2')
    expect(b2[col['平均毛利润']]).toBe('0.00')
    expect(b2[col['平均售价']]).toBe('0.00')
    expect(b2[col['头程均价']]).toBe('0.00')
    expect(b2[col['平台费占比']]).toBe('')
    expect(b2[col['FBA发货费占比']]).toBe('')
    expect(b2[col['毛利率']]).toBe('')
  })
})
