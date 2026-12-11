import { describe, expect, it } from 'vitest'
import {
  addDays,
  adFields,
  buildDailySnapshot,
  listingParentFix,
  checkAdsAgainstSales,
  checkReturnsAgainstSales,
  checkSalesTotals,
  indexAds,
  indexListings,
  indexReturns,
  indexSales,
  pickDailyScope,
  rateFields,
  returnFields,
  yesterdayFields,
} from '../src/lib/dailySnapshot.js'

/** get_asin_returns_and_refunds 近 7 天原文（只列有退货 / 退款的 ASIN） */
const RETURNS = {
  data: {
    startDate: '2026-11-27',
    endDate: '2026-12-03',
    truncated: false,
    stores: [{ storeCode: 'LPH', items: [{ asin: 'B0A', salesUnits: 10, returnUnits: 1, refundUnits: 2, refundAmount: 39.98 }] }],
  },
}

const sales = (endDate, items, overrides = {}) => ({
  startDate: addDays(endDate, -6),
  endDate,
  salesDataThrough: endDate,
  truncated: false,
  stores: [
    {
      storeCode: 'LPH',
      units: items.reduce((s, i) => s + i.units, 0),
      amount: Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100,
      items,
      ...overrides,
    },
  ],
})

const ITEM_A = { asin: 'B0A', productName: '垫子', units: 10, amount: 199.9, orders: 9, vineUnits: 1 }
const ITEM_NEW = { asin: 'B0NEW', productName: '新品', units: 2, amount: 39.98, orders: 2, vineUnits: 0 }

describe('每日 MCP 快照', () => {
  it('明细合计对不上店铺合计时报错（防止转写抄错）', () => {
    expect(checkSalesTotals(sales('2026-12-03', [ITEM_A]), '近7天')).toEqual([])
    const wrong = sales('2026-12-03', [ITEM_A], { units: 11, amount: 200 })
    expect(checkSalesTotals(wrong, '近7天')).toEqual([
      '近7天 LPH：明细件数合计 10 ≠ 店铺合计 11',
      '近7天 LPH：明细金额合计 199.90 ≠ 店铺合计 200',
    ])
    expect(checkSalesTotals({ ...sales('2026-12-03', [ITEM_A]), truncated: true }, 'x')[0]).toContain('truncated')
  })

  it('广告接口的整盘生意列要和销售接口逐个 ASIN 对上', () => {
    const s30 = indexSales(sales('2026-12-03', [ITEM_A]))
    const ok = indexAds({ cols: ['storeCode', 'asin', 'totalUnits', 'totalSalesAmount'], rows: [['LPH', 'B0A', 10, 199.9]] })
    expect(checkAdsAgainstSales(ok, s30)).toEqual([])
    const bad = indexAds({ cols: ['storeCode', 'asin', 'totalUnits', 'totalSalesAmount'], rows: [['LPH', 'B0A', 11, 199.9]] })
    expect(checkAdsAgainstSales(bad, s30)).toEqual(['广告 LPH::B0A：totalUnits 11 ≠ 30 天销量 10'])
  })

  it('同一 ASIN 多个 SKU 的库存相加，入库中 = 三段在途之和', () => {
    const row = { storeCode: 'LPH', asin: 'B0A', afnFulfillableQuantity: 5, afnReservedQuantity: 2, afnUnsellableQuantity: 1, afnInboundWorkingQuantity: 1, afnInboundShippedQuantity: 2, afnInboundReceivingQuantity: 3 }
    const inv = indexListings([{ data: { rows: [row, { ...row, afnFulfillableQuantity: 4 }] } }]).get('LPH::B0A')
    expect(inv).toMatchObject({ sellable: 9, reserved: 4, unsellable: 2, inbound: 12 })
  })

  it('listing 的英文标题和父体带出来，供主数据补齐', () => {
    const row = { storeCode: 'CZH', asin: 'B0A', parentAsin: 'B0P', itemName: 'Tactical Notebook A5', productNameCn: null }
    expect(indexListings([{ data: { rows: [row] } }]).get('CZH::B0A')).toMatchObject({ title: 'Tactical Notebook A5', parentAsin: 'B0P', name: '' })
    expect(indexListings([{ data: { rows: [row] } }]).get('CZH::B0A').active).toBe(false)
    // 同一 ASIN 只要有一个 SKU 在售就算在售
    expect(indexListings([{ data: { rows: [row, { ...row, status: 1 }] } }]).get('CZH::B0A').active).toBe(true)
  })

  it('只处理正常 / 新品 / 观望和主数据里没有的新 ASIN，放弃的不管', () => {
    const products = [
      { shopCode: 'LPH', asin: 'B0A', category: '正常' },
      { shopCode: 'LPH', asin: 'B0OLD', category: '放弃' },
      { shopCode: 'TZH', asin: 'B0MOVED', category: '正常' },
    ]
    const s30 = indexSales(sales('2026-12-03', [ITEM_A, ITEM_NEW, { ...ITEM_A, asin: 'B0OLD' }, { ...ITEM_A, asin: 'B0MOVED' }]))
    const scope = pickDailyScope({ products, sales30Index: s30, listingIndex: new Map() })
    expect(scope).toEqual([
      { shopCode: 'LPH', asin: 'B0A', isNew: false },
      { shopCode: 'TZH', asin: 'B0MOVED', isNew: false },
      { shopCode: 'LPH', asin: 'B0NEW', isNew: true },
    ])
  })

  it('拼出写回主数据的字段：近 7 天、30 天、库存、广告百分比', () => {
    const s7 = sales('2026-12-03', [ITEM_A])
    const s30 = { ...sales('2026-12-03', [{ ...ITEM_A, units: 30, amount: 600 }]), startDate: '2026-11-04' }
    const ads = { startDate: '2026-11-04', endDate: '2026-12-03', cols: ['storeCode', 'asin', 'impressions', 'clicks', 'cost', 'sales', 'purchases'], rows: [['LPH', 'B0A', 1000, 20, 30, 120, 4]] }
    const ads7 = { ...ads, startDate: '2026-11-27', rows: [['LPH', 'B0A', 300, 6, 19.99, 40, 2]] }
    const snap = buildDailySnapshot({
      pulledOn: '2026-12-04',
      sales7: s7,
      sales30: s30,
      ads,
      scope: [{ shopCode: 'LPH', asin: 'B0A', isNew: false }],
      sales7Index: indexSales(s7),
      sales30Index: indexSales(s30),
      listingIndex: new Map(),
      adsIndex: indexAds(ads),
      ads7,
      ads7Index: indexAds(ads7),
      returnsIndex: indexReturns(RETURNS),
      returns: RETURNS,
    })
    expect(snap.windows.returns).toEqual(['2026-11-27', '2026-12-03'])
    expect(snap.windows.ads7).toEqual(['2026-11-27', '2026-12-03'])
    expect(snap.salesThrough).toBe('2026-12-03')
    // 和利润口径一样：截止日往前 4 天（含）未收敛
    expect(snap.unsettledFrom).toBe('2026-11-30')
    expect(snap.windows.sales30).toEqual(['2026-11-04', '2026-12-03'])
    const f = snap.items[0].fields
    expect(f).toMatchObject({ sales7: 10, revenue7: 199.9, monthSales: 30, monthRevenue: 600, dailySales: 1, vineGiftSales: 1, dailyAsOf: '2026-12-03' })
    expect(f).not.toHaveProperty('sellable') // 没拉到库存就不覆盖旧值
    expect(f).toMatchObject({ adCtr: 2, adCpc: 1.5, adCvr: 20, adAcos: 25, adAcoas: 5 })
    // 三个率都是近 7 天：广告费率 = 19.99 / 199.9；退货率 = 1 / 10；退款率 = 2 / 10
    expect(f).toMatchObject({ adSpend7: 19.99, adRate7: 10, returnUnits7: 1, refundUnits7: 2, refundAmount7: 39.98, returnRate7: 10, refundRate7: 20 })
  })

  it('退货接口的 7 天销量逐个 ASIN 对上销售接口，truncated 拦下', () => {
    const s7 = sales('2026-12-03', [ITEM_A])
    expect(checkReturnsAgainstSales(RETURNS, indexReturns(RETURNS), indexSales(s7))).toEqual([])
    const wrong = { data: { ...RETURNS.data, truncated: true, stores: [{ storeCode: 'LPH', items: [{ ...RETURNS.data.stores[0].items[0], salesUnits: 9 }] }] } }
    expect(checkReturnsAgainstSales(wrong, indexReturns(wrong), indexSales(s7))).toEqual([
      '退货：truncated=true，有店铺只返回了前 N 个 ASIN，需要加大 limit 重拉',
      '退货 LPH::B0A：salesUnits 9 ≠ 7 天销量 10',
    ])
  })

  it('7 天广告只对件数：金额没收敛的差额不拦，件数不对照样拦', () => {
    const s7 = indexSales(sales('2026-12-03', [ITEM_A]))
    const cols = ['storeCode', 'asin', 'totalUnits', 'totalSalesAmount']
    const opts = { label: '7天广告', days: 7, checkAmount: false }
    expect(checkAdsAgainstSales(indexAds({ cols, rows: [['LPH', 'B0A', 10, 209.89]] }), s7, opts)).toEqual([])
    expect(checkAdsAgainstSales(indexAds({ cols, rows: [['LPH', 'B0A', 11, 199.9]] }), s7, opts)).toEqual([
      '7天广告 LPH::B0A：totalUnits 11 ≠ 7 天销量 10',
    ])
  })

  it('前 7 天 ACOS 用广告销售额；30 天退货 / 退款按同一算法另存一套', () => {
    expect(rateFields({ ad7: { cost: 10, sales: 40 }, revenue7: 200, units7: 10, ret: undefined })).toMatchObject({ adRate7: 5, adAcos7: 25 })
    expect(rateFields({ ad7: { cost: 3.58, sales: 0 }, revenue7: 200, units7: 10 })).toMatchObject({ adAcos7: '' })
    expect(returnFields({ returnUnits: 37, refundUnits: 39, refundAmount: 1169.61 }, 312, '30')).toEqual({
      returnUnits30: 37,
      refundUnits30: 39,
      refundAmount30: 1169.61,
      returnRate30: 11.86,
      refundRate30: 12.5,
    })
  })

  it('昨日：销量照收，ACOS 用广告销售额算，不受 Pending 金额影响', () => {
    // 昨日销售额 0（Pending），ACOS 仍然算得出来
    expect(yesterdayFields({ s1: { units: 6, amount: 0 }, ad1: { cost: 12.7, sales: 29.98, purchases: 2 } })).toEqual({
      sales1: 6,
      revenue1: 0,
      adSpend1: 12.7,
      adOrders1: 2,
      adSales1: 29.98,
      adAcos1: 42.36,
    })
    // 有花费没出单：ACOS 留空；没卖没投：全 0
    expect(yesterdayFields({ s1: undefined, ad1: { cost: 4.5, sales: 0, purchases: 0 } })).toMatchObject({ sales1: 0, adSpend1: 4.5, adAcos1: '' })
    expect(yesterdayFields({})).toMatchObject({ sales1: 0, adSpend1: 0, adOrders1: 0, adAcos1: '' })
  })

  it('没投广告、没退货的 ASIN 按 0 算；没有销量时三个率留空', () => {
    expect(rateFields({ ad7: undefined, revenue7: 100, units7: 10, ret: undefined })).toMatchObject({ adSpend7: 0, adRate7: 0, returnRate7: 0, refundRate7: 0 })
    expect(rateFields({ ad7: { cost: 5 }, revenue7: 0, units7: 0, ret: undefined })).toMatchObject({ adRate7: '', returnRate7: '', refundRate7: '' })
  })

  it('没投广告的 ASIN 记成 0 花费，看板显示「未投放广告」', () => {
    expect(adFields(undefined, 100)).toMatchObject({ adImpressions: 0, adSpend: 0, adAcos: '' })
  })
})

describe('listingParentFix', () => {
  const item = (parentAsin, hasInventory = true, active = true) => ({ asin: 'B0A', parentAsin, hasInventory, active })
  it('follows the listing parent, including a split-off variant becoming its own parent', () => {
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0A' }, item('B0P'))).toBe('B0P')
    expect(listingParentFix({ asin: 'B0A', parentAsin: '' }, item('B0P'))).toBe('B0P')
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0OLD' }, item('B0P'))).toBe('B0P')
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0P' }, item(''))).toBe('B0A')
  })
  it('leaves the product alone when it already matches or the listing was not pulled', () => {
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0P' }, item('B0P'))).toBeNull()
    expect(listingParentFix({ asin: 'B0A', parentAsin: '' }, item(''))).toBeNull()
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0P' }, item('', false))).toBeNull()
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0P' }, null)).toBeNull()
  })
  it('does not treat an inactive listing without a parent as split off, but still follows a new parent', () => {
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0P' }, item('', true, false))).toBeNull()
    expect(listingParentFix({ asin: 'B0A', parentAsin: 'B0OLD' }, item('B0P', true, false))).toBe('B0P')
  })
})
