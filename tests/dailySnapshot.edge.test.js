import { describe, expect, it } from 'vitest'
import {
  adFields,
  buildDailySnapshot,
  checkAdsAgainstSales,
  checkReturnsAgainstSales,
  checkSalesTotals,
  indexAds,
  indexListings,
  indexReturns,
  indexSales,
  pickDailyScope,
  unwrapToolData,
} from '../src/lib/dailySnapshot.js'

// 边界情况：缺字段、空输入、非数字，补齐分支覆盖

describe('unwrap / index with sparse input', () => {
  it('unwrapToolData accepts wrapped, bare, array data and nothing', () => {
    expect(unwrapToolData({ data: { rows: [1] } })).toEqual({ rows: [1] })
    expect(unwrapToolData({ data: [1], total: 1 })).toEqual({ data: [1], total: 1 })
    expect(unwrapToolData({ data: null, rows: [] })).toEqual({ data: null, rows: [] })
    expect(unwrapToolData(null)).toEqual({})
    expect(unwrapToolData(undefined)).toEqual({})
  })

  it('checkSalesTotals / indexSales tolerate missing stores, items and bad numbers', () => {
    expect(checkSalesTotals(undefined, 'x')).toEqual([])
    expect(checkSalesTotals({ stores: [{ storeCode: 'LPH', units: 0, amount: 0 }] }, 'x')).toEqual([])
    expect(checkSalesTotals({ stores: [{ storeCode: 'LPH', units: 'x', amount: null, items: [{ units: 'y', amount: 'z' }] }] }, 'x')).toEqual([])
    expect(indexSales(undefined).size).toBe(0)
    expect(indexSales({ stores: [{ storeCode: 'LPH' }] }).size).toBe(0)
    expect(indexSales({ stores: [{ storeCode: ' LPH ', items: [{ asin: ' B0A ' }] }] }).get('LPH::B0A')).toEqual({
      units: 0,
      amount: 0,
      orders: 0,
      vine: 0,
      name: '',
    })
  })

  it('indexListings: no pages, bare pages, missing names, keeps the first non-empty name / parent / title', () => {
    expect(indexListings(undefined).size).toBe(0)
    const inv = indexListings([
      { rows: [{ storeCode: 'LPH', asin: 'B0A', sellerSku: 'S1' }] },
      { data: { rows: [{ storeCode: 'LPH', asin: 'B0A', productNameCn: ' 垫子 ', parentAsin: 'P', itemName: 'Pad', sellerSku: 'S2' }] } },
      { data: { rows: [{ storeCode: 'LPH', asin: 'B0A', productNameCn: '别名', parentAsin: 'Q', itemName: 'Other' }] } },
      {},
    ]).get('LPH::B0A')
    expect(inv).toMatchObject({ name: '垫子', parentAsin: 'P', title: 'Pad', skus: ['S1', 'S2'], sellable: 0, inbound: 0 })
  })

  it('indexAds / indexReturns tolerate missing cols, rows and stores', () => {
    expect(indexAds(undefined).size).toBe(0)
    expect(indexAds({ rows: [['LPH', 'B0A']] }).get('::')).toEqual({})
    expect(indexReturns(undefined).size).toBe(0)
    expect(indexReturns({ stores: [{ storeCode: 'LPH' }] }).size).toBe(0)
    expect(indexReturns({ stores: [{ storeCode: 'LPH', items: [{ asin: 'B0A', refundAmount: 'x' }] }] }).get('LPH::B0A')).toEqual({
      salesUnits: 0,
      returnUnits: 0,
      refundUnits: 0,
      refundAmount: 0,
    })
  })
})

describe('cross-checks with defaults and unknown ASINs', () => {
  it('checkAdsAgainstSales uses defaults and treats ASINs without sales as 0', () => {
    const ads = new Map([['LPH::B0X', { totalUnits: 1, totalSalesAmount: 9.99 }]])
    expect(checkAdsAgainstSales(ads, new Map())).toEqual([
      '广告 LPH::B0X：totalUnits 1 ≠ 30 天销量 0',
      '广告 LPH::B0X：totalSalesAmount 9.99 ≠ 30 天销售额 0',
    ])
    expect(checkAdsAgainstSales(new Map([['LPH::B0X', {}]]), new Map())).toEqual([])
  })

  it('checkReturnsAgainstSales labels non-7-day windows and unknown ASINs', () => {
    const ret = new Map([['LPH::B0X', { salesUnits: 3 }]])
    expect(checkReturnsAgainstSales({ truncated: true }, ret, new Map(), 30)).toEqual([
      '30天退货：truncated=true，有店铺只返回了前 N 个 ASIN，需要加大 limit 重拉',
      '30天退货 LPH::B0X：salesUnits 3 ≠ 30 天销量 0',
    ])
    expect(checkReturnsAgainstSales(undefined, new Map(), new Map())).toEqual([])
  })
})

describe('adFields', () => {
  it('leaves ratios empty when there are no impressions, clicks, ad sales or revenue', () => {
    expect(adFields({ cost: 2 }, 0)).toEqual({
      adImpressions: 0,
      adClicks: 0,
      adCtr: '',
      adSpend: 2,
      adCpc: '',
      adOrders: 0,
      adSales: 0,
      adCvr: '',
      adAcos: '',
      adAcoas: '',
    })
  })
})

describe('pickDailyScope', () => {
  it('handles no products and adds ASINs that only have FBA stock', () => {
    const listingIndex = new Map([
      ['LPH::B0STOCK', { sellable: 0, reserved: 0, unsellable: 0, inbound: 5 }],
      ['LPH::B0EMPTY', { sellable: 0, reserved: 0, unsellable: 0, inbound: 0 }],
    ])
    expect(pickDailyScope({ products: undefined, sales30Index: new Map(), listingIndex })).toEqual([
      { shopCode: 'LPH', asin: 'B0STOCK', isNew: true },
    ])
  })

  it('skips known abandoned ASINs and products without an ASIN', () => {
    const products = [
      { shopCode: 'LPH', asin: 'B0OLD', category: '放弃' },
      { shopCode: 'LPH', category: '观望' },
    ]
    const sales30Index = new Map([['LPH::B0OLD', { units: 1 }]])
    expect(pickDailyScope({ products, sales30Index, listingIndex: new Map() })).toEqual([])
  })

  it('keeps 观望 ASINs in scope: the 观望 tab shows the same daily columns as 正常', () => {
    const products = [{ shopCode: 'CZH', asin: 'B0WATCH', category: '观望' }]
    expect(pickDailyScope({ products, sales30Index: new Map(), listingIndex: new Map() })).toEqual([
      { shopCode: 'CZH', asin: 'B0WATCH', isNew: false },
    ])
  })
})

describe('buildDailySnapshot fallbacks', () => {
  const base = {
    pulledOn: '2026-12-04',
    sales7: { startDate: '2026-11-27', endDate: '2026-12-03' },
    sales30: { startDate: '2026-11-04', endDate: '2026-12-03' },
    sales7Index: new Map(),
    sales30Index: new Map(),
    adsIndex: new Map(),
  }

  it('falls back to endDate, master-data names and empty windows; writes inventory when listed', () => {
    const snap = buildDailySnapshot({
      ...base,
      scope: [
        { shopCode: 'LPH', asin: 'B0INV', isNew: true },
        { shopCode: 'LPH', asin: 'B0NAME', isNew: false },
      ],
      listingIndex: new Map([['LPH::B0INV', { sellable: 3, reserved: 1, unsellable: 1, inbound: 2, name: '库存名', parentAsin: 'P', title: 'T' }]]),
      names: { 'LPH::B0NAME': '主数据名' },
    })
    expect(snap.salesThrough).toBe('2026-12-03')
    expect(snap.windows).toMatchObject({ ads: ['', ''], ads7: ['', ''], yesterday: ['', ''], returns: ['', ''], returns30: ['', ''] })
    const [inv, named] = snap.items
    expect(inv).toMatchObject({ name: '库存名', parentAsin: 'P', title: 'T', hasInventory: true })
    expect(inv.fields).toMatchObject({ sellable: 3, fbaTotal: 7, monthSales: 0, monthOrders: 0, vineGiftSales: 0, sales7: 0, revenue7: 0 })
    expect(named).toMatchObject({ name: '主数据名', parentAsin: '', title: '', hasInventory: false })
  })

  it('prefers the 30-day name, then the 7-day name', () => {
    const snap = buildDailySnapshot({
      ...base,
      sales30: { ...base.sales30, salesDataThrough: '2026-12-02' },
      scope: [
        { shopCode: 'LPH', asin: 'B0A', isNew: false },
        { shopCode: 'LPH', asin: 'B0B', isNew: false },
        { shopCode: 'LPH', asin: 'B0C', isNew: false },
      ],
      sales7Index: new Map([['LPH::B0B', { units: 1, amount: 5, name: '七天名' }]]),
      sales30Index: new Map([
        ['LPH::B0A', { units: 3, amount: 9, orders: 3, vine: 0, name: '三十天名' }],
        ['LPH::B0B', { units: 1, amount: 5, orders: 1, vine: 0, name: '' }],
      ]),
      listingIndex: new Map(),
    })
    expect(snap.salesThrough).toBe('2026-12-02')
    expect(snap.items.map((i) => i.name)).toEqual(['三十天名', '七天名', ''])
  })
})
