/**
 * 2026-12-10 全项目排查修掉的 bug，每条一个回归用例：输入 → 修之前的错误输出 → 现在的正确输出。
 */
import { describe, expect, it } from 'vitest'
import { buildProductPatchTargets } from '../src/lib/productUpdates.js'
import { toNum } from '../src/lib/weekSnapshot.js'
import { normalizeNumber, normalizeInventoryProduct } from '../src/lib/dataPipeline.js'
import { buildTierTip, decideMarginTier } from '../src/lib/marginTier.js'
import {
  buildClipboardTableHtml,
  buildClipboardTableText,
  isRestockQty,
  groupByParent,
  restockTitle,
  sortGroupsBy,
} from '../src/lib/tableView.js'
import { chartOf, findWeekRow } from '../src/lib/trendMetrics.js'
import { buildWeekSnapshot, SETTLE_DAYS, isSettled } from '../src/lib/dailyFacts.js'
import { UNSETTLED_DAYS } from '../src/lib/dailySnapshot.js'
import { clampedMomentum, dynamicSuggestedTitle, simulateRestock } from '../src/lib/dynamicRestock.js'
import { parseReplenishmentPlan } from '../src/lib/replenishmentPlan.js'

describe('批量改「放弃」联动子体', () => {
  const products = [
    { asin: 'P', parentAsin: 'P', shopId: 'shop-1', category: '正常' },
    { asin: 'C1', parentAsin: 'P', shopId: 'shop-1', category: '正常' },
    { asin: 'c2', parentAsin: ' p ', shopId: 'shop-1', category: '观望' },
    { asin: 'X', parentAsin: 'P', shopId: 'shop-2', category: '正常' },
  ]

  it('不带 shopId（批量改分类）时按父体所在店铺联动，之前一个子体都不改', () => {
    expect(buildProductPatchTargets(products, 'P', { category: '放弃' })).toEqual([
      { asin: 'P', patch: { category: '放弃' }, shopId: '' },
      { asin: 'C1', patch: { category: '放弃' }, shopId: 'shop-1' },
      { asin: 'c2', patch: { category: '放弃' }, shopId: 'shop-1' },
    ])
  })

  it('父 ASIN 大小写 / 空格不一致也能认出子体；父体不在列表里时不乱联动', () => {
    expect(buildProductPatchTargets(products, 'p', { category: '放弃' }, 'shop-1').map((t) => t.asin)).toEqual(['p', 'C1', 'c2'])
    expect(buildProductPatchTargets(products, 'NOPE', { category: '放弃' })).toHaveLength(1)
    expect(buildProductPatchTargets(undefined, 'P', { category: '放弃' })).toHaveLength(1)
  })
})

describe('空白单元格不当 0', () => {
  it('toNum：只有空格 / $ / % 的格子是 NaN，之前是 0', () => {
    for (const v of ['  ', '$', '%', ' $ ']) expect(toNum(v)).toBeNaN()
    expect(toNum('$1,200.5')).toBe(1200.5)
    expect(toNum('12%')).toBe(12)
    expect(isRestockQty(' ')).toBe(false)
  })

  it('normalizeNumber：空白回 fallback，也认 $ 和 %', () => {
    expect(normalizeNumber(' ')).toBe('')
    expect(normalizeNumber(' ', 7)).toBe(7)
    expect(normalizeNumber('$1,200')).toBe(1200)
    expect(normalizeNumber('15%')).toBe(15)
    expect(normalizeInventoryProduct({ sellable: ' ' }).sellable).toBe('')
    expect(normalizeInventoryProduct({ monthSales: '$1,200' }).monthSales).toBe(1200)
  })
})

describe('补货档位和提示里的百分比一致', () => {
  const row = (profit, revenue) => ({ key: 'TZH::X', units: 1, profit, purchase: 0, revenue, flags: [] })
  const tierOf = (profit90, profit30 = profit90) => decideMarginTier({ members90: [row(profit90, 100)], members30: [row(profit30, 100)], category: '正常' })

  it('正好 10% 不补；10.04% 是 B，提示截断成 10.0%', () => {
    expect(tierOf(10).id).toBe('c')
    const d = tierOf(10.04)
    expect(d.id).toBe('b')
    expect(buildTierTip(d).join('\n')).toContain('90 天 10.0%')
  })

  it('负数朝 0 截断，-0 显示 0.0%', () => {
    expect(buildTierTip(tierOf(-12.77)).join('\n')).toContain('90 天 -12.7%')
    expect(buildTierTip(tierOf(-0.04)).join('\n')).toContain('90 天 0.0%')
  })
})

describe('剪贴板表格', () => {
  it('单元格里的换行 / 制表符换成空格，不会把一行拆成两行', () => {
    const text = buildClipboardTableText(['备注', '数'], [['a\nb\tc', '1']])
    expect(text.split('\n')).toHaveLength(3)
    expect(text).toContain('ａ　ｂ　ｃ')
    expect(buildClipboardTableHtml(['备注'], [['a\r\nb']])).toContain('<td style="border:1px solid #999;padding:4px 8px;">a b</td>')
  })

  it('null / undefined 为空，行比表头短不报错', () => {
    const text = buildClipboardTableText(['a', 'b'], [['1'], [null, undefined]])
    expect(text).not.toMatch(/ｎｕｌｌ|ｕｎｄｅｆｉｎｅｄ/)
    expect(text.split('\n')).toHaveLength(4)
    const html = buildClipboardTableHtml(['a', 'b'], [['1']])
    expect(html).not.toContain('null')
    expect(html.match(/<td/g)).toHaveLength(2)
  })
})

describe('分组排序', () => {
  it('sortGroupsBy 按数字比大小，之前 [10, 9] 的最小值算成 10', () => {
    const g = (name, keys) => ({ name, header: { k: keys[0] }, children: keys.slice(1).map((k) => ({ k })) })
    const out = sortGroupsBy([g('B', [9.5]), g('A', [10, 9])], (r) => r.k)
    expect(out.map((x) => x.name)).toEqual(['A', 'B'])
  })

  it('groupByParent：parentKey 是小写也能找到父体当组头', () => {
    const rows = [
      { asin: 'C1', s: 10 },
      { asin: 'P1', s: 1 },
    ]
    const [group] = groupByParent(rows, { parentKey: () => 'p1', sortValue: (r) => r.s, packingMode: () => 'mixed' })
    expect(group.header.asin).toBe('P1')
  })
})

describe('静态补货提示没有数据时不出 NaN', () => {
  it('缺 basis / parts 的字段显示 —', () => {
    const title = restockTitle({ text: '补货', monthly: 1 })
    expect(title).not.toContain('NaN')
    expect(title).toContain('FBA —')
  })
})

describe('趋势', () => {
  it('销量为负时柱高为 0，不画负高度的 rect', () => {
    const series = [
      { weekId: '1周', metrics: { sales: -3, profit: 1 } },
      { weekId: '2周', metrics: { sales: 5, profit: 2 } },
    ]
    const { bars } = chartOf(series)
    expect(bars[0].h).toBe(0)
    expect(bars.every((b) => b.h >= 0)).toBe(true)
  })

  it('findWeekRow 不区分 ASIN 大小写和空格', () => {
    const week = { columns: ['店铺'], rows: [{ asin: ' b0abc ', values: ['TZH'] }] }
    expect(findWeekRow(week, 'TZH', 'B0ABC')).toBe(week.rows[0])
    expect(findWeekRow(week, 'LPH', 'B0ABC')).toBeNull()
  })
})

describe('周快照（估算利润）', () => {
  const COLUMNS = ['ASIN', '毛利润', '采购成本', '合计成本', '销量']
  const row = (over) => ({
    key: 'TZH::B1',
    name: '',
    units: 0,
    vine: 0,
    revenue: 0,
    commission: 0,
    fba: 0,
    refundNet: 0,
    refundUnits: 0,
    returnUnits: 0,
    sellableReturns: 0,
    adCost: 0,
    adSales: 0,
    adUnits: 0,
    purchase: 0,
    firstLeg: 0,
    vineCost: 0,
    profit: 0,
    margin: null,
    adRate: null,
    returnRate: null,
    refundRate: null,
    ...over,
  })
  const build = (r) =>
    buildWeekSnapshot({
      weekId: '49周',
      columns: COLUMNS,
      estimate: { rows: new Map([[r.key, r]]) },
      shopNameOf: () => 'TZH-主店二号',
      countryOf: () => '美国',
      products: new Map(),
    })

  it('可售退货多于销量：采购成本是冲回（正数），合计成本跟着正，之前记成负', () => {
    const week = build(row({ units: 1, sellableReturns: 3, purchase: -20, profit: 37 }))
    const [asin, profit, purchase, total] = week.rows[0].values
    expect([asin, profit, purchase, total]).toEqual(['B1', '37.00', '20.00', '20.00'])
  })

  it('只有可售退货（没销量没广告）的行也留着，之前被丢掉', () => {
    const week = build(row({ sellableReturns: 2, purchase: -20, profit: 20 }))
    expect(week.rows).toHaveLength(1)
    expect(week.rows[0].values[1]).toBe('20.00')
  })

  it('全是 0 的行仍然不写', () => {
    expect(build(row({})).rows).toHaveLength(0)
  })
})

describe('未收敛天数', () => {
  it('利润和快照提示用同一个天数：截止日往前 4 天（含）都未收敛', () => {
    expect(UNSETTLED_DAYS).toBe(SETTLE_DAYS)
    const through = '2026-12-09'
    expect(isSettled('2026-12-06', through)).toBe(false)
    expect(isSettled('2026-12-05', through)).toBe(true)
  })
})

describe('建议补货', () => {
  const base = { daily: 2, from: '2026-11-18', to: '2026-12-08', days: 21, units: 42, excluded: [], missing: [] }
  const product = { category: '正常', sellable: 50, reserved: 0, inbound: 0, maxCartonQty1: 10 }
  const season = (hostMomentum) => ({ monthIndex: { 12: 1, 1: 1, 2: 1 }, hostMomentum })

  it('提示里显示实际乘进去的主体热度（夹在 0.7~1.3）', () => {
    expect(clampedMomentum(season(2))).toBe(1.3)
    expect(clampedMomentum(season(0.5))).toBe(0.7)
    expect(clampedMomentum(season(0))).toBe(0.7)
    expect(clampedMomentum(season(undefined))).toBe(1)
    expect(clampedMomentum(null)).toBe(1)
    const s = simulateRestock({ today: '2026-12-09', product, base, season: season(2) })
    const title = dynamicSuggestedTitle(s, { season: season(2) })
    expect(title).toContain('含主体热度 ×1.30')
    expect(title).not.toContain('×2.00')
    // 填 0：实际乘 0.7，之前提示里不提
    expect(dynamicSuggestedTitle(s, { season: season(0) })).toContain('含主体热度 ×0.70')
    expect(dynamicSuggestedTitle(s, { season: season(1) })).not.toContain('主体热度')
  })

  it('horizonBatches 为 0 不报错，至少模拟一班', () => {
    const s = simulateRestock({ today: '2026-12-09', product, base, config: { horizonBatches: 0 } })
    expect(s.batches).toHaveLength(1)
    expect(['ship', 'hold']).toContain(s.state)
  })
})

describe('补货清单 CSV', () => {
  it('两列同一天（10/10 和 10/10(仅现货)）直接报错，之前一列被覆盖、另一列重复计数', () => {
    const rows = [
      ['店铺', 'SKU', 'ASIN', '10/10', '10/10(仅现货)'],
      ['TZH', 'S1', 'B1', '20', '30'],
    ]
    expect(() => parseReplenishmentPlan(rows, { refDate: new Date('2026-10-01') })).toThrow('两列都是 10/10')
  })
})
