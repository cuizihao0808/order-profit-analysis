#!/usr/bin/env node
/**
 * 每日数据导入（取代 daily-import.mjs）。规则见 README「每日 MCP 数据」和 docs/grok-daily-prompt.md。
 *
 *   node scripts/daily-facts.mjs .daily-raw/2026-12-08 [--dry-run]
 *
 * 原始数据目录里是 MCP 工具原样返回的 JSON：
 *   sales-{d}.json、ads-{店}-{d}-p{页}.json、returns-{d}.json、listings-{店}-p{页}.json（listings 可选）
 *
 * 1. 校验：单日区间、明细合计 = 店铺合计、广告翻完页、广告 / 退货接口的销量与销售接口逐个 ASIN 对上
 * 2. 合并进 src/data/daily-facts/{d}.json（每类数据整类替换）
 * 3. 有 listings 时：用逐日数据算前 7 / 30 天、昨日字段写回产品主数据，当天快照写 src/data/daily/{拉取日}.json
 * 4. 49 周（2026-11-29）起，7 天都有数据的完整周，生成与 ERP 同格式的周快照 weeks/{N周}.json
 * 任何一道校验没过就什么都不写，退出码 1。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildDailySnapshot, indexListings, listingParentFix, OBSOLETE_RATE_KEYS, pickDailyScope } from '../src/lib/dailySnapshot.js'
import {
  addDays,
  buildWeekSnapshot,
  crossCheckDay,
  dateRange,
  estimateProfit,
  factKey,
  mergeDayFacts,
  parseAdsDay,
  parseReturnsDay,
  parseSalesDay,
  sumFacts,
  weekIdOf,
  weekStartOf,
} from '../src/lib/dailyFacts.js'
import { WEEK_COLUMNS, MCP_WEEK_START } from '../src/lib/weekColumns.js'

// fileURLToPath：仓库路径带空格 / 中文时 URL.pathname 还是百分号编码
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DATA = join(ROOT, 'src/data')
const FACTS_DIR = join(DATA, 'daily-facts')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const rawArg = args.find((a) => !a.startsWith('--'))
const todayBj = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
const rawDir = resolve(ROOT, rawArg || `.daily-raw/${todayBj}`)
const pulledOn = basename(rawDir)

const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf-8')) : fallback)
function writeJson(p, data) {
  mkdirSync(dirname(p), { recursive: true })
  const tmp = `${p}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
  renameSync(tmp, p)
}
function fail(lines) {
  console.error('ERROR 校验没通过，什么都没写：')
  for (const l of lines) console.error('  - ' + l)
  process.exit(1)
}

/* ---------- 读原始数据 ---------- */
if (!existsSync(rawDir)) fail([`找不到原始数据目录 ${rawDir}`])
const files = readdirSync(rawDir).filter((f) => f.endsWith('.json')).sort()
const errors = []
const salesByDate = new Map()
const adsByDate = new Map() // date → { store → parsed }
const returnsByDate = new Map()
const adPages = new Map() // `${store}|${date}` → [raw]
const listingPages = []
let salesThrough = ''

for (const f of files) {
  const raw = readJson(join(rawDir, f))
  let m
  if ((m = f.match(/^sales-(\d{4}-\d{2}-\d{2})\.json$/))) {
    const s = parseSalesDay(raw, m[1])
    errors.push(...s.errors)
    salesByDate.set(m[1], s)
    if (s.salesDataThrough > salesThrough) salesThrough = s.salesDataThrough
  } else if ((m = f.match(/^ads-([A-Z]+)-(\d{4}-\d{2}-\d{2})-p\d+\.json$/))) {
    const k = `${m[1]}|${m[2]}`
    adPages.set(k, [...(adPages.get(k) || []), raw])
  } else if ((m = f.match(/^returns-(\d{4}-\d{2}-\d{2})\.json$/))) {
    const r = parseReturnsDay(raw, m[1])
    errors.push(...r.errors)
    returnsByDate.set(m[1], r)
  } else if (/^listings-.*\.json$/.test(f)) {
    listingPages.push(raw)
  } else {
    errors.push(`不认识的文件 ${f}（文件名格式见 docs/grok-daily-prompt.md）`)
  }
}
for (const [k, pages] of adPages) {
  const [store, date] = k.split('|')
  const a = parseAdsDay(pages, store, date)
  errors.push(...a.errors)
  if (!adsByDate.has(date)) adsByDate.set(date, {})
  adsByDate.get(date)[store] = a
}
if (!salesByDate.size && !adsByDate.size && !returnsByDate.size) fail(['目录里没有 sales- / ads- / returns- 文件'])
if (!salesThrough) {
  // 只补广告 / 退货时，用已有逐日数据里最新的 salesThrough（只读 YYYY-MM-DD.json，.DS_Store 之类跳过）
  for (const f of existsSync(FACTS_DIR) ? readdirSync(FACTS_DIR).filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x)) : []) {
    const d = readJson(join(FACTS_DIR, f), null)
    if (d?.sales?.salesThrough > salesThrough) salesThrough = d.sales.salesThrough
  }
}

/* ---------- 交叉校验 + 合并 ---------- */
const allDates = [...new Set([...salesByDate.keys(), ...adsByDate.keys(), ...returnsByDate.keys()])].sort()
const existingDays = new Map()
for (const date of allDates) existingDays.set(date, readJson(join(FACTS_DIR, `${date}.json`), null))
const mergedDays = new Map()
for (const date of allDates) {
  if (salesThrough && date > salesThrough) errors.push(`${date} 晚于数据截止日 ${salesThrough}`)
  const existing = existingDays.get(date)
  const sales = salesByDate.get(date) || null
  // 没有新销量时，用已存的销量做交叉校验
  const salesForCheck =
    sales ||
    (existing?.sales
      ? { items: new Map(Object.entries(existing.items).map(([k, v]) => [k, { units: v.units }])) }
      : null)
  const ads = adsByDate.get(date) || {}
  for (const a of Object.values(ads)) errors.push(...crossCheckDay(date, salesForCheck, a, null))
  errors.push(...crossCheckDay(date, salesForCheck, null, returnsByDate.get(date)))
  mergedDays.set(
    date,
    mergeDayFacts(existing, {
      date,
      pulledOn,
      salesThrough,
      sales,
      adsByStore: ads,
      returns: returnsByDate.get(date) || null,
    }),
  )
}
if (errors.length) fail(errors)

/* ---------- 全部逐日数据（含本次合并） ---------- */
const daysByDate = new Map()
for (const f of existsSync(FACTS_DIR) ? readdirSync(FACTS_DIR).filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x)) : []) {
  const d = readJson(join(FACTS_DIR, f), null)
  if (d) daysByDate.set(d.date, d)
}
for (const [date, d] of mergedDays) daysByDate.set(date, d)
const latestSalesDate = [...daysByDate.values()].filter((d) => d.sales).map((d) => d.date).sort().at(-1) || ''

/* ---------- 主数据 / 成本表 ---------- */
const shops = readJson(join(DATA, 'shops.json'), [])
const codeOf = (s) => String(s.name).split('-')[0].trim()
const shopByCode = new Map(shops.map((s) => [codeOf(s), s]))
const productsByShop = new Map(shops.map((s) => [s.id, readJson(join(DATA, 'products', `${s.id}.json`), [])]))
const productByKey = new Map()
const allProducts = []
for (const s of shops) {
  for (const p of productsByShop.get(s.id)) {
    allProducts.push({ ...p, shopCode: codeOf(s) })
    productByKey.set(factKey(codeOf(s), p.asin), p)
  }
}
const costsPath = join(DATA, 'costs.json')
const costs = readJson(costsPath, { items: {} })

const summary = []
const warnings = []
let snapshot = null
const priceOf = new Map() // 店铺::ASIN → listing 最新售价
const added = []
const parentFixes = []

/* ---------- 3. 主表窗口字段（需要 listings） ---------- */
if (listingPages.length && latestSalesDate) {
  const T = latestSalesDate
  const win = (n) => sumFacts(daysByDate, addDays(T, -(n - 1)), T)
  const w1 = win(1)
  const w7 = win(7)
  const w30 = win(30)
  if (w30.missing.length) warnings.push(`前30天缺 ${w30.missing.length} 天逐日销量：${w30.missing.join('、')}，30 天字段偏小`)
  // listing 最新售价先进成本表（不限今天回写的范围，清货 / 放弃但还在卖的也要）：Pending 补金额优先用它
  for (const page of listingPages) {
    for (const row of page?.data?.rows || page?.rows || []) {
      const k = factKey(row.storeCode, row.asin)
      if (Number(row.price) > 0 && !priceOf.has(k)) priceOf.set(k, Number(row.price))
    }
  }
  for (const [k, price] of priceOf) if (costs.items[k]) costs.items[k].price = price
  // 窗口销售额含 Pending：没收敛的日子按最新售价补（和「区间利润」页同一套 estimateProfit）
  const days = [...daysByDate.values()]
  const salesIdx = (t, n) => {
    const est = estimateProfit({ days, from: addDays(T, -(n - 1)), to: T, costs: costs.items }).rows
    return new Map(
      [...t].map(([k, v]) => [k, { units: v.units, amount: est.get(k)?.revenue ?? v.amount, orders: v.orders, vine: v.vine, name: v.name }]),
    )
  }
  const adIdx = (t) =>
    new Map(
      [...t]
        .filter(([, v]) => v.adCost || v.adImpressions || v.adClicks)
        .map(([k, v]) => [k, { impressions: v.adImpressions, clicks: v.adClicks, cost: v.adCost, sales: v.adSales, purchases: v.adPurchases, unitsSold: v.adUnits }]),
    )
  const retIdx = (t) =>
    new Map(
      [...t]
        .filter(([, v]) => v.returnUnits || v.refundUnits || v.refundAmount)
        .map(([k, v]) => [k, { returnUnits: v.returnUnits, refundUnits: v.refundUnits, refundAmount: v.refundAmount }]),
    )
  const range = (n) => ({ startDate: addDays(T, -(n - 1)), endDate: T, salesDataThrough: T })
  const listingIndex = indexListings(listingPages)
  const sales30Index = salesIdx(w30.totals, 30)
  const scope = pickDailyScope({ products: allProducts, sales30Index, listingIndex })
  snapshot = buildDailySnapshot({
    pulledOn,
    sales7: range(7),
    sales30: range(30),
    ads: range(30),
    ads7: range(7),
    sales1: range(1),
    ads1: range(1),
    returns: range(7),
    returns30: range(30),
    scope,
    sales7Index: salesIdx(w7.totals, 7),
    sales30Index,
    listingIndex,
    adsIndex: adIdx(w30.totals),
    ads7Index: adIdx(w7.totals),
    sales1Index: salesIdx(w1.totals, 1),
    ads1Index: adIdx(w1.totals),
    returnsIndex: retIdx(w7.totals),
    returns30Index: retIdx(w30.totals),
  })
  snapshot.source = 'daily-facts'

  // 今天回写范围里还没有成本条目的（新品），也把售价记上
  for (const it of snapshot.items) {
    const k = factKey(it.shopCode, it.asin)
    const c = (costs.items[k] ||= { name: it.name })
    if (priceOf.has(k)) c.price = priceOf.get(k)
  }

  for (const it of snapshot.items) {
    const shop = shopByCode.get(it.shopCode)
    if (!shop) {
      warnings.push(`${it.shopCode}::${it.asin}：shops.json 里没有店铺 ${it.shopCode}，跳过`)
      continue
    }
    if (!it.hasInventory) warnings.push(`${it.shopCode}::${it.asin}：list_listings 里没找到，库存沿用旧值`)
    const list = productsByShop.get(shop.id)
    let product = list.find((p) => String(p.asin || '').trim() === String(it.asin || '').trim())
    if (!product) {
      product = {
        asin: it.asin,
        parentAsin: it.parentAsin || it.asin,
        fnsku: '',
        name: it.name,
        category: '新品',
        restockCycle: 2,
        localWarehouse: 0,
        orderedQty: 0,
        packingMode: 'mixed',
        firstSeenWeek: '',
        lastSeenWeek: '',
      }
      list.push(product)
      productByKey.set(factKey(it.shopCode, it.asin), product)
      // 新 ASIN 也要进缺成本清单和周快照补空行
      allProducts.push({ ...product, shopCode: it.shopCode })
      added.push(`${it.shopCode} ${it.asin}（${it.name || '无品名'}）`)
    }
    for (const k of OBSOLETE_RATE_KEYS) delete product[k]
    Object.assign(product, it.fields)
    // 拉齐主数据：空着的品名 / 标题按 listing 补（不覆盖人工填的）
    if (!String(product.name || '').trim() && it.name) product.name = it.name
    if (!String(product.productTitle || '').trim() && it.title) product.productTitle = it.title
  }

  // 父体以 listing 为准，不限今天回写的范围（观望、放弃的也算）：挂到别的父体、或在后台拆开
  // （在售 listing 没有父体 → 自己当父体）都跟着改，页面才能按父体正确分组；停售的丢了父体不算拆开
  for (const [key, product] of productByKey) {
    const inv = listingIndex.get(key)
    if (!inv) continue
    const [shopCode, asin] = key.split('::')
    const newParent = listingParentFix(product, { asin, parentAsin: inv.parentAsin, hasInventory: true, active: inv.active })
    if (!newParent) continue
    const note = newParent === asin ? '（已拆开，独立）' : ''
    parentFixes.push(`${shopCode} ${asin}（${product.name || '无品名'}）：父体 ${product.parentAsin || '空'} → ${newParent}${note}`)
    product.parentAsin = newParent
  }
}

/* ---------- 4. 周快照 ---------- */
const weeks = readJson(join(DATA, 'weeks.json'), [])
const weekWrites = []
if (latestSalesDate) {
  const shopNameOf = (code) => shopByCode.get(code)?.name || code
  const countryOf = (code) => shopByCode.get(code)?.country || '美国'
  for (let sun = MCP_WEEK_START; addDays(sun, 6) <= latestSalesDate; sun = addDays(sun, 7)) {
    const sat = addDays(sun, 6)
    if (!dateRange(sun, sat).every((d) => daysByDate.get(d)?.sales)) continue
    // 本次没动到这一周的数据，且已经生成过，就不重写
    const touched = allDates.some((d) => d >= sun && d <= sat) || !!snapshot
    const weekId = weekIdOf(sun)
    const path = join(DATA, 'weeks', `${weekId}.json`)
    const old = readJson(path, null)
    if (old?.source === 'mcp' && !touched) continue
    const est = estimateProfit({ days: [...daysByDate.values()], from: sun, to: sat, costs: costs.items })
    const week = buildWeekSnapshot({
      weekId,
      columns: WEEK_COLUMNS,
      estimate: est,
      shopNameOf,
      countryOf,
      products: productByKey,
      notes: old?.notes || {},
    })
    // 主数据里正常 / 新品但这周没销量的，补空行，页面才看得到
    const keys = new Set(week.rows.map((r) => `${r.values[2]}::${r.asin}`))
    for (const p of allProducts) {
      if (!['正常', '新品'].includes(p.category)) continue
      const name = shopNameOf(p.shopCode)
      if (keys.has(`${name}::${p.asin}`)) continue
      const values = Array(WEEK_COLUMNS.length).fill('')
      values[0] = p.asin
      values[1] = p.parentAsin || p.asin
      values[2] = name
      values[3] = countryOf(p.shopCode)
      values[4] = p.name || ''
      week.rows.push({ asin: p.asin, values, _rowIndex: week.rows.length })
    }
    weekWrites.push({ path, week, meta: { id: weekId, filename: '', source: 'mcp', startDate: sun, endDate: sat, rowCount: week.rows.length, listingFiles: [], importedAt: new Date().toISOString() }, replacedErp: old && old.source !== 'mcp' })
  }
}

/* ---------- 汇总输出 ---------- */
if (latestSalesDate) {
  const day = daysByDate.get(latestSalesDate)
  const est = estimateProfit({ days: [...daysByDate.values()], from: latestSalesDate, to: latestSalesDate, costs: costs.items })
  for (const s of shops) {
    const code = codeOf(s)
    const rows = [...est.rows.values()].filter((r) => r.key.startsWith(`${code}::`))
    const sum = (f) => rows.reduce((a, r) => a + r[f], 0)
    summary.push(`${code} 昨日(${latestSalesDate}) 销量 ${sum('units')}，预估销售额 ${sum('revenue').toFixed(2)}，广告花费 ${sum('adCost').toFixed(2)}`)
  }
  if (!day?.sales) warnings.push(`最新一天 ${latestSalesDate} 没有销量数据`)
}
const missingCost = []
for (const p of allProducts) {
  if (!['正常', '新品'].includes(p.category)) continue
  const c = costs.items[factKey(p.shopCode, p.asin)]
  if (!c || c.unitCostCny == null || !c.fbaPeak) missingCost.push(`${p.shopCode} ${p.asin}（${p.name || ''}）`)
}

console.log(`拉取日 ${pulledOn}，数据截至 PT ${salesThrough}`)
console.log(`合并逐日数据 ${allDates.length} 天：${allDates[0]} ~ ${allDates.at(-1)}`)
for (const l of summary) console.log('  ' + l)
if (snapshot) console.log(`主表：${snapshot.items.length} 个 ASIN 写回前7/30天、昨日、库存字段`)
else console.log('主表：本次没有 listings 文件，主数据不动')
console.log(`周快照：${weekWrites.length ? weekWrites.map((w) => w.meta.id + (w.replacedErp ? '（替换 ERP 导入）' : '')).join('、') : '无'}`)
console.log(`新出现的 ASIN ${added.length} 个${added.length ? '：\n  ' + added.join('\n  ') : '：无'}`)
if (parentFixes.length) console.log(`按 listing 改父体 ${parentFixes.length} 个：\n  ${parentFixes.join('\n  ')}`)
console.log(`缺成本 ASIN ${missingCost.length} 个${missingCost.length ? '：\n  ' + missingCost.join('\n  ') : '：无'}`)
if (warnings.length) console.log(`提醒 ${warnings.length} 条：\n  ${warnings.join('\n  ')}`)

if (dryRun) {
  console.log('--dry-run：没有写任何文件')
  process.exit(0)
}

/* ---------- 写入 ---------- */
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
cpSync(DATA, join(ROOT, '.opa-backups', `${stamp}-facts-${pulledOn}`), { recursive: true })
for (const [date, d] of mergedDays) writeJson(join(FACTS_DIR, `${date}.json`), d)
if (snapshot) {
  for (const [shopId, list] of productsByShop) writeJson(join(DATA, 'products', `${shopId}.json`), list)
  writeJson(join(DATA, 'daily', `${pulledOn}.json`), snapshot)
  writeJson(costsPath, costs)
}
if (weekWrites.length) {
  const metas = weeks.filter((w) => !weekWrites.some((x) => x.meta.id === w.id))
  for (const w of weekWrites) {
    writeJson(w.path, w.week)
    metas.push(w.meta)
  }
  metas.sort((a, b) => (a.startDate < b.startDate ? 1 : -1))
  writeJson(join(DATA, 'weeks.json'), metas)
}
console.log(`✓ 已写入（改前备份在 .opa-backups/${stamp}-facts-${pulledOn}）`)
