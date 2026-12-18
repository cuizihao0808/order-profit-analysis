import { describe, expect, it } from 'vitest'
import { adjustedProfit, buildTierTip, countTiers, decideMarginTier, restockConflictTone, restockMargin, tierOfMargin, tierSummary } from '../src/lib/marginTier.js'

const costs = { 'S::A': { forwarderUnitCny: 6.6 }, 'S::B': {} }
const row = (key, profit, revenue, extra = {}) => ({ key, units: 10, vine: 0, profit, purchase: 0, revenue, flags: [], ...extra })

describe('adjustedProfit / restockMargin', () => {
  it('deducts 5% of purchase and the forwarder fee per unit', () => {
    // 100 − 200 × 5% − 10 件 × 6.6 ÷ 6.6 = 80
    const a = adjustedProfit(row('S::A', 100, 500, { purchase: 200 }), costs, 6.6)
    expect(a.hasFw).toBe(true)
    expect(a.profit).toBeCloseTo(80)
    expect(adjustedProfit(row('S::B', 100, 500), costs, 6.6)).toEqual({ profit: 100, hasFw: false })
  })

  it('sums variants before dividing and counts missing cost / forwarder', () => {
    const m = restockMargin([row('S::A', 30, 100), row('S::B', -10, 100, { flags: ['缺采购成本'] }), undefined, row('S::A', 5, 0, { units: 0 })], costs, { rate: 6.6 })
    expect(m).toMatchObject({ sold: 2, missing: 1, missingFw: 1 })
    expect(m.rate).toBeCloseTo((30 - 10 - 10) / 200)
  })

  it('returns null when nothing sold', () => {
    expect(restockMargin([row('S::A', 0, 0, { units: 0 })])).toBeNull()
  })
})

describe('tierOfMargin', () => {
  it('uses strict thresholds', () => {
    expect(tierOfMargin(0.1, 0.5).id).toBe('c')
    expect(tierOfMargin(0.1001, 0.5).id).toBe('b')
    expect(tierOfMargin(0.18, 0.5).id).toBe('b')
    expect(tierOfMargin(0.1801, 0.1001).id).toBe('a')
    expect(tierOfMargin(0.25, 0.1).id).toBe('b')
    expect(tierOfMargin(0.25, null).id).toBe('b')
  })
})

describe('decideMarginTier', () => {
  const m = (p90, p30 = p90) => ({ members90: [row('S::B', p90, 100)], members30: [row('S::B', p30, 100)], costs })

  it('rates A / B / C from 90 and 30 day margins', () => {
    expect(decideMarginTier(m(20, 12))).toMatchObject({ id: 'a', label: '正常补' })
    expect(decideMarginTier(m(20, 8))).toMatchObject({ id: 'b' })
    expect(decideMarginTier(m(8.7, 9.7))).toMatchObject({ id: 'c', label: '不补' })
  })

  it('returns no tier for an incomplete window or no sales', () => {
    expect(decideMarginTier({ members90: [] })).toMatchObject({ id: '', reason: '前 90 天没有销量' })
    expect(decideMarginTier({ ...m(20), windowReady: false })).toMatchObject({ id: '', reason: '逐日数据不满 90 天' })
  })

  it('marks missing cost and new products', () => {
    expect(decideMarginTier({ members90: [row('S::B', 50, 100, { flags: ['缺成本'] })] })).toMatchObject({ id: 'nocost', rate90: null })
    expect(decideMarginTier({ ...m(-5), category: '新品' }).id).toBe('new')
  })

  it('flags partial when a variant lacks the forwarder fee', () => {
    const d = decideMarginTier(m(30, 30))
    expect(d).toMatchObject({ id: 'a', partial: true, missingFw: 1 })
    expect(buildTierTip(d, { isParent: true })).toEqual([
      '90 天 >18% 且 30 天 >10%：正常补',
      '父体合计 补货利润率：90 天 30.0% · 30 天 30.0%',
      '口径：采购价 ×1.05 含票、扣货代费',
      '1 个变体缺货代费，没扣',
    ])
  })
})

describe('helpers', () => {
  it('conflicts only when C still needs new stock', () => {
    expect(restockConflictTone('c', 10)).toBe('red')
    expect(restockConflictTone('c', 0)).toBe('')
    expect(restockConflictTone('b', 10)).toBe('')
  })

  it('counts tiers in display order and summarises them', () => {
    expect(countTiers(['c', 'a', '', 'c', 'new'])).toEqual([
      { id: 'a', label: '正常补', count: 1 },
      { id: 'c', label: '不补', count: 2 },
      { id: 'new', label: '新品期', count: 1 },
    ])
    expect(tierSummary('c')).toBe('90 天 ≤10%：不新采购，本地仓 / 已下单照发')
    expect(tierSummary('x')).toBe('')
  })
})
