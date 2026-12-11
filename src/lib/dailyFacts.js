/**
 * 逐日数据（daily facts）：每个 PT 日一份 src/data/daily-facts/{日期}.json，按「店铺::ASIN」存当天的
 * 销量 / 已回填销售额 / Vine / 广告 / 退货退款。任意日期区间 = 这些天相加。
 *
 * 原始数据是 MCP 工具原样返回的 JSON（{ _meta, data }），由定时任务存到 .daily-raw/{北京日期}/：
 * - sales-{d}.json：get_asin_sales(startDate=d, endDate=d, limit=200)
 * - ads-{店}-{d}-p{页}.json：list_asin_performance(storeCode=店, startDate=d, endDate=d, pageSize=100)
 * - returns-{d}.json：get_asin_returns_and_refunds(startDate=d, endDate=d, limit=200, commentsLimit=1)
 * - listings-{店}-p{页}.json：list_listings(storeCode=店, pageSize=50)
 *
 * 估算利润（estimateProfit）对齐领星「订单利润」：按下单日，费用是估算，不是结算。
 */
import { addDays, unwrapToolData, UNSETTLED_DAYS } from './dailySnapshot.js'

export { addDays }

/** 利润表人民币成本统一按这个汇率折美元（用户 2026-12-08 定） */
export const RATE_CNY = 6.6
/** 佣金默认按销售额的 15%；costs.json 条目里有 commissionRate 的按条目算（ERP 实扣校准） */
export const COMMISSION_RATE = 0.15
/** 国际运费（头程）不进估算利润：ERP 周表的头程成本 / FBA国际物流运费都是 0，跟 ERP 对齐（2026-12-09 定） */
export const DEDUCT_FIRST_LEG = false
/** 拉取时 T（PT 昨天）往前满这么多天的日子，金额视为已收敛 */
export const SETTLE_DAYS = UNSETTLED_DAYS

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const round2 = (n) => Math.round(n * 100) / 100
export const factKey = (shopCode, asin) => `${String(shopCode || '').trim()}::${String(asin || '').trim()}`

/** 金额收敛：该日比拉取时的 T 早 SETTLE_DAYS 天及以上 */
export function isSettled(date, salesThrough) {
  return !!date && !!salesThrough && date <= addDays(salesThrough, -SETTLE_DAYS)
}

/** 亚马逊 FBA 旺季：10/15 ~ 次年 1/14（按下单日） */
export function isPeakDate(date) {
  const md = String(date).slice(5)
  return md >= '10-15' || md <= '01-14'
}

const SALES_FIELDS = ['units', 'amount', 'orders', 'vine']
const AD_FIELDS = ['adImpressions', 'adClicks', 'adCost', 'adSales', 'adPurchases', 'adUnits']
const RETURN_FIELDS = ['returnUnits', 'sellableReturns', 'refundUnits', 'refundAmount', 'refundNet', 'replacementUnits']
export const FACT_FIELDS = [...SALES_FIELDS, ...AD_FIELDS, ...RETURN_FIELDS]

function emptyItem() {
  return Object.fromEntries(FACT_FIELDS.map((f) => [f, 0]))
}

/* ======================= 解析 + 校验原始数据 ======================= */

/** get_asin_sales 单日 → { date, salesDataThrough, stores, items: Map }；errors 非空 = 不可用 */
export function parseSalesDay(raw, expectDate) {
  const d = unwrapToolData(raw)
  const errors = []
  const tag = `销量 ${expectDate}`
  if (d.startDate !== expectDate || d.endDate !== expectDate) {
    errors.push(`${tag}：区间 ${d.startDate}~${d.endDate}，应为单日 ${expectDate}`)
  }
  if (d.truncated) errors.push(`${tag}：truncated=true，有店铺没返回全部 ASIN，加大 limit 重拉`)
  if (d.provisional) errors.push(`${tag}：provisional=true，区间含今天，日期算错了`)
  const items = new Map()
  const stores = {}
  for (const store of d.stores || []) {
    const its = store.items || []
    const units = its.reduce((s, it) => s + num(it.units), 0)
    const amount = its.reduce((s, it) => s + num(it.amount), 0)
    if (units !== num(store.units)) errors.push(`${tag} ${store.storeCode}：明细件数 ${units} ≠ 店铺合计 ${store.units}`)
    if (Math.abs(amount - num(store.amount)) >= 0.05) {
      errors.push(`${tag} ${store.storeCode}：明细金额 ${amount.toFixed(2)} ≠ 店铺合计 ${store.amount}`)
    }
    stores[store.storeCode] = { units: num(store.units), amount: round2(num(store.amount)) }
    for (const it of its) {
      items.set(factKey(store.storeCode, it.asin), {
        name: String(it.productName || '').trim(),
        sku: (it.sellerSkus || [])[0] || '',
        units: num(it.units),
        amount: round2(num(it.amount)),
        orders: num(it.orders),
        vine: num(it.vineUnits),
      })
    }
  }
  return { date: expectDate, salesDataThrough: d.salesDataThrough || '', stores, items, errors }
}

/** list_asin_performance 单店单日各页 → { items: Map }；校验区间、店铺、页数 */
export function parseAdsDay(pages, storeCode, expectDate) {
  const errors = []
  const tag = `广告 ${storeCode} ${expectDate}`
  const items = new Map()
  let total = null
  let rows = 0
  for (const raw of pages) {
    const meta = raw?._meta || {}
    const d = unwrapToolData(raw)
    if ((meta.startDate && meta.startDate !== expectDate) || (meta.endDate && meta.endDate !== expectDate)) {
      errors.push(`${tag}：区间 ${meta.startDate}~${meta.endDate}，应为单日 ${expectDate}`)
    }
    if (meta.storeCode && meta.storeCode !== storeCode) errors.push(`${tag}：文件里是店铺 ${meta.storeCode}`)
    total = meta.pagination?.total ?? d.total ?? total
    for (const r of d.rows || []) {
      rows++
      if (r.storeCode && r.storeCode !== storeCode) errors.push(`${tag}：行里出现店铺 ${r.storeCode}`)
      const key = factKey(storeCode, r.advertisedAsin || r.asin)
      const prev = items.get(key) || Object.fromEntries(AD_FIELDS.map((f) => [f, 0]))
      prev.adImpressions += num(r.impressions)
      prev.adClicks += num(r.clicks)
      prev.adCost = round2(prev.adCost + num(r.cost))
      prev.adSales = round2(prev.adSales + num(r.sales))
      prev.adPurchases += num(r.purchases)
      prev.adUnits += num(r.unitsSold)
      prev.totalUnits = num(r.totalUnits)
      items.set(key, prev)
    }
  }
  if (total != null && rows !== num(total)) errors.push(`${tag}：行数 ${rows} ≠ 接口 total ${total}，没翻完页`)
  return { items, errors }
}

/** get_asin_returns_and_refunds 单日 → { items: Map } */
export function parseReturnsDay(raw, expectDate) {
  const d = unwrapToolData(raw)
  const errors = []
  const tag = `退货退款 ${expectDate}`
  if (d.startDate !== expectDate || d.endDate !== expectDate) {
    errors.push(`${tag}：区间 ${d.startDate}~${d.endDate}，应为单日 ${expectDate}`)
  }
  if (d.truncated) errors.push(`${tag}：truncated=true，加大 limit 重拉`)
  const items = new Map()
  for (const store of d.stores || []) {
    for (const it of store.items || []) {
      items.set(factKey(store.storeCode, it.asin), {
        salesUnits: num(it.salesUnits),
        returnUnits: num(it.returnUnits),
        sellableReturns: num(it.sellableUnits),
        refundUnits: num(it.refundUnits),
        refundAmount: round2(num(it.refundAmount)),
        refundNet: round2(num(it.refundNetAmount)),
        replacementUnits: num(it.replacementUnits),
      })
    }
  }
  return { items, errors }
}

/**
 * 两个工具互相印证：广告行的 totalUnits、退货接口的 salesUnits 都要等于同一天销售接口的销量。
 * 抄错或拿错日期会在这里被拦下。
 */
export function crossCheckDay(date, sales, ads, returns) {
  const errors = []
  const unitsOf = (key) => sales?.items.get(key)?.units ?? 0
  if (sales) {
    for (const [key, a] of ads?.items || []) {
      if (num(a.totalUnits) !== unitsOf(key)) errors.push(`广告 ${date} ${key}：totalUnits ${a.totalUnits} ≠ 当天销量 ${unitsOf(key)}`)
    }
    for (const [key, r] of returns?.items || []) {
      if (r.salesUnits !== unitsOf(key)) errors.push(`退货退款 ${date} ${key}：salesUnits ${r.salesUnits} ≠ 当天销量 ${unitsOf(key)}`)
    }
  }
  return errors
}

/* ======================= 合并进逐日文件 ======================= */

/**
 * 把一天的新数据合并进已有的逐日文件（没有就新建）。
 * 每类数据整类替换：传了 sales 就清掉旧的销量字段再写；广告按店铺替换；退货退款整类替换。
 */
export function mergeDayFacts(existing, { date, pulledOn, salesThrough, sales, adsByStore, returns }) {
  const day = existing
    ? { ...existing, items: Object.fromEntries(Object.entries(existing.items || {}).map(([k, v]) => [k, { ...v }])) }
    : { date, sales: null, ads: {}, returns: null, items: {} }
  day.date = date
  day.ads = { ...(day.ads || {}) }
  const itemOf = (key) => (day.items[key] ||= emptyItem())

  if (sales) {
    for (const it of Object.values(day.items)) for (const f of SALES_FIELDS) it[f] = 0
    for (const [key, s] of sales.items) {
      const it = itemOf(key)
      for (const f of SALES_FIELDS) it[f] = s[f]
      if (s.name) it.name = s.name
      if (s.sku) it.sku = s.sku
    }
    day.sales = { pulledOn, salesThrough, settled: isSettled(date, salesThrough), stores: sales.stores }
  }
  for (const [store, ads] of Object.entries(adsByStore || {})) {
    for (const [key, it] of Object.entries(day.items)) {
      if (key.startsWith(`${store}::`)) for (const f of AD_FIELDS) it[f] = 0
    }
    for (const [key, a] of ads.items) {
      const it = itemOf(key)
      for (const f of AD_FIELDS) it[f] = a[f]
    }
    day.ads[store] = { pulledOn }
  }
  if (returns) {
    for (const it of Object.values(day.items)) for (const f of RETURN_FIELDS) it[f] = 0
    for (const [key, r] of returns.items) {
      const it = itemOf(key)
      for (const f of RETURN_FIELDS) it[f] = r[f]
    }
    day.returns = { pulledOn }
  }
  // 全为 0 的行删掉，文件保持小
  for (const [key, it] of Object.entries(day.items)) {
    if (FACT_FIELDS.every((f) => !num(it[f]))) delete day.items[key]
  }
  day.items = Object.fromEntries(Object.entries(day.items).sort(([a], [b]) => (a < b ? -1 : 1)))
  return day
}

/* ======================= 区间汇总 ======================= */

/** 列出 from~to（含）的每一天 */
export function dateRange(from, to) {
  const out = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

/** 区间内逐日数据相加 → Map(key → 合计)；missing 列出没有数据的日子 */
export function sumFacts(daysByDate, from, to) {
  const totals = new Map()
  const missing = []
  for (const date of dateRange(from, to)) {
    const day = daysByDate.get(date)
    if (!day?.sales) {
      missing.push(date)
      if (!day) continue
    }
    for (const [key, it] of Object.entries(day.items || {})) {
      const t = totals.get(key) || { ...emptyItem(), name: '' }
      for (const f of FACT_FIELDS) t[f] = round2(t[f] + num(it[f]))
      if (it.name) t.name = it.name
      totals.set(key, t)
    }
  }
  return { totals, missing }
}

/* ======================= 估算利润 ======================= */

/**
 * 每个「店铺::ASIN」的历史成交均价：已收敛日子的销售额 / 销量（只取最近 30 天里有金额的日子）。
 * 给 Pending（金额记 0）的销量补金额时，成本表里没有 listing 最新售价才退回用它。算不出返回空。
 */
export function referencePrices(days) {
  const sorted = [...days].filter((d) => d?.sales).sort((a, b) => (a.date < b.date ? -1 : 1))
  const latest = sorted.at(-1)?.sales?.salesThrough || sorted.at(-1)?.date
  if (!latest) return new Map()
  const since = addDays(latest, -29)
  const acc = new Map()
  for (const day of sorted) {
    if (day.date < since || !day.sales.settled) continue
    for (const [key, it] of Object.entries(day.items || {})) {
      if (!(num(it.units) > 0) || !(num(it.amount) > 0)) continue
      const a = acc.get(key) || { units: 0, amount: 0 }
      a.units += num(it.units)
      a.amount += num(it.amount)
      acc.set(key, a)
    }
  }
  return new Map([...acc].map(([k, a]) => [k, round2(a.amount / a.units)]))
}

/**
 * 区间估算利润（领星「订单利润」口径，按下单日）：
 *   预估销售额 = 已收敛日用实际金额；未收敛日 = max(已回填金额, 销量 × 参考单价)
 *   参考单价 = listing 最新售价（costs 的 price，每天导入时刷新）；没有才用近 30 天已收敛均价
 *   毛利润 = 预估销售额 − 佣金(默认 15%，条目可覆盖) − FBA 配送费 + 退款净额 − 广告花费
 *            − 采购成本 − Vine 赠品成本
 *   采购成本 = 采购单价 × (销量 − 可再售退货)
 *   Vine 赠品成本 = Vine 件数 × (采购单价 + FBA 费)
 *   国际运费（头程）不扣，见 DEDUCT_FIRST_LEG；firstLeg 字段恒为 0
 *   不含：仓储费、促销折扣、推广费、入库配置费（MCP 没有）
 * costs：costs.json 的 items（key → { unitCostCny, firstLegCny, fbaPeak, fbaOffPeak, price }）
 *   可选的 ERP 实扣校准值优先：fbaPeakActual / fbaOffPeakActual（单件 FBA 费）、commissionRate（佣金率）
 * 返回 Map(key → 行)，行里 flags 列出算不准的原因。
 */
export function estimateProfit({ days, from, to, costs = {}, refPrices }) {
  const byDate = new Map(days.map((d) => [d.date, d]))
  const refs = refPrices || referencePrices(days)
  const rows = new Map()
  const missingDays = []
  for (const date of dateRange(from, to)) {
    const day = byDate.get(date)
    if (!day?.sales) missingDays.push(date)
    if (!day) continue
    const settled = !!day.sales?.settled
    const peak = isPeakDate(date)
    for (const [key, it] of Object.entries(day.items || {})) {
      const c = costs[key] || null
      const r = rows.get(key) || {
        key,
        name: '',
        units: 0,
        vine: 0,
        amount: 0,
        revenue: 0,
        filled: 0,
        commission: 0,
        fba: 0,
        refundNet: 0,
        refundUnits: 0,
        returnUnits: 0,
        sellableReturns: 0,
        adCost: 0,
        adSales: 0,
        adUnits: 0,
        orders: 0,
        adOrders: 0,
        purchase: 0,
        firstLeg: 0,
        vineCost: 0,
        flags: new Set(),
      }
      if (it.name) r.name = it.name
      const units = num(it.units)
      const amount = num(it.amount)
      let revenue = amount
      if (!settled && units > 0) {
        const ref = num(c?.price) || refs.get(key)
        if (ref > 0) revenue = Math.max(amount, round2(units * ref))
        else if (amount === 0) r.flags.add('Pending 无参考价')
      }
      const fbaUnit = c ? num(peak ? (c.fbaPeakActual ?? c.fbaPeak) : (c.fbaOffPeakActual ?? c.fbaOffPeak)) : 0
      const commissionRate = c?.commissionRate != null ? num(c.commissionRate) : COMMISSION_RATE
      const unitCost = c && c.unitCostCny != null ? num(c.unitCostCny) / RATE_CNY : 0
      const unitFirstLeg = DEDUCT_FIRST_LEG && c && c.firstLegCny != null ? num(c.firstLegCny) / RATE_CNY : 0
      const vine = num(it.vine)
      const sellable = num(it.sellableReturns)
      if ((units || vine) && !c) r.flags.add('缺成本')
      else if ((units || vine) && c?.unitCostCny == null) r.flags.add('缺采购成本')
      if ((units || vine) && c && !fbaUnit) r.flags.add('缺FBA费')

      r.units += units
      r.vine += vine
      r.amount += amount
      r.revenue += revenue
      r.filled += revenue - amount
      r.commission += revenue * commissionRate
      r.fba += fbaUnit * units
      r.refundNet += num(it.refundNet)
      r.refundUnits += num(it.refundUnits)
      r.returnUnits += num(it.returnUnits)
      r.sellableReturns += sellable
      r.adCost += num(it.adCost)
      r.adSales += num(it.adSales)
      r.adUnits += num(it.adUnits)
      r.orders += num(it.orders)
      r.adOrders += num(it.adPurchases)
      r.purchase += unitCost * (units - sellable)
      r.firstLeg += unitFirstLeg * units
      r.vineCost += vine * (unitCost + unitFirstLeg + fbaUnit)
      rows.set(key, r)
    }
  }
  for (const r of rows.values()) {
    for (const f of ['amount', 'revenue', 'filled', 'commission', 'fba', 'refundNet', 'adCost', 'adSales', 'purchase', 'firstLeg', 'vineCost']) {
      r[f] = round2(r[f])
    }
    r.profit = round2(r.revenue - r.commission - r.fba + r.refundNet - r.adCost - r.purchase - r.firstLeg - r.vineCost)
    // 自然单 = 总订单 - 广告订单；广告归因会把关联 ASIN 的成交也算进来，偶尔大于总订单，按 0 算
    r.organicOrders = Math.max(0, r.orders - r.adOrders)
    r.margin = r.revenue > 0 ? round2((r.profit / r.revenue) * 100) : null
    r.roi = r.purchase > 0 ? round2(r.profit / r.purchase) : null
    r.adRate = r.revenue > 0 ? round2((r.adCost / r.revenue) * 100) : null
    r.refundRate = r.units > 0 ? round2((r.refundUnits / r.units) * 100) : null
    r.returnRate = r.units > 0 ? round2((r.returnUnits / r.units) * 100) : null
    r.flags = [...r.flags]
  }
  return { rows, missingDays }
}

/** 一组估算行加总成合计行 */
export function sumProfitRows(rows) {
  const t = { units: 0, vine: 0, amount: 0, revenue: 0, filled: 0, commission: 0, fba: 0, refundNet: 0, refundUnits: 0, returnUnits: 0, adCost: 0, adSales: 0, purchase: 0, firstLeg: 0, vineCost: 0, profit: 0 }
  for (const r of rows) for (const f of Object.keys(t)) t[f] += num(r[f])
  for (const f of Object.keys(t)) t[f] = round2(t[f])
  t.margin = t.revenue > 0 ? round2((t.profit / t.revenue) * 100) : null
  t.roi = t.purchase > 0 ? round2(t.profit / t.purchase) : null
  t.adRate = t.revenue > 0 ? round2((t.adCost / t.revenue) * 100) : null
  t.refundRate = t.units > 0 ? round2((t.refundUnits / t.units) * 100) : null
  return t
}

/* ======================= 周快照（与 ERP 周表同格式） ======================= */

/** 周日开始；1 周 = 含 1 月 1 日的那一周（与领星周次一致：2026-11-29 起为 49 周） */
export function weekIdOf(sunday) {
  const sat = addDays(sunday, 6)
  const y = sat.slice(0, 4)
  const jan1 = new Date(`${y}-01-01T00:00:00Z`)
  const first = addDays(`${y}-01-01`, -jan1.getUTCDay())
  const diff = (Date.parse(`${sunday}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86400e3
  return `${diff / 7 + 1}周`
}

/** 某日所在周的周日 */
export function weekStartOf(date) {
  const d = new Date(`${date}T00:00:00Z`)
  return addDays(date, -d.getUTCDay())
}

const pctText = (v) => (v == null ? '' : `${v.toFixed(2)}%`)
const neg = (v) => (num(v) ? (-Math.abs(num(v))).toFixed(2) : '0.00')
/** 成本列：支出记负、冲回（可售退货多于销量时采购成本为负）记正，跟毛利润对得上 */
const costCell = (v) => (num(v) ? (-num(v)).toFixed(2) : '0.00')

/**
 * 用估算利润拼一份与 ERP 周表同列的周快照，周利润 tab、8 周趋势、静态补货都直接能读。
 * shopNameOf(code) → 店铺全称；products：Map(key → 主数据产品)，用来取品名 / 父 ASIN。
 */
export function buildWeekSnapshot({ weekId, columns, estimate, shopNameOf, countryOf, products, notes = {} }) {
  const col = Object.fromEntries(columns.map((c, i) => [c, i]))
  const rows = []
  for (const r of estimate.rows.values()) {
    if (!r.units && !r.vine && !r.adCost && !r.refundNet && !r.sellableReturns && !r.purchase && !r.profit) continue
    const [code, asin] = r.key.split('::')
    const p = products.get(r.key) || {}
    const values = Array(columns.length).fill('')
    const set = (name, v) => {
      if (col[name] != null) values[col[name]] = typeof v === 'number' ? String(v) : v
    }
    const units = r.units
    const cost = r.purchase
    set('ASIN', asin)
    set('父ASIN', p.parentAsin || asin)
    set('店铺', shopNameOf(code))
    set('国家', countryOf(code))
    set('品名', p.name || r.name)
    set('SKU', p.sku || '')
    set('币种', 'USD')
    set('毛利润', r.profit.toFixed(2))
    set('毛利率', pctText(r.margin))
    set('平均毛利润', units ? (r.profit / units).toFixed(2) : '0.00')
    set('净毛利率', pctText(r.margin))
    set('销量', units)
    set('平均日销', Math.round(units / 7))
    set('补换货量', 0)
    set('多渠道销量', 0)
    set('广告销售额', r.adSales.toFixed(2))
    set('广告销量', r.adUnits)
    set('销售额', r.revenue.toFixed(2))
    set('含税销售额', r.revenue.toFixed(2))
    set('净销售额', r.revenue.toFixed(2))
    set('平均售价', units ? (r.revenue / units).toFixed(2) : '0.00')
    set('退款金额', r.refundNet ? r.refundNet.toFixed(2) : '0.00')
    set('退货量', r.returnUnits)
    set('退款量', r.refundUnits)
    set('退货率', pctText(r.returnRate))
    set('退款率', pctText(r.refundRate))
    set('平台费', neg(r.commission))
    set('平台费占比', pctText(r.revenue ? -(r.commission / r.revenue) * 100 : null))
    set('FBA发货费', neg(r.fba))
    set('FBA发货费占比', pctText(r.revenue ? -(r.fba / r.revenue) * 100 : null))
    set('广告花费', neg(r.adCost))
    set('广告费率', pctText(r.adRate))
    set('采购成本', costCell(cost))
    set('采购均价', units - r.sellableReturns > 0 ? (cost / (units - r.sellableReturns)).toFixed(2) : '0.00')
    set('头程成本', neg(r.firstLeg))
    set('头程均价', units ? (r.firstLeg / units).toFixed(2) : '0.00')
    set('其他成本', neg(r.vineCost))
    set('合计成本', costCell(cost + r.firstLeg + r.vineCost))
    for (const name of ['买家运费', '促销折扣', '其它收入', 'FBA库存赔偿', '其他订单费用', '总仓储费', '推广费', '调整费', '平台其他费', '入库配置费(原合仓费)', '站外推广费']) {
      set(name, '0.00')
    }
    rows.push({ asin, values })
  }
  rows.sort((a, b) => num(b.values[col['销量']]) - num(a.values[col['销量']]))
  rows.forEach((r, i) => (r._rowIndex = i))
  return {
    id: weekId,
    filename: '',
    source: 'mcp',
    listingFiles: [],
    columns,
    rows,
    notes,
  }
}
