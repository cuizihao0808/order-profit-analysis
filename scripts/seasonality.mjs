#!/usr/bin/env node
/**
 * 季节系数：按 ABA 周排名推每个产品的月指数 + 主体热度动量，写 src/data/seasonality.json。
 *
 * 用法：node scripts/seasonality.mjs <原始数据目录> [--dry-run]
 *   原始数据目录里是若干 *.json，每个形如
 *   { "dataAsOf": "2026-12-05", "keywords": { "<词>": { "found": true, "weekly": [["2026-12-05", 466], ...] } } }
 *   （get_aba_rank_trend weeks=60 的结果，只留 reportDate / rank）
 *
 * 口径（2026-12-09 定，每周更新一次）：
 *   1. 搜索量 ≈ 排名^-0.8；某周不在榜就跳过，60 周里在榜不到 26 周的词不用
 *   2. 11~12 月按日用品对照词扣礼品季挤压（对照词排名被礼品词挤低，搜索量其实没掉）；1 月起不扣
 *   3. 去趋势：同比 r = 最近 5 周 ÷ 去年同 5 周，越早的周乘 r^(距今周数/52)，把去年的量拉到今年水平；
 *      r 超出 1/5~5 倍的词（爆款涨退潮）不作季节参考
 *   4. 月指数 = 最近 52 周按月平均，归一到 12 个月均值 1；产品词和主体词各自几何平均，再按 0.6 / 0.4 合成
 *   5. 主体热度动量 = √(主体词近 4 周同比 ÷ 前 4 周同比)，夹在 0.7~1.3：主体在比去年同期更快地变热 / 变冷
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const KEYWORDS_FILE = join(ROOT, 'src/data/seasonality-keywords.json')
const OUT_FILE = join(ROOT, 'src/data/seasonality.json')

const MIN_WEEKS = 26
const TREND_LIMIT = 5
const TREND_CAP = 3
const PRODUCT_WEIGHT = 0.6
const IDX_MIN = 0.4
const IDX_MAX = 3
const MOMENTUM_MIN = 0.7
const MOMENTUM_MAX = 1.3

const DAY = 86400000
const weeksBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / (7 * DAY))
/** 报告日是周六，取周中（周三）的月份 */
const monthOf = (reportDate) => new Date(Date.parse(reportDate) - 3 * DAY).getUTCMonth() + 1
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN)
const geo = (xs) => Math.exp(mean(xs.map(Math.log)))
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const r2 = (x) => Math.round(x * 100) / 100

export function loadRaw(dir) {
  const keywords = {}
  let dataAsOf = ''
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const raw = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    if (raw.dataAsOf > dataAsOf) dataAsOf = raw.dataAsOf
    for (const [kw, v] of Object.entries(raw.keywords || {})) keywords[kw] = v
  }
  return { dataAsOf, keywords }
}

/** 词 → Map(报告日 → 搜索量) */
function volumes(entry) {
  const m = new Map()
  for (const [date, rank] of entry?.weekly || []) if (rank > 0) m.set(date, rank ** -0.8)
  return m
}

/** 对照词：每周相对自身均值的几何平均，只在 11~12 月用 */
export function controlLevels(raw, controlWords) {
  const series = controlWords.map((w) => volumes(raw.keywords[w])).filter((m) => m.size >= MIN_WEEKS)
  const out = new Map()
  if (!series.length) return out
  const means = series.map((m) => mean([...m.values()]))
  const dates = new Set(series.flatMap((m) => [...m.keys()]))
  for (const d of dates) {
    const rel = series.map((m, i) => (m.has(d) ? m.get(d) / means[i] : null)).filter((x) => x != null)
    if (rel.length) out.set(d, geo(rel))
  }
  return out
}

/** 单个词的分析：月指数（去挤压、去趋势）、同比、动量；不能用时 reason 说明原因 */
export function analyzeKeyword(entry, { asOf, control }) {
  const vol = volumes(entry)
  if (!entry?.found) return { usable: false, reason: '不在 ABA 榜' }
  if (vol.size < MIN_WEEKS) return { usable: false, reason: `60 周只在榜 ${vol.size} 周` }
  const adj = new Map()
  for (const [d, v] of vol) {
    const m = monthOf(d)
    const c = (m === 11 || m === 12) && control.has(d) ? control.get(d) : 1
    adj.set(d, v / c)
  }
  const byAge = new Map([...adj].map(([d, v]) => [weeksBetween(d, asOf), v]))
  const avgAges = (from, to) => mean([...byAge].filter(([a]) => a >= from && a <= to).map(([, v]) => v))
  const yoy = avgAges(0, 4) / avgAges(52, 56)
  if (!Number.isFinite(yoy)) return { usable: false, reason: '缺去年同期数据' }
  if (yoy > TREND_LIMIT || yoy < 1 / TREND_LIMIT) return { usable: false, reason: `同比 ×${r2(yoy)}，爆款涨退潮，去年曲线不作参考`, yoy }
  const r = clamp(yoy, 1 / TREND_CAP, TREND_CAP)
  const months = new Map()
  for (const [d, v] of adj) {
    const age = weeksBetween(d, asOf)
    if (age < 0 || age > 51) continue
    const m = monthOf(d)
    if (!months.has(m)) months.set(m, [])
    months.get(m).push(v * r ** (age / 52))
  }
  const monthMean = new Map([...months].map(([m, xs]) => [m, mean(xs)]))
  const overall = mean([...monthMean.values()])
  const index = {}
  for (let m = 1; m <= 12; m++) index[m] = monthMean.has(m) ? monthMean.get(m) / overall : 1
  const yoyNow = avgAges(0, 3) / avgAges(52, 55)
  const yoyPrev = avgAges(4, 7) / avgAges(56, 59)
  return { usable: true, index, yoy, yoyNow, yoyPrev }
}

function combine(indexes) {
  if (!indexes.length) return null
  const out = {}
  for (let m = 1; m <= 12; m++) out[m] = geo(indexes.map((ix) => ix[m]))
  return out
}

function normalize(index) {
  const avg = mean(Object.values(index))
  const out = {}
  for (let m = 1; m <= 12; m++) out[m] = r2(clamp(index[m] / avg, IDX_MIN, IDX_MAX))
  return out
}

/** 一个产品族的季节结论 */
export function analyzeFamily(family, raw, ctx) {
  const parts = []
  const used = { product: [], host: [] }
  const skipped = []
  for (const role of ['product', 'host']) {
    for (const kw of family[role] || []) {
      const a = analyzeKeyword(raw.keywords[kw], ctx)
      if (a.usable) used[role].push({ kw, ...a })
      else skipped.push(`${kw}（${a.reason}）`)
    }
  }
  const p = combine(used.product.map((a) => a.index))
  const h = combine(used.host.map((a) => a.index))
  let index = null
  if (p && h) {
    index = {}
    for (let m = 1; m <= 12; m++) index[m] = p[m] ** PRODUCT_WEIGHT * h[m] ** (1 - PRODUCT_WEIGHT)
  } else index = p || h
  let hostMomentum = 1
  const hosts = used.host.filter((a) => Number.isFinite(a.yoyNow) && Number.isFinite(a.yoyPrev) && a.yoyPrev > 0)
  if (hosts.length) {
    const ratio = geo(hosts.map((a) => a.yoyNow / a.yoyPrev))
    hostMomentum = r2(clamp(Math.sqrt(ratio), MOMENTUM_MIN, MOMENTUM_MAX))
    const h0 = hosts[0]
    parts.push(`主体「${h0.kw}」近 4 周同比 ×${r2(h0.yoyNow)}、前 4 周 ×${r2(h0.yoyPrev)} → 动量 ×${hostMomentum}`)
  }
  const monthIndex = index ? normalize(index) : null
  if (monthIndex) {
    const show = [12, 1, 2, 3, 4].map((m) => `${m}月 ${monthIndex[m]}`).join(' / ')
    parts.unshift(`月指数 ${show}（${[...used.product, ...used.host].map((a) => a.kw).join('、')}）`)
  } else parts.unshift('没有能用的关键词，按 ×1')
  if (skipped.length) parts.push(`未用：${skipped.join('；')}`)
  return { monthIndex, hostMomentum, note: parts.join('；') }
}

export function buildSeasonality(config, raw, today) {
  const control = controlLevels(raw, config.control || [])
  const ctx = { asOf: raw.dataAsOf, control }
  const items = {}
  for (const family of config.families) {
    const res = analyzeFamily(family, raw, ctx)
    for (const key of family.asins) {
      items[key] = {
        family: family.id,
        keywords: { product: family.product, host: family.host },
        monthIndex: res.monthIndex,
        hostMomentum: res.hostMomentum,
        note: res.note,
        ...(family.baseline ? { baseline: family.baseline } : {}),
      }
    }
  }
  return { updatedAt: today, abaAsOf: raw.dataAsOf, items }
}

function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2]
  if (!dir) {
    console.error('用法：node scripts/seasonality.mjs <原始数据目录> [--dry-run]')
    process.exit(1)
  }
  const config = JSON.parse(readFileSync(KEYWORDS_FILE, 'utf8'))
  const raw = loadRaw(dir)
  const missing = [...new Set([...(config.control || []), ...config.families.flatMap((f) => [...f.product, ...f.host])])].filter((k) => !raw.keywords[k])
  if (missing.length) {
    console.error(`原始数据里缺这些词，先补拉：${missing.join('、')}`)
    process.exit(1)
  }
  const out = buildSeasonality(config, raw, localToday())
  for (const f of config.families) console.log(`${f.id.padEnd(20)} ${out.items[f.asins[0]].note}`)
  if (process.argv.includes('--dry-run')) console.log('\n--dry-run：没写文件')
  else {
    writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n')
    console.log(`\n已写 ${OUT_FILE}（ABA 截至 ${out.abaAsOf}）`)
  }
}
