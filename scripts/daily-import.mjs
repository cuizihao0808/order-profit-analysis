#!/usr/bin/env node
/**
 * 把每天从 MCP 拉到的原始数据写进项目（规则见 README「每日 MCP 数据」）。
 *
 *   node scripts/daily-import.mjs [.daily-raw/2026-12-04] [--dry-run]
 *
 * 1. 校验：每店明细合计 = 店铺合计；广告接口的 30 天总销量/销售额、退货接口的 30 天销量与销售接口逐个 ASIN 对得上
 * 2. 只处理产品分类=正常/新品 + 主数据里没有的新 ASIN；放弃的不碰
 * 3. 写回 src/data/products/shop-x.json 的销量 / 库存 / 广告字段，人工字段不动
 * 4. 新 ASIN 加进主数据（分类=新品），最新一周快照里没有的行补上，页面才看得到
 * 5. 当天快照存到 src/data/daily/{拉取日期}.json
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  buildDailySnapshot,
  checkAdsAgainstSales,
  checkReturnsAgainstSales,
  checkSalesTotals,
  indexAds,
  indexReturns,
  OBSOLETE_RATE_KEYS,
  indexListings,
  indexSales,
  pickDailyScope,
  unwrapToolData,
} from '../src/lib/dailySnapshot.js'

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..')
const DATA = join(ROOT, 'src/data')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const rawArg = args.find((a) => !a.startsWith('--'))
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10) // 北京日期
const rawDir = resolve(ROOT, rawArg || `.daily-raw/${today}`)
const pulledOn = basename(rawDir)

const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf-8')) : fallback)
function writeJson(p, data) {
  mkdirSync(dirname(p), { recursive: true })
  const tmp = `${p}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
  renameSync(tmp, p)
}
function fail(lines) {
  console.error('✗ 校验没通过，什么都没写：')
  for (const l of lines) console.error('  - ' + l)
  process.exit(1)
}

/* ---------- 读原始数据 ---------- */
if (!existsSync(rawDir)) fail([`找不到原始数据目录 ${rawDir}`])
const sales7 = readJson(join(rawDir, 'sales7.json'))
const sales30 = readJson(join(rawDir, 'sales30.json'))
const ads = readJson(join(rawDir, 'ads.json'))
const ads7 = readJson(join(rawDir, 'ads7.json'))
const sales1 = readJson(join(rawDir, 'sales1.json'))
const ads1 = readJson(join(rawDir, 'ads1.json'))
const returns = readJson(join(rawDir, 'returns.json'))
const returns30 = readJson(join(rawDir, 'returns30.json'))
const listingFiles = readdirSync(rawDir).filter((f) => /^listings-.*\.json$/.test(f)).sort()
const listingPages = listingFiles.map((f) => readJson(join(rawDir, f)))
const missing = [
  !sales7 && 'sales7.json',
  !sales30 && 'sales30.json',
  !ads && 'ads.json',
  !ads7 && 'ads7.json',
  !sales1 && 'sales1.json',
  !ads1 && 'ads1.json',
  !returns && 'returns.json',
  !returns30 && 'returns30.json',
  !listingFiles.length && 'listings-*.json',
].filter(Boolean)
if (missing.length) fail([`缺文件：${missing.join('、')}`])

/* ---------- 校验 ---------- */
const sales7Index = indexSales(sales7)
const sales30Index = indexSales(sales30)
const listingIndex = indexListings(listingPages)
const adsIndex = indexAds(ads)
const ads7Index = indexAds(ads7)
const sales1Index = indexSales(sales1)
const ads1Index = indexAds(ads1)
const returnsIndex = indexReturns(returns)
const returns30Index = indexReturns(returns30)
const errors = [
  ...checkSalesTotals(sales7, '近7天'),
  ...checkSalesTotals(sales30, '近30天'),
  ...checkAdsAgainstSales(adsIndex, sales30Index),
  ...checkAdsAgainstSales(ads7Index, sales7Index, { label: '7天广告', days: 7, checkAmount: false }),
  ...checkReturnsAgainstSales(returns, returnsIndex, sales7Index),
  ...checkReturnsAgainstSales(returns30, returns30Index, sales30Index, 30),
  ...checkSalesTotals(sales1, '昨日'),
  ...checkAdsAgainstSales(ads1Index, sales1Index, { label: '昨日广告', days: 1, checkAmount: false }),
]
for (const [label, w] of [
  ['昨日销量', sales1],
  ['昨日广告', ads1],
]) {
  if (w.startDate !== sales7.endDate || w.endDate !== sales7.endDate) {
    errors.push(`${label}区间 ${w.startDate}~${w.endDate} 应该只有 PT 昨天 ${sales7.endDate}`)
  }
}
for (const [key, s1] of sales1Index) {
  const s7 = sales7Index.get(key)
  if (!s7 || s1.units > s7.units) errors.push(`${key}：昨日销量 ${s1.units} 大于前7天 ${s7?.units ?? 0}`)
}
for (const [label, w] of [
  ['退货', unwrapToolData(returns)],
  ['7天广告', ads7],
]) {
  if (w.startDate !== sales7.startDate || w.endDate !== sales7.endDate) {
    errors.push(`${label}区间 ${w.startDate}~${w.endDate} ≠ 近7天 ${sales7.startDate}~${sales7.endDate}`)
  }
}
const r30 = unwrapToolData(returns30)
if (r30.startDate !== sales30.startDate || r30.endDate !== sales30.endDate) {
  errors.push(`30天退货区间 ${r30.startDate}~${r30.endDate} ≠ 近30天 ${sales30.startDate}~${sales30.endDate}`)
}
if (sales7.endDate !== sales30.endDate) errors.push(`近7天截止 ${sales7.endDate} ≠ 近30天截止 ${sales30.endDate}`)
for (const [key, s7] of sales7Index) {
  const s30 = sales30Index.get(key)
  if (!s30 || s7.units > s30.units) errors.push(`${key}：近7天销量 ${s7.units} 大于近30天 ${s30?.units ?? 0}`)
}
for (const [label, a] of [
  ['广告', ads],
  ['7天广告', ads7],
  ['昨日广告', ads1],
]) {
  for (const [code, total] of Object.entries(a.totals || {})) {
    const n = a.rows.filter((r) => r[0] === code).length
    if (n !== total) errors.push(`${label} ${code}：行数 ${n} ≠ 接口 total ${total}，可能没翻完页`)
  }
}
const listingTotals = new Map()
for (const page of listingPages) {
  const d = unwrapToolData(page)
  for (const [code, info] of Object.entries(d.pages || {})) listingTotals.set(code, info.total)
  const code = d.rows?.[0]?.storeCode
  if (code && d.total != null) listingTotals.set(code, d.total)
}
if (errors.length) fail(errors)

/* ---------- 主数据 ---------- */
const shops = readJson(join(DATA, 'shops.json'), [])
const shopByCode = new Map(shops.map((s) => [String(s.name).split('-')[0].trim(), s]))
const productsByShop = new Map(shops.map((s) => [s.id, readJson(join(DATA, 'products', `${s.id}.json`), [])]))
const allProducts = []
for (const s of shops) {
  const code = String(s.name).split('-')[0].trim()
  for (const p of productsByShop.get(s.id)) allProducts.push({ ...p, shopCode: code })
}

const scope = pickDailyScope({ products: allProducts, sales30Index, listingIndex })
const snapshot = buildDailySnapshot({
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
  ads7Index,
  sales1Index,
  ads1Index,
  returnsIndex,
  returns30Index,
})
const warnings = []
for (const it of snapshot.items) {
  if (!shopByCode.has(it.shopCode)) warnings.push(`${it.shopCode}::${it.asin}：shops.json 里没有店铺 ${it.shopCode}，跳过`)
  else if (!it.hasInventory) warnings.push(`${it.shopCode}::${it.asin}：list_listings 里没找到，库存沿用旧值`)
}

/* ---------- 写回 ---------- */
const weeks = readJson(join(DATA, 'weeks.json'), [])
const latestWeek = weeks[0]
const weekPath = latestWeek ? join(DATA, 'weeks', `${latestWeek.id}.json`) : ''
const week = weekPath ? readJson(weekPath, null) : null
const col = Object.fromEntries((week?.columns || []).map((c, i) => [c, i]))
const weekKeys = new Set(
  (week?.rows || []).map((r) => `${String(r.values?.[col['店铺']] ?? '').trim()}::${String(r.asin || '').trim()}`),
)

let patched = 0
const added = []
const appended = []
for (const it of snapshot.items) {
  const shop = shopByCode.get(it.shopCode)
  if (!shop) continue
  const list = productsByShop.get(shop.id)
  let product = list.find((p) => p.asin === it.asin)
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
      firstSeenWeek: latestWeek?.id || '',
      lastSeenWeek: latestWeek?.id || '',
    }
    list.push(product)
    added.push(`${it.shopCode} ${it.asin}（${it.name || '无品名'}）`)
  }
  for (const k of OBSOLETE_RATE_KEYS) delete product[k]
  Object.assign(product, it.fields)
  patched++

  if (week && !weekKeys.has(`${shop.name}::${it.asin}`)) {
    const values = Array(week.columns.length).fill('')
    const set = (name, v) => col[name] != null && (values[col[name]] = v)
    set('ASIN', it.asin)
    set('父ASIN', product.parentAsin || it.asin)
    set('店铺', shop.name)
    set('国家', shop.country || '')
    set('品名', product.name || it.name)
    if (it.isNew) set('分类', '新品')
    week.rows.push({ asin: it.asin, values })
    weekKeys.add(`${shop.name}::${it.asin}`)
    appended.push(`${it.shopCode} ${it.asin}`)
  }
}

console.log(`拉取日 ${pulledOn}，销售截至 PT ${snapshot.salesThrough}（${snapshot.unsettledFrom} 起金额未收敛）`)
console.log(`范围：${snapshot.items.length} 个 ASIN（正常/新品 + 新 ASIN），写回 ${patched} 个`)
console.log(`新 ASIN ${added.length} 个${added.length ? '：\n  ' + added.join('\n  ') : ''}`)
console.log(`补进 ${latestWeek?.id || '最新周'} 快照 ${appended.length} 行`)
if (warnings.length) console.log(`提醒 ${warnings.length} 条：\n  ${warnings.join('\n  ')}`)

if (dryRun) {
  console.log('--dry-run：没有写任何文件')
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
cpSync(DATA, join(ROOT, '.opa-backups', `${stamp}-daily-${pulledOn}`), { recursive: true })
for (const [shopId, list] of productsByShop) writeJson(join(DATA, 'products', `${shopId}.json`), list)
if (week && appended.length) writeJson(weekPath, week)
writeJson(join(DATA, 'daily', `${pulledOn}.json`), snapshot)
console.log(`✓ 已写入 src/data/daily/${pulledOn}.json 和产品主数据（改前备份在 .opa-backups/）`)
