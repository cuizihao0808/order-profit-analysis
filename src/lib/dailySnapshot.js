/**
 * 每日 MCP 快照：把 MCP 原始返回规整成「店铺 + ASIN」一行，并给出写回产品主数据的字段。
 *
 * 2026-12-08 起由 scripts/daily-facts.mjs 从逐日数据拼出下面这些窗口再调用；原先的原始文件格式：
 * - sales7.json / sales30.json：get_asin_sales 近 7 天 / 近 30 天（截至 PT 昨天）
 * - listings-*.json：list_listings 各页（FBA 库存四态 + 三段在途）
 * - ads.json：list_asin_performance 近 30 天，cols + rows 的紧凑格式
 * - ads7.json：list_asin_performance 近 7 天，格式同 ads.json，只用来算近 7 天广告费率
 * - sales1.json / ads1.json：get_asin_sales / list_asin_performance 只取 PT 昨天一整天
 * - returns.json / returns30.json：get_asin_returns_and_refunds 近 7 天 / 近 30 天（只列有退货 / 退款的 ASIN，其余按 0）
 *
 * 只处理「产品分类=正常/新品/观望」以及产品主数据里还没有的新 ASIN；「放弃」不管。
 */

/** 每日拉取覆盖的产品分类 */
export const DAILY_SCOPE_CATEGORIES = ['正常', '新品', '观望']

/** 金额要 3~4 天才补齐：截止日往前数这么多天（含截止日）标「未收敛」；利润的 SETTLE_DAYS 直接取这个值 */
export const UNSETTLED_DAYS = 4

const round = (n, digits) => {
  const f = 10 ** digits
  return Math.round(n * f) / f
}
const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const keyOf = (shopCode, asin) => `${String(shopCode || '').trim()}::${String(asin || '').trim()}`

/** YYYY-MM-DD 加减天数 */
export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** list_listings 原文可能是 { data: {...} } 也可能直接是 data；统一取 { total, page, rows } */
export function unwrapToolData(raw) {
  if (raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) return raw.data
  return raw || {}
}

/**
 * 校验 get_asin_sales：每店明细加总要等于店铺合计（件数严格相等，金额差 < 0.05）。
 * 返回错误文字数组，空数组 = 通过。
 */
export function checkSalesTotals(sales, label) {
  const errors = []
  if (sales?.truncated) errors.push(`${label}：truncated=true，有店铺只返回了销量前 N 个 ASIN，需要加大 limit 重拉`)
  for (const store of sales?.stores || []) {
    const items = store.items || []
    const units = items.reduce((s, it) => s + num(it.units), 0)
    const amount = items.reduce((s, it) => s + num(it.amount), 0)
    if (units !== num(store.units)) errors.push(`${label} ${store.storeCode}：明细件数合计 ${units} ≠ 店铺合计 ${store.units}`)
    if (Math.abs(amount - num(store.amount)) >= 0.05) {
      errors.push(`${label} ${store.storeCode}：明细金额合计 ${amount.toFixed(2)} ≠ 店铺合计 ${store.amount}`)
    }
  }
  return errors
}

/** get_asin_sales → Map('店铺::ASIN' → { units, amount, orders, vine, name }) */
export function indexSales(sales) {
  const map = new Map()
  for (const store of sales?.stores || []) {
    for (const it of store.items || []) {
      map.set(keyOf(store.storeCode, it.asin), {
        units: num(it.units),
        amount: num(it.amount),
        orders: num(it.orders),
        vine: num(it.vineUnits),
        name: String(it.productName || '').trim(),
      })
    }
  }
  return map
}

/** list_listings 各页 → Map('店铺::ASIN' → 库存)；同一 ASIN 多个 SKU 相加 */
export function indexListings(pages) {
  const map = new Map()
  for (const page of pages || []) {
    for (const row of unwrapToolData(page).rows || []) {
      const key = keyOf(row.storeCode, row.asin)
      const prev = map.get(key) || {
        sellable: 0,
        reserved: 0,
        unsellable: 0,
        inbound: 0,
        name: '',
        title: '',
        parentAsin: '',
        active: false,
        skus: [],
      }
      prev.sellable += num(row.afnFulfillableQuantity)
      prev.reserved += num(row.afnReservedQuantity)
      prev.unsellable += num(row.afnUnsellableQuantity)
      prev.inbound +=
        num(row.afnInboundWorkingQuantity) + num(row.afnInboundShippedQuantity) + num(row.afnInboundReceivingQuantity)
      prev.name = prev.name || String(row.productNameCn || '').trim()
      prev.parentAsin = prev.parentAsin || String(row.parentAsin || '').trim()
      prev.active = prev.active || Number(row.status) === 1
      prev.title = prev.title || String(row.itemName || '').trim()
      if (row.sellerSku) prev.skus.push(String(row.sellerSku))
      map.set(key, prev)
    }
  }
  return map
}

/**
 * 按 listing 拉齐主数据的父体：listing 挂在哪个父体下就改成哪个；在售的 listing 没有父体（后台拆开了）就改成自己。
 * 停售的 listing 常常丢了父体，不当作拆开；这次没拉到 listing（hasInventory 为假）时也不动。
 * item：{ asin, parentAsin, hasInventory, active }。返回新父体，不用改返回 null。
 */
export function listingParentFix(product, item) {
  if (!item?.hasInventory) return null
  const asin = String(item.asin || '').trim()
  const listed = String(item.parentAsin || '').trim()
  if (!listed && !item.active) return null
  const target = listed || asin
  const current = String(product?.parentAsin || '').trim() || String(product?.asin || '').trim()
  return target && target !== current ? target : null
}

/** ads.json（cols + rows）→ Map('店铺::ASIN' → { impressions, clicks, cost, sales, purchases, unitsSold, totalUnits, totalSalesAmount }) */
export function indexAds(ads) {
  const cols = ads?.cols || []
  const map = new Map()
  for (const row of ads?.rows || []) {
    const rec = Object.fromEntries(cols.map((c, i) => [c, row[i]]))
    map.set(keyOf(rec.storeCode, rec.asin), rec)
  }
  return map
}

/**
 * 广告行里的整盘生意列（totalUnits / totalSalesAmount）与 get_asin_sales 同一区间逐个对账：
 * 两份数据来自两个工具，能对上就说明转写没抄错。
 * 近 7 天里有几天金额还没收敛，两个工具补金额的时间不同步，所以 7 天只对件数（checkAmount=false）。
 */
export function checkAdsAgainstSales(adsIndex, salesIndex, { label = '广告', days = 30, checkAmount = true } = {}) {
  const errors = []
  for (const [key, ad] of adsIndex) {
    const s = salesIndex.get(key)
    const units = s ? s.units : 0
    const amount = s ? s.amount : 0
    if (num(ad.totalUnits) !== units) errors.push(`${label} ${key}：totalUnits ${ad.totalUnits} ≠ ${days} 天销量 ${units}`)
    if (checkAmount && Math.abs(num(ad.totalSalesAmount) - amount) >= 0.05) {
      errors.push(`${label} ${key}：totalSalesAmount ${ad.totalSalesAmount} ≠ ${days} 天销售额 ${amount}`)
    }
  }
  return errors
}

/** get_asin_returns_and_refunds → Map('店铺::ASIN' → { salesUnits, returnUnits, refundUnits, refundAmount }) */
export function indexReturns(returns) {
  const map = new Map()
  for (const store of unwrapToolData(returns).stores || []) {
    for (const it of store.items || []) {
      map.set(keyOf(store.storeCode, it.asin), {
        salesUnits: num(it.salesUnits),
        returnUnits: num(it.returnUnits),
        refundUnits: num(it.refundUnits),
        refundAmount: num(it.refundAmount),
      })
    }
  }
  return map
}

/**
 * 退货接口自带同期已扣 Vine 销量，逐个 ASIN 与 get_asin_sales 同一区间对件数（金额两边口径略有差异，不对）；
 * 也拦下 truncated（每店只返回前 N 个）。
 */
export function checkReturnsAgainstSales(returns, returnsIndex, salesIndex, days = 7) {
  const errors = []
  const label = days === 7 ? '退货' : `${days}天退货`
  if (unwrapToolData(returns).truncated) errors.push(`${label}：truncated=true，有店铺只返回了前 N 个 ASIN，需要加大 limit 重拉`)
  for (const [key, r] of returnsIndex) {
    const units = salesIndex.get(key)?.units ?? 0
    if (r.salesUnits !== units) errors.push(`${label} ${key}：salesUnits ${r.salesUnits} ≠ ${days} 天销量 ${units}`)
  }
  return errors
}

/** 旧版写进主数据、已不再使用的字段（adRate30 和 30 天 TACOS 重复，用 adAcoas） */
export const OBSOLETE_RATE_KEYS = ['adRate30']

const pct = (a, b) => (b > 0 ? round((a / b) * 100, 2) : '')

/** 退货 / 退款件数和率：退货率 = 退货件数 / 销量，退款率 = 退款件数 / 销量；suffix 是 '7' 或 '30' */
export function returnFields(ret, units, suffix) {
  return {
    [`returnUnits${suffix}`]: ret ? ret.returnUnits : 0,
    [`refundUnits${suffix}`]: ret ? ret.refundUnits : 0,
    [`refundAmount${suffix}`]: ret ? round(ret.refundAmount, 2) : 0,
    [`returnRate${suffix}`]: pct(ret ? ret.returnUnits : 0, units),
    [`refundRate${suffix}`]: pct(ret ? ret.refundUnits : 0, units),
  }
}

/**
 * 前 7 天的率（单位 %，与 ERP ASIN 详情页同一算法）：
 * TACOS（广告费率）= 广告花费 / 销售额；ACOS = 广告花费 / 广告销售额；退货率、退款率见 returnFields。
 * 分母为 0 时留空。
 */
export function rateFields({ ad7, revenue7, units7, ret }) {
  const adSpend7 = round(num(ad7?.cost), 2)
  return {
    adSpend7,
    adRate7: pct(adSpend7, revenue7),
    adAcos7: pct(adSpend7, num(ad7?.sales)),
    ...returnFields(ret, units7, '7'),
  }
}

/**
 * PT 昨天一整天：销量、销售额、广告花费 / 订单 / 广告销售额 / ACOS。
 * 昨天的销售额大半是 Pending，传进来的 s1.amount 已由导入脚本按 listing 最新售价补过；
 * ACOS = 广告花费 / 广告销售额，广告销售额按广告点击记，当天就是准的。
 */
export function yesterdayFields({ s1, ad1 }) {
  const cost = round(num(ad1?.cost), 2)
  const adSales = round(num(ad1?.sales), 2)
  return {
    sales1: s1 ? s1.units : 0,
    revenue1: s1 ? round(s1.amount, 2) : 0,
    adSpend1: cost,
    adOrders1: ad1 ? num(ad1.purchases) : 0,
    adSales1: adSales,
    adAcos1: adSales > 0 ? round((cost / adSales) * 100, 2) : '',
  }
}

/** 广告 30 天 → 产品主数据里的 10 个广告字段（百分比字段存 %，与原 Listing 表一致） */
export function adFields(ad, revenue30) {
  if (!ad) {
    return {
      adImpressions: 0,
      adClicks: 0,
      adCtr: '',
      adSpend: 0,
      adCpc: '',
      adOrders: 0,
      adSales: 0,
      adCvr: '',
      adAcos: '',
      adAcoas: '',
    }
  }
  const impressions = num(ad.impressions)
  const clicks = num(ad.clicks)
  const cost = num(ad.cost)
  const sales = num(ad.sales)
  const purchases = num(ad.purchases)
  return {
    adImpressions: impressions,
    adClicks: clicks,
    adCtr: impressions > 0 ? round((clicks / impressions) * 100, 4) : '',
    adSpend: round(cost, 2),
    adCpc: clicks > 0 ? round(cost / clicks, 2) : '',
    adOrders: purchases,
    adSales: round(sales, 2),
    adCvr: clicks > 0 ? round((purchases / clicks) * 100, 4) : '',
    adAcos: sales > 0 ? round((cost / sales) * 100, 4) : '',
    adAcoas: revenue30 > 0 ? round((cost / revenue30) * 100, 4) : '',
  }
}

/**
 * 决定今天要处理哪些「店铺 + ASIN」。
 * products：[{ asin, category, shopCode }]（全部店铺的主数据）。
 * 返回 { scoped: [{ shopCode, asin, isNew }], skippedAbandoned }。
 * 新 ASIN = 主数据里没有、但 30 天有销量或 FBA 有货。
 */
export function pickDailyScope({ products, sales30Index, listingIndex }) {
  const known = new Map()
  for (const p of products || []) known.set(keyOf(p.shopCode, p.asin), p)
  const knownAsins = new Set((products || []).map((p) => String(p.asin || '').trim()))

  const scoped = []
  const seen = new Set()
  for (const p of products || []) {
    if (!DAILY_SCOPE_CATEGORIES.includes(p.category) || !String(p.asin || '').trim()) continue
    const key = keyOf(p.shopCode, p.asin)
    if (seen.has(key)) continue
    seen.add(key)
    scoped.push({ shopCode: p.shopCode, asin: p.asin, isNew: false })
  }

  const candidates = new Set([...sales30Index.keys()])
  for (const [key, inv] of listingIndex) {
    if (inv.sellable + inv.reserved + inv.unsellable + inv.inbound > 0) candidates.add(key)
  }
  for (const key of [...candidates].sort()) {
    if (seen.has(key) || known.has(key)) continue
    const [shopCode, asin] = key.split('::')
    // 同一个 ASIN 已挂在别的店铺下：不当新品，交给人工确认
    if (knownAsins.has(asin)) continue
    seen.add(key)
    scoped.push({ shopCode, asin, isNew: true })
  }
  return scoped
}

/**
 * 拼当天的快照：{ pulledOn, salesThrough, windows, unsettledFrom, items }。
 * items 每行带 shopCode、asin、新品标记和写回产品主数据的全部字段。
 */
export function buildDailySnapshot({
  pulledOn,
  sales7,
  sales30,
  ads,
  ads7,
  sales1,
  ads1,
  returns,
  returns30,
  scope,
  sales7Index,
  sales30Index,
  listingIndex,
  adsIndex,
  ads7Index = new Map(),
  sales1Index = new Map(),
  ads1Index = new Map(),
  returnsIndex = new Map(),
  returns30Index = new Map(),
  names = {},
}) {
  const salesThrough = sales30.salesDataThrough || sales30.endDate
  const items = scope.map(({ shopCode, asin, isNew }) => {
    const key = keyOf(shopCode, asin)
    const s7 = sales7Index.get(key)
    const s30 = sales30Index.get(key)
    const inv = listingIndex.get(key)
    const revenue30 = s30 ? round(s30.amount, 2) : 0
    const units30 = s30 ? s30.units : 0
    const ads30 = adFields(adsIndex.get(key), revenue30)
    return {
      shopCode,
      asin,
      isNew,
      name: s30?.name || s7?.name || inv?.name || names[key] || '',
      parentAsin: inv?.parentAsin || '',
      title: inv?.title || '',
      hasInventory: !!inv,
      fields: {
        sales7: s7 ? s7.units : 0,
        revenue7: s7 ? round(s7.amount, 2) : 0,
        monthSales: units30,
        monthRevenue: revenue30,
        monthOrders: s30 ? s30.orders : 0,
        dailySales: round(units30 / 30, 2),
        vineGiftSales: s30 ? s30.vine : 0,
        ...(inv
          ? {
              sellable: inv.sellable,
              reserved: inv.reserved,
              unsellable: inv.unsellable,
              inbound: inv.inbound,
              fbaTotal: inv.sellable + inv.reserved + inv.unsellable + inv.inbound,
            }
          : {}),
        ...ads30,
        ...rateFields({
          ad7: ads7Index.get(key),
          revenue7: s7 ? round(s7.amount, 2) : 0,
          units7: s7 ? s7.units : 0,
          ret: returnsIndex.get(key),
        }),
        ...returnFields(returns30Index.get(key), units30, '30'),
        ...yesterdayFields({ s1: sales1Index.get(key), ad1: ads1Index.get(key) }),
        dailyAsOf: salesThrough,
      },
    }
  })
  return {
    pulledOn,
    salesThrough,
    windows: {
      sales7: [sales7.startDate, sales7.endDate],
      sales30: [sales30.startDate, sales30.endDate],
      ads: [ads?.startDate || '', ads?.endDate || ''],
      ads7: [ads7?.startDate || '', ads7?.endDate || ''],
      yesterday: [sales1?.startDate || '', sales1?.endDate || ''],
      returns30: [unwrapToolData(returns30).startDate || '', unwrapToolData(returns30).endDate || ''],
      returns: [unwrapToolData(returns).startDate || '', unwrapToolData(returns).endDate || ''],
    },
    unsettledFrom: addDays(salesThrough, -(UNSETTLED_DAYS - 1)),
    items,
  }
}
