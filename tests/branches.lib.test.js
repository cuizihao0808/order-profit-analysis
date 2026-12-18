/**
 * 补分支覆盖：各 lib 里此前没测到的边界分支（空输入、缺字段、兜底值）。
 * 只断言实际返回值，不改源码。
 */
import { describe, expect, it } from 'vitest'
import { sumProfitRows } from '../src/lib/dailyFacts.js'
import { buildDailySnapshot, listingParentFix, pickDailyScope } from '../src/lib/dailySnapshot.js'
import { normalizeInventoryProduct, normalizeNumber } from '../src/lib/dataPipeline.js'
import {
  baselineDaily,
  clampedMomentum,
  dynamicSuggestedTitle,
  seasonFactor,
  simulateRestock,
} from '../src/lib/dynamicRestock.js'
import { buildProductPatchTargets } from '../src/lib/productUpdates.js'
import { parseReplenishmentPlan, sortByUrgency } from '../src/lib/replenishmentPlan.js'
import {
  buildRestockBasis,
  collectRestockHistories,
  decideRestock,
  roundShipQty,
} from '../src/lib/restockRules.js'
import { buildTierTip } from '../src/lib/marginTier.js'
import { restockTitle, restockView, suggestedView } from '../src/lib/tableView.js'
import { buildSeries, findWeekRow, latestKpis } from '../src/lib/trendMetrics.js'
import { parsePackageDimsCm, toNum, weekCell, weightTypeText } from '../src/lib/weekSnapshot.js'

describe('dailyFacts: sumProfitRows 边界', () => {
  it('空数组：各项 0，四个率为 null', () => {
    const t = sumProfitRows([])
    expect(t).toMatchObject({ units: 0, revenue: 0, profit: 0, purchase: 0, adCost: 0 })
    expect(t.margin).toBeNull()
    expect(t.roi).toBeNull()
    expect(t.adRate).toBeNull()
    expect(t.refundRate).toBeNull()
  })

  it('缺字段的行按 0 加，只有字段齐全时才算出率', () => {
    expect(sumProfitRows([{}, { units: '', revenue: undefined, profit: 'x' }])).toMatchObject({
      units: 0,
      revenue: 0,
      profit: 0,
      margin: null,
      roi: null,
      adRate: null,
      refundRate: null,
    })
    const t = sumProfitRows([
      { units: 2, revenue: 60, profit: 12, purchase: 20, adCost: 6, refundUnits: 1 },
      { units: 2, revenue: 40, profit: 8, purchase: 20, adCost: 4 },
      { name: '没有数的行' },
    ])
    expect(t).toMatchObject({ units: 4, revenue: 100, profit: 20, purchase: 40, adCost: 10, refundUnits: 1 })
    expect(t.margin).toBe(20)
    expect(t.roi).toBe(0.5)
    expect(t.adRate).toBe(10)
    expect(t.refundRate).toBe(25)
  })
})

describe('dailySnapshot: listingParentFix / pickDailyScope / buildDailySnapshot 边界', () => {
  it('没拉到 listing（hasInventory 为假）时不动父体', () => {
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'P1' }, { asin: 'B0A', parentAsin: 'P2', hasInventory: false })).toBeNull()
    expect(listingParentFix({ asin: 'B0A' }, null)).toBeNull()
  })

  it('主数据没有父体时按自己的 ASIN 比较', () => {
    // 在售、listing 没父体 → 目标是自己，和主数据（回落到 asin）一样，不用改
    expect(listingParentFix({ asin: 'B0A' }, { asin: 'B0A', parentAsin: '', hasInventory: true, active: true })).toBeNull()
    // listing 挂在 P9 下 → 改成 P9
    expect(listingParentFix({ asin: 'B0A', parentAsin: ' ' }, { asin: 'B0A', parentAsin: 'P9', hasInventory: true })).toBe('P9')
    // listing 连 ASIN 都没有、也没父体：目标为空，不改
    expect(listingParentFix({}, { hasInventory: true, active: true })).toBeNull()
  })

  it('主数据里同一店铺 + ASIN 出现两次只处理一次', () => {
    const products = [
      { shopCode: 'LPH', asin: 'B0A', category: '正常' },
      { shopCode: 'LPH', asin: 'B0A', category: '新品' },
      { shopCode: 'TZH', asin: 'B0A', category: '正常' },
    ]
    expect(pickDailyScope({ products, sales30Index: new Map(), listingIndex: new Map() })).toEqual([
      { shopCode: 'LPH', asin: 'B0A', isNew: false },
      { shopCode: 'TZH', asin: 'B0A', isNew: false },
    ])
  })

  it('窗口日期取各原始文件自带的起止日（退货包在 data 里也能取到）', () => {
    const snap = buildDailySnapshot({
      pulledOn: '2026-12-04',
      sales7: { startDate: '2026-11-27', endDate: '2026-12-03' },
      sales30: { endDate: '2026-12-03' },
      ads: { startDate: '2026-11-04', endDate: '2026-12-03' },
      ads7: { startDate: '2026-11-27', endDate: '2026-12-03' },
      sales1: { startDate: '2026-12-03', endDate: '2026-12-03' },
      returns: { data: { startDate: '2026-11-27', endDate: '2026-12-03' } },
      returns30: { startDate: '2026-11-04', endDate: '2026-12-03' },
      scope: [],
      sales7Index: new Map(),
      sales30Index: new Map(),
      listingIndex: new Map(),
      adsIndex: new Map(),
    })
    expect(snap.salesThrough).toBe('2026-12-03')
    expect(snap.unsettledFrom).toBe('2026-11-30')
    expect(snap.windows).toEqual({
      sales7: ['2026-11-27', '2026-12-03'],
      sales30: [undefined, '2026-12-03'],
      ads: ['2026-11-04', '2026-12-03'],
      ads7: ['2026-11-27', '2026-12-03'],
      yesterday: ['2026-12-03', '2026-12-03'],
      returns30: ['2026-11-04', '2026-12-03'],
      returns: ['2026-11-27', '2026-12-03'],
    })
    expect(snap.items).toEqual([])
  })
})

describe('dataPipeline: 广告指标清洗', () => {
  it('只有符号或非数字的广告值清成空，正常值去掉 $ % 逗号', () => {
    const p = normalizeInventoryProduct({
      adSpend: '$ %',
      adClicks: 'abc',
      adImpressions: null,
      adCtr: '12.5%',
      adSales: '$1,234.5',
      sellable: '$ ',
      fnsku: null,
      invoiceStatus: ' 已开票 ',
      packingMode: 'full',
    })
    expect(p.adSpend).toBe('')
    expect(p.adClicks).toBe('')
    expect(p.adImpressions).toBe('')
    expect(p.adCtr).toBe(12.5)
    expect(p.adSales).toBe(1234.5)
    expect(p.sellable).toBe('')
    expect(p.fnsku).toBe('')
    expect(p.invoiceStatus).toBe('已开票')
    expect(p.packingMode).toBe('full')
    expect(normalizeInventoryProduct({ packingMode: 'weird' }).packingMode).toBe('mixed')
    expect(normalizeNumber('$ , ', 7)).toBe(7)
  })
})

describe('dynamicRestock 边界', () => {
  it('clampedMomentum：没填按 1，超范围夹到 0.7~1.3，可按配置改上下限', () => {
    expect(clampedMomentum(undefined)).toBe(1)
    expect(clampedMomentum({ hostMomentum: '' })).toBe(1)
    expect(clampedMomentum({ hostMomentum: 'abc' })).toBe(1)
    expect(clampedMomentum({ hostMomentum: 1 })).toBe(1)
    expect(clampedMomentum({ hostMomentum: 0.9 })).toBe(0.9)
    expect(clampedMomentum({ hostMomentum: 2 })).toBe(1.3)
    expect(clampedMomentum({ hostMomentum: 0.1 })).toBe(0.7)
    expect(clampedMomentum({ hostMomentum: 1.25 }, { momentumMax: 1.1 })).toBe(1.1)
  })

  it('seasonFactor：基线窗口起止颠倒（一天都没有）时分母按 1', () => {
    const f = seasonFactor({ monthIndex: { 12: 2, 1: 0.5 } }, { from: '2026-12-10', to: '2026-12-01' })
    expect(f('2026-12-15')).toBe(2)
    expect(f('2027-01-05')).toBe(0.5)
    expect(f('2027-03-01')).toBe(1) // 没填的月份按 1
  })

  it('baselineDaily：promoRanges 为 null 时不剔除任何一天', () => {
    const daysByDate = new Map(
      ['2026-11-30', '2026-12-01', '2026-12-02'].map((d) => [d, { items: { 'TZH::B0A': { units: d === '2026-12-02' ? 6 : 3 } } }]),
    )
    const args = { daysByDate, key: 'TZH::B0A', salesThrough: '2026-12-02' }
    expect(baselineDaily({ ...args, config: { baselineDays: 3, promoRanges: null } })).toMatchObject({
      daily: 4,
      days: 3,
      units: 12,
      excluded: [],
      missing: [],
    })
    // 默认配置下 11-30 ~ 12-01 是黑五网一，剔除后只剩 12-02
    expect(baselineDaily({ ...args, config: { baselineDays: 3 } })).toMatchObject({ daily: 6, days: 1, excluded: ['2026-11-30', '2026-12-01'] })
  })

  const product = { category: '正常', sellable: 100 }
  const base = { daily: 10, from: '2026-11-20', to: '2026-12-09', days: 20, units: 200, excluded: [], missing: [] }

  it('horizonBatches 为 0 时也至少模拟一班', () => {
    const sim = simulateRestock({ today: '2026-12-10', product, base, config: { horizonBatches: 0 } })
    expect(sim.batches).toHaveLength(1)
    expect(sim.date).toBe('2026-12-12')
    expect(sim.landing).toBe('2027-01-28')
    // 补到下一班 12-19 落地（02-04）+ 15 天 = 02-19：10/天 × 71 天 − 100 = 610
    expect(sim.batches[0].coverTo).toBe('2027-02-19')
    expect(sim.qty).toBe(610)
    expect(sim.state).toBe('ship')
  })

  it('累计需求查早于今天的日期时从今天重算（返回 0），之后的累计不受影响', () => {
    // 落地天数设成负数，落地日 / 补到日都落在今天之前
    const sim = simulateRestock({
      today: '2026-12-10',
      product,
      base,
      config: { horizonBatches: 1, landingDays: -30, safetyDays: 0 },
    })
    expect(sim.batches[0]).toMatchObject({ landing: '2026-11-12', coverTo: '2026-11-19', qty: 0, need: 0, beforeLanding: 100 })
    expect(sim.state).toBe('hold')
    // 重置后往后累计仍然正确：100 件够卖 10 天，12-20 断货
    expect(sim.runOut).toBe('2026-12-20')
  })

  it('悬停提示：人工基线没写备注按「手填」，主体热度 ≠ 1 时写出来，基线窗口剔除了大促要注明', () => {
    const season = { baseline: { daily: 5 } }
    const manual = simulateRestock({ today: '2026-12-10', product, base: { ...base, daily: 2 }, season })
    const title = dynamicSuggestedTitle(manual, { season })
    expect(title).toContain('日均基线 5.0（人工：手填；自动算是 2.0）')
    expect(title).toContain('没有季节系数，按 ×1')

    const hot = { monthIndex: { 12: 1, 1: 1, 2: 1 }, hostMomentum: 1.5 }
    const sim = simulateRestock({ today: '2026-12-10', product, base: { ...base, excluded: ['2026-11-30', '2026-12-01'] }, season: hot })
    const text = dynamicSuggestedTitle(sim, { season: hot })
    expect(text).toContain('（剔除大促 2 天）')
    expect(text).toContain('季节系数：现在 ×1.30，落地时 ×1.30（含主体热度 ×1.30）')
  })

  it('悬停提示：基线窗口没有起止日时日期留空', () => {
    const sim = { state: 'no-sales', base: { daily: 0, from: '', to: '', days: 0, units: 0, excluded: [], missing: [] } }
    expect(dynamicSuggestedTitle(sim)).toBe('日均基线 0.0 = ~ 0 天卖 0 件')
  })
})

describe('productUpdates: buildProductPatchTargets 边界', () => {
  it('没有产品列表、父体找不到店铺时只改自己', () => {
    expect(buildProductPatchTargets(undefined, 'B0P', { category: '放弃' })).toEqual([{ asin: 'B0P', patch: { category: '放弃' }, shopId: '' }])
  })

  it('子体店铺缺失时按空店铺匹配，ASIN 大小写不敏感', () => {
    const products = [
      { asin: 'b0p' },
      { asin: 'B0C1', parentAsin: 'B0P' },
      { asin: 'B0C2', parentAsin: 'B0P', shopId: 'shop-2' },
      { asin: null, parentAsin: null },
    ]
    expect(buildProductPatchTargets(products, 'B0P', { category: '放弃' })).toEqual([
      { asin: 'B0P', patch: { category: '放弃' }, shopId: '' },
      { asin: 'B0C1', patch: { category: '放弃' }, shopId: '' },
    ])
  })
})

describe('replenishmentPlan 边界', () => {
  it('表头带 BOM、缺可选列、短行、空 SKU、不认识的每周行和非数字单元格', () => {
    const rows = [
      ['﻿店铺', 'SKU', '当前可用', '10/10', '10/17'],
      ['TZH', 'S1', '', '5', 'abc'],
      ['TZH', 'S2'],
      ['TZH', '', '1', '1', '1'],
      ['TZH', '每周其它说明', '', '9', '9'],
      ['TZH', '每周合计件数', '', '5', 'x'],
    ]
    const plan = parseReplenishmentPlan(rows, { refDate: new Date(2026, 9, 1) })
    expect(plan.shop).toBe('TZH')
    expect(plan.batches.map((b) => b.date)).toEqual(['2026-10-10', '2026-10-17'])
    expect(plan.items).toHaveLength(2)
    expect(plan.items[0]).toMatchObject({
      sku: 'S1',
      name: '',
      asin: '',
      available: null,
      inbound: null,
      qtyByBatch: { '10/10': 5 },
      amount: null,
      remark: '',
    })
    expect(plan.items[1]).toMatchObject({ sku: 'S2', available: null, qtyByBatch: {} })
    expect(plan.weekly).toEqual({ qty: { '10/10': 5 }, amount: {}, weight: {}, skuCount: {} })
    expect(plan.weeklyNotes).toEqual({})
    expect(plan.labels).toEqual({ emergency: '', lateGap: '', postHolidayRef: '' })
  })

  it('sortByUrgency：临近的按首批日期排在前，非临近保持原顺序', () => {
    const items = ['C', 'A', 'D', 'B', 'E'].map((sku) => ({ sku }))
    const summary = {
      items: {
        A: { urgent: true, firstDate: '2026-10-17' },
        B: { urgent: true, firstDate: '2026-10-10' },
        E: { urgent: true, firstDate: '2026-10-17' },
        C: { urgent: false },
      },
    }
    expect(sortByUrgency(items, summary).map((i) => i.sku)).toEqual(['B', 'A', 'E', 'C', 'D'])
    expect(sortByUrgency(items, undefined).map((i) => i.sku)).toEqual(['C', 'A', 'D', 'B', 'E'])
  })
})

describe('restockRules 边界', () => {
  it('roundShipQty：mixedMultiple 为 0 时按 1 取整，至少 1 件；箱规为空按混装', () => {
    expect(roundShipQty(7, '', { mixedMultiple: 0 })).toBe(7)
    expect(roundShipQty(0.2, null, { mixedMultiple: 0 })).toBe(1)
    expect(roundShipQty(7, '')).toBe(10)
  })

  it('decideRestock：爆量、断货周进提示；月销 0 时覆盖月数为 null', () => {
    const d = decideRestock({ basis: { monthly: 30, weekly: 7, surge: true, stockoutWeeks: ['48周'] }, category: '正常', fbaTotal: 5 })
    expect(d.flags).toEqual(['爆量', '断货周'])
    expect(d.text).toBe('30')
    expect(d.qty).toBe(30)
    expect(d.coverMonths).toBeCloseTo(5 / 30)

    const zero = decideRestock({ basis: { monthly: 0, weekly: 0, stockoutWeeks: [] }, category: '正常', fbaTotal: '10' })
    expect(zero).toMatchObject({ text: '无需补货', coverMonths: null, position: 10, flags: [] })
  })

  it('collectRestockHistories：周列表不是数组、缺开始日、没 ASIN 列、店铺 / ASIN 为空、未知 listing、可售非数字', () => {
    expect(collectRestockHistories({ weeks: null, snapshots: {}, listings: {}, shopIdOf: () => 'x' })).toEqual({})

    const cols = ['店铺', '销量']
    const shopIdOf = (name) => (name === 'TZH' ? 'shop-1' : null)
    const result = collectRestockHistories({
      weeks: [{ id: '2周', startDate: '2026-10-04' }, { id: '1周' }],
      snapshots: {
        '1周': {
          columns: cols,
          rows: [
            { asin: 'B0A', values: ['TZH', '3'] },
            { values: ['TZH', '2'] }, // 没 ASIN 列也没 asin 字段：跳过
            { asin: 'B0B', values: ['', '1'] }, // 店铺为空：跳过
            { asin: 'B0C' }, // 没 values
          ],
        },
        '2周': { columns: cols, rows: [] },
      },
      listings: {
        '2周': [
          { asin: 'B0A', shopName: 'TZH', monthSales: 9, vineGiftSales: 1, sellable: 'n/a' },
          { asin: 'B0Z', shopName: 'TZH', sellable: 5 }, // 快照里没有这个 ASIN
          { asin: '', shopName: 'TZH' },
          null,
        ],
      },
      shopIdOf,
    })
    // 缺开始日的 1周 排在前面
    expect(result).toEqual({
      'shop-1::B0A': [
        { week: '1周', sales: 3, vineShare: 0, sellable: null },
        { week: '2周', sales: null, vineShare: 0.1, sellable: null },
      ],
    })
  })

  it('buildRestockBasis：eventWeeks 为 null 时不当大促周处理', () => {
    const history = [{ week: '41周', sales: 7 }]
    expect(buildRestockBasis(history, { eventWeeks: null })).toMatchObject({ weekly: 7, monthly: 30 })
    expect(buildRestockBasis(history, { eventWeeks: ['41周'] })).toBeNull()
  })
})

describe('marginTier: buildTierTip 百分比截断', () => {
  it('利润率截断后为 -0 时显示 0.0%，没有 30 天数显示 —', () => {
    expect(buildTierTip({ id: 'c', rate90: -0.0004, rate30: null })[1]).toBe('补货利润率：90 天 0.0% · 30 天 —')
  })
})

describe('tableView: 静态补货单元格 / 提示边界', () => {
  it('restockView：决策里没有 flags 时为空数组', () => {
    expect(restockView({ text: '120', qty: 120, monthly: 60, coverMonths: 0.5 })).toEqual({
      qty: '120',
      boxes: '',
      status: '',
      ok: false,
      sub: '月销 60 · 覆盖 0.5 月',
      subParts: ['月销 60', '覆盖 0.5 月'],
      flags: [],
    })
  })

  it('restockTitle：空决策给原因；没有 basis / parts 时数字显示 —', () => {
    expect(restockTitle(null)).toBe('没有周销量或 FBA 库存数据，算不出静态补货')
    expect(restockTitle({ text: 'x', monthly: 1 }).split('\n')).toEqual([
      '月销 1 件（指数平滑周销 × 30/7）',
      '库存位置 — = FBA — + 本地仓 — + 已下单 —',
      '阈值 — = 3 个月',
      '只做预警，实际发货以「建议补货」为准',
    ])
  })

  it('suggestedView：待发但没有相对天数时只显示批次', () => {
    expect(suggestedView({ state: 'pending', qty: 5, batch: '10/10' })).toEqual({ qty: '5 件', sub: '10/10', tone: '' })
  })
})

describe('trendMetrics 边界', () => {
  it('buildSeries(undefined) 为空；周没有列、备注、起止日时 range 为 ~', () => {
    expect(buildSeries(undefined, 'TZH', 'B0A')).toEqual([])
    const [point] = buildSeries([{ id: '1周' }], 'TZH', 'B0A')
    expect(point).toMatchObject({ weekId: '1周', range: '~', hasData: false, note: '' })
    expect(Object.values(point.metrics).every((v) => Number.isNaN(v))).toBe(true)
  })

  it('findWeekRow：周为空返回 null；行缺 asin / values 时按空字符串比', () => {
    expect(findWeekRow(undefined, 'TZH', 'B0A')).toBeNull()
    const row = { asin: 'b0a' }
    expect(findWeekRow({ columns: ['店铺'], rows: [{ values: [] }, row] }, '', 'B0A')).toBe(row)
  })

  it('latestKpis(undefined)：全部 —，没有环比；没有告警列的指标 alertCol 为空', () => {
    const kpis = latestKpis(undefined)
    expect(kpis).toHaveLength(7)
    expect(kpis.every((k) => k.value === '—' && k.delta === null)).toBe(true)
    expect(kpis.find((k) => k.key === 'sales').alertCol).toBe('')
    expect(kpis.find((k) => k.key === 'profit').alertCol).toBe('毛利润')
  })
})

describe('weekSnapshot 边界', () => {
  it('parsePackageDimsCm：空、不足三边、有 0 边返回 null', () => {
    expect(parsePackageDimsCm('')).toBeNull()
    expect(parsePackageDimsCm(null)).toBeNull()
    expect(parsePackageDimsCm('20x15')).toBeNull()
    expect(parsePackageDimsCm('0x10x10')).toBeNull()
    expect(parsePackageDimsCm('20×15×10.5cm')).toEqual([20, 15, 10.5])
  })

  it('weightTypeText：packageSize 缺失时回落到 packageSize1 / packageSize2', () => {
    // 20×15×10 体积重 500g
    expect(weightTypeText({ itemWeight: 600, packageSize1: '20x15x10' })).toBe('实重')
    expect(weightTypeText({ itemWeight: 400, packageSize1: '20x15x10' })).toBe('抛重')
    expect(weightTypeText({ itemWeight: 100, packageSize2: '10x10x10' })).toBe('抛重')
    expect(weightTypeText({ itemWeight: 100 })).toBe('—')
    expect(weightTypeText({ itemWeight: 0, packageSize: '1x1x1' })).toBe('—')
    expect(weightTypeText(undefined)).toBe('—')
  })

  it('weekCell：行没有 values 时返回空；toNum 只有符号时为 NaN', () => {
    expect(weekCell({}, { a: 0 }, 'a')).toBe('')
    expect(weekCell({ values: ['1'] }, null, 'a')).toBe('')
    expect(toNum('$ ')).toBeNaN()
  })
})
