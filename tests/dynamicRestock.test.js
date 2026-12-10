import { describe, expect, it } from 'vitest'
import {
  baselineDaily,
  daysBetween,
  deliveryDates,
  dynamicSuggestedTitle,
  dynamicSuggestedView,
  nextSaturday,
  resolveDynamicConfig,
  roundBatchQty,
  seasonAge,
  seasonFactor,
  simulateRestock,
} from '../src/lib/dynamicRestock.js'

/** 连续 n 天的逐日数据，units(i) 给第 i 天的销量 */
function facts(from, n, key, units) {
  const map = new Map()
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10)
    map.set(d, { date: d, items: units(i) == null ? {} : { [key]: { units: units(i) } } })
  }
  return map
}

const FLAT = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, 1]))

describe('dates', () => {
  it('finds the coming Saturday and counts days', () => {
    expect(nextSaturday('2026-12-09')).toBe('2026-12-12')
    expect(nextSaturday('2026-12-12')).toBe('2026-12-12')
    expect(daysBetween('2026-12-12', '2027-01-28')).toBe(47)
  })

  it('skips the Spring Festival blackout', () => {
    const dates = deliveryDates('2027-01-05', 3)
    expect(dates).toEqual(['2027-01-09', '2027-01-16', '2027-02-27'])
  })
})

describe('baselineDaily', () => {
  it('averages the last 21 days, drops promo days, counts days without the ASIN as 0 and flags missing days', () => {
    const days = facts('2026-11-18', 21, 'X', (i) => (i === 20 ? null : 3))
    days.delete('2026-11-20')
    const b = baselineDaily({ daysByDate: days, key: 'X', salesThrough: '2026-12-08' })
    expect(b.from).toBe('2026-11-18')
    expect(b.excluded).toEqual(['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'])
    expect(b.missing).toEqual(['2026-11-20'])
    expect(b.days).toBe(14) // 21 − 6 大促 − 1 缺天
    expect(b.units).toBe(13 * 3) // 最后一天没有这个 ASIN 算 0
    expect(b.daily).toBeCloseTo(39 / 14)
  })

  it('returns null without a date and 0 when every day is excluded', () => {
    expect(baselineDaily({ daysByDate: new Map(), key: 'X', salesThrough: '' })).toBeNull()
    const b = baselineDaily({ daysByDate: new Map(), key: 'X', salesThrough: '2026-12-08', config: { baselineDays: 3 } })
    expect(b.daily).toBe(0)
    expect(b.missing).toHaveLength(3)
  })
})

describe('seasonFactor', () => {
  const base = { from: '2026-11-18', to: '2026-12-08' }

  it('divides by the baseline window index and applies the clamped momentum', () => {
    const season = { monthIndex: { ...FLAT, 11: 1.5, 12: 2, 1: 0.8 }, hostMomentum: 2 }
    const f = seasonFactor(season, base)
    // 基线窗口 13 天在 11 月、8 天在 12 月：(13×1.5 + 8×2) / 21
    const baseIdx = (13 * 1.5 + 8 * 2) / 21
    expect(f('2027-01-10')).toBeCloseTo((0.8 / baseIdx) * 1.3)
    expect(f('2026-12-20')).toBeCloseTo((2 / baseIdx) * 1.3)
  })

  it('falls back to ×1 without a month index and treats bad values as 1', () => {
    expect(seasonFactor(null, base)('2027-01-01')).toBe(1)
    const f = seasonFactor({ monthIndex: { ...FLAT, 1: 'x', 2: 0 }, hostMomentum: 'n/a' }, base)
    expect(f('2027-01-05')).toBe(1)
    expect(f('2027-02-05')).toBe(1)
    expect(seasonFactor({ monthIndex: FLAT, hostMomentum: 0.1 }, base)('2027-03-01')).toBe(0.7)
  })
})

describe('roundBatchQty', () => {
  it('rounds to cartons (≥ 0.3 rounds up) or multiples of 5, merging mixed batches under 15', () => {
    expect(roundBatchQty(0, 40)).toBe(0)
    expect(roundBatchQty(52, 40)).toBe(80) // 1.3 箱，小数正好 0.3 → 进一箱
    expect(roundBatchQty(51, 40)).toBe(40) // 1.275 箱
    expect(roundBatchQty(53, 40)).toBe(80)
    expect(roundBatchQty(11, 40)).toBe(0)
    expect(roundBatchQty(12, 40)).toBe(40)
    expect(roundBatchQty(12, '')).toBe(0)
    expect(roundBatchQty(16, '')).toBe(20)
    expect(roundBatchQty(16, '', { mixedMultiple: 0, mixedMinQty: 0 })).toBe(16)
  })
})

describe('simulateRestock', () => {
  const key = 'TZH::A'
  const days = facts('2026-11-18', 21, key, () => 4)
  const base = baselineDaily({ daysByDate: days, key, salesThrough: '2026-12-08' })
  const product = { sellable: 200, reserved: 20, inbound: 100, localWarehouse: 50, orderedQty: 30, category: '正常' }

  it('returns none for abandoned / missing data and no-sales when the baseline is 0', () => {
    expect(simulateRestock({ today: '2026-12-09', product: null, base })).toEqual({ state: 'none' })
    expect(simulateRestock({ today: '2026-12-09', product: { category: '放弃' }, base }).state).toBe('none')
    expect(simulateRestock({ today: '2026-12-09', product, base: null }).state).toBe('none')
    const zero = baselineDaily({ daysByDate: new Map(), key, salesThrough: '2026-12-08' })
    const s = simulateRestock({ today: '2026-12-09', product, base: zero })
    expect(s.state).toBe('no-sales')
    // 21 天一天逐日数据都没有：是缺数据，不是没卖
    expect(dynamicSuggestedView(s)).toEqual({ head: '缺数据', qty: '', lines: ['前 21 天缺逐日数据'], sub: '前 21 天缺逐日数据', tone: 'dim' })
    expect(dynamicSuggestedTitle(s)).toContain('日均基线 0.0')
    // 有数据但 0 销量：没销量
    const sold0 = simulateRestock({ today: '2026-12-09', product, base: { ...zero, days: 21, missing: [] } })
    expect(dynamicSuggestedView(sold0)).toEqual({ head: '没销量', qty: '', lines: ['前 21 天没卖'], sub: '前 21 天没卖', tone: 'dim' })
  })

  it('orders up to the next landing + 15 days and reports supply', () => {
    const s = simulateRestock({ today: '2026-12-09', product, base })
    // 起算库存 = 200 + (20 − 2×4) + 100 = 312；12/12 交货 → 01/28 落地，补到 12/19 那班落地 02/04 + 15 = 02/19
    expect(s.stock).toEqual({ sellable: 200, reservedBack: 12, inbound: 100, total: 312 })
    expect(s.date).toBe('2026-12-12')
    expect(s.landing).toBe('2027-01-28')
    expect(s.batches[0].coverTo).toBe('2027-02-19')
    // 12/09 ~ 02/18 共 72 天 × 4 = 288 < 312 → 本周不用发
    expect(s.state).toBe('hold')
    expect(s.runOut).toBe('2027-02-25') // 312 ÷ 4 = 78 天，第 79 天断
    expect(dynamicSuggestedView(s)).toMatchObject({ head: '本周不用发', qty: '', sub: '现货够到 02/24', tone: 'dim' })
    // 春节前末班 01/16：要撑到 02/27 那班落地 04/15 + 15
    const last = s.batches.find((b) => b.date === '2027-01-16')
    expect(last.lastBeforeBlackout).toBe(true)
    expect(last.coverTo).toBe('2027-04-30')
    expect(s.batches.reduce((n, b) => n + b.qty, 0)).toBeGreaterThan(0)
  })

  it('ships this week with seasonality, a shortage and a stockout gap', () => {
    const season = { monthIndex: { ...FLAT, 1: 2, 2: 2 }, hostMomentum: 1, note: '测试' }
    const thin = { ...product, sellable: 20, reserved: 0, inbound: 0, maxCartonQty1: 40 }
    const s = simulateRestock({ today: '2026-12-09', product: thin, base, season })
    expect(s.state).toBe('ship')
    expect(s.qty % 40).toBe(0)
    expect(s.shortage).toBe(s.qty - 80)
    expect(s.gapFrom).toBe('2026-12-14') // 20 件够 12/09~12/13 五天，12/14 断
    const view = dynamicSuggestedView(s)
    expect(view).toMatchObject({ head: '本周发', qty: `${s.qty} 件`, lines: ['12/14 断货', '海运来不及'], tone: 'bad' })
    const title = dynamicSuggestedTitle(s, { season, seasonUpdatedAt: '2026-11-20', today: '2026-12-09' })
    expect(title).toContain('季节系数：现在 ×1.00，落地时 ×2.00')
    expect(title).toContain('依据：测试')
    expect(title).toContain('⚠ 季节系数 19 天没更新（2026-11-20）')
    expect(title).toContain(`还差 ${s.shortage} 件未下单`)
    expect(title).toContain('不补的话 12/14 断货')
    expect(title).toContain('之后几班：')
  })

  it('shows landing and supply when shipping without a gap', () => {
    const ok = { ...product, sellable: 250, reserved: 0, inbound: 0, localWarehouse: 0, orderedQty: 0 }
    const s = simulateRestock({ today: '2026-12-09', product: ok, base })
    expect(s.state).toBe('ship')
    expect(s.gapFrom).toBeNull()
    expect(dynamicSuggestedView(s).sub).toBe('落地 01/28 · 未下单')
    const covered = simulateRestock({ today: '2026-12-09', product: { ...ok, localWarehouse: 500 }, base })
    expect(dynamicSuggestedView(covered).sub).toBe('落地 01/28 · 货源够')
    const partial = simulateRestock({ today: '2026-12-09', product: { ...ok, localWarehouse: 10 }, base })
    expect(dynamicSuggestedView(partial).sub).toBe(`落地 01/28 · 还差 ${partial.qty - 10} 未下单`)
  })

  it('uses a manual baseline and flags the Spring Festival last batch', () => {
    const season = { monthIndex: null, baseline: { daily: 10, note: '人工' } }
    const s = simulateRestock({ today: '2027-01-12', product: { sellable: 0, category: '正常' }, base, season })
    expect(s.base.daily).toBe(10)
    expect(s.lastBeforeBlackout).toBe(true)
    expect(dynamicSuggestedView(s).blackout).toBe(true)
    const title = dynamicSuggestedTitle(s, { season })
    expect(title).toContain('日均基线 10.0（人工：人工；自动算是 4.0）')
    expect(title).toContain('没有季节系数，按 ×1')
    expect(title).toContain('这是春节前末班')
    expect(dynamicSuggestedTitle(simulateRestock({ today: '2027-01-12', product: { sellable: 0 }, base, season: { baseline: { daily: 1 } } }))).toContain('手填')
  })

  it('says stock lasts over a year when it never runs out within the horizon', () => {
    const s = simulateRestock({ today: '2026-12-09', product: { sellable: 100000 }, base })
    expect(s.runOut).toBeNull()
    expect(dynamicSuggestedView(s).sub).toBe('现货够一年以上')
  })

  it('handles empty input and missing-day notes in the tooltip', () => {
    expect(dynamicSuggestedView(null)).toBeNull()
    expect(dynamicSuggestedTitle(null)).toBe('没有逐日销量或库存数据，算不出建议补货')
    const gappy = new Map(days)
    gappy.delete('2026-11-19')
    const b = baselineDaily({ daysByDate: gappy, key, salesThrough: '2026-12-08' })
    const s = simulateRestock({ today: '2026-12-09', product, base: b })
    expect(dynamicSuggestedTitle(s)).toContain('缺 1 天逐日数据')
  })
})

describe('helpers', () => {
  it('computes the age of the seasonality table and merges config', () => {
    expect(seasonAge('2026-12-01', '2026-12-09')).toBe(8)
    expect(seasonAge('', '2026-12-09')).toBeNull()
    expect(resolveDynamicConfig({ safetyDays: 7 }).safetyDays).toBe(7)
    expect(resolveDynamicConfig().landingDays).toBe(47)
  })
})
