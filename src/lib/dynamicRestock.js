/**
 * 建议补货（2026-12-09 定：页面实时算，取代周批次 CSV）
 *
 *   日均基线 = 截至最新数据日前 21 天的日销（逐日 MCP，已扣 Vine；大促日剔除）；seasonality.json 可手填覆盖（如 3DPCI）
 *   日需求(t) = 基线 × 季节系数(t)
 *   季节系数(t) = 月指数[t 所在月] ÷ 月指数[基线窗口所在月的均值] × 主体热度动量（只作用于未来，夹在 0.7~1.3）
 *   起算库存 = 可售 + max(0, 预留 − 2 天销量) + 入库中（本地仓 / 已下单是要发的货，不算进 FBA 库存）
 *
 * 每周六交货，落地 = 交货日 + 47 天；春节停发区间里没有班次。
 * 每一班补到「下一班落地日 + 15 天安全线」：本班量 = 截至那天的累计需求 − 起算库存 − 前面各班已安排量。
 * 有箱规按箱取整（小数 ≥ 0.3 进一箱）；混装取 5 的倍数，不足 15 件并入下一班。
 * 第一班就是「本周发」：页面只展示它，后面几班放在展开行里参考。
 */
import { addDays } from './dailySnapshot.js'

export const DEFAULT_DYNAMIC_CONFIG = {
  baselineDays: 21,
  landingDays: 47,
  safetyDays: 15,
  reservedReturnDays: 2, // 预留里超过 2 天销量的部分会回到可售
  promoRanges: [
    ['2026-10-06', '2026-10-07'], // 会员日
    ['2026-11-26', '2026-12-01'], // 黑五网一
  ],
  blackouts: [['2027-01-17', '2027-02-26']], // 春节：末班 01/16，节后首班 02/27
  momentumMin: 0.7,
  momentumMax: 1.3,
  cartonRoundUp: 0.3,
  mixedMultiple: 5,
  mixedMinQty: 15,
  horizonBatches: 10,
  staleDays: 8, // 季节系数超过几天没更新就提示
}

export function resolveDynamicConfig(config) {
  return { ...DEFAULT_DYNAMIC_CONFIG, ...(config || {}) }
}

const num = (v) => {
  if (v == null || v === '') return NaN
  const n = Number(String(v).replace(/,/g, '').trim())
  return Number.isFinite(n) ? n : NaN
}
const orZero = (v) => {
  const n = num(v)
  return Number.isFinite(n) ? n : 0
}

const inRanges = (date, ranges) => (ranges || []).some(([from, to]) => date >= from && date <= to)

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)
}

/** 当天或之后最近的周六 */
export function nextSaturday(date) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay()
  return addDays(date, (6 - day + 7) % 7)
}

/**
 * 日均基线：salesThrough 往前 baselineDays 天里，剔除大促日后的日均。
 * daysByDate：Map(date → 逐日数据)；没有这一天的数据算缺天，不当 0；某天数据里没有这个 ASIN 算 0 销。
 * 返回 { daily, from, to, days, units, excluded, missing }
 */
export function baselineDaily({ daysByDate, key, salesThrough, config }) {
  const cfg = resolveDynamicConfig(config)
  if (!salesThrough) return null
  const from = addDays(salesThrough, -(cfg.baselineDays - 1))
  let units = 0
  let days = 0
  const excluded = []
  const missing = []
  for (let d = from; d <= salesThrough; d = addDays(d, 1)) {
    if (inRanges(d, cfg.promoRanges)) {
      excluded.push(d)
      continue
    }
    const day = daysByDate.get(d)
    if (!day) {
      missing.push(d)
      continue
    }
    units += orZero(day.items?.[key]?.units)
    days += 1
  }
  return { daily: days ? units / days : 0, from, to: salesThrough, days, units, excluded, missing }
}

/** 月指数取值：没有就 1 */
function monthIdx(season, date) {
  const v = num(season?.monthIndex?.[String(Number(String(date).slice(5, 7)))])
  return v > 0 ? v : 1
}

/** 主体热度实际乘进去的值：夹在 momentumMin~momentumMax 之间，没填按 1 */
export function clampedMomentum(season, config) {
  const cfg = resolveDynamicConfig(config)
  const raw = num(season?.hostMomentum)
  return Number.isFinite(raw) ? Math.min(cfg.momentumMax, Math.max(cfg.momentumMin, raw)) : 1
}

/** 季节系数函数：t → 系数（基线窗口的月指数均值做分母，动量只乘未来） */
export function seasonFactor(season, base, config) {
  const cfg = resolveDynamicConfig(config)
  if (!season?.monthIndex) return () => 1
  let sum = 0
  let n = 0
  for (let d = base.from; d <= base.to; d = addDays(d, 1)) {
    sum += monthIdx(season, d)
    n += 1
  }
  const baseIdx = n ? sum / n : 1
  const momentum = clampedMomentum(season, cfg)
  return (date) => (monthIdx(season, date) / baseIdx) * momentum
}

/** 交货班次：从 firstDate 起每周六，跳过春节停发；返回 count 个日期 */
export function deliveryDates(firstDate, count, config) {
  const cfg = resolveDynamicConfig(config)
  const out = []
  let d = nextSaturday(firstDate)
  for (let guard = 0; out.length < count && guard < count + 60; guard++, d = addDays(d, 7)) {
    if (!inRanges(d, cfg.blackouts)) out.push(d)
  }
  return out
}

/** 发货量取整：有箱规按整箱（小数 ≥ 0.3 进一箱）；混装取 5 的倍数，不足 15 件返回 0（并入下一班） */
export function roundBatchQty(qty, cartonQty, config) {
  const cfg = resolveDynamicConfig(config)
  if (!(qty > 0)) return 0
  const carton = num(cartonQty)
  if (carton > 0) {
    const boxes = qty / carton
    let n = Math.floor(boxes)
    if (boxes - n >= cfg.cartonRoundUp - 1e-9) n += 1
    return n * carton
  }
  // 混装不足 15 件（按取整前的需求算）这班先不发，累计到下一班
  if (qty < cfg.mixedMinQty) return 0
  const m = cfg.mixedMultiple > 0 ? cfg.mixedMultiple : 1
  return Math.ceil(qty / m - 1e-9) * m
}

/**
 * 逐班模拟。
 * 输入：today（本地日期）、product（主数据：sellable / reserved / inbound / localWarehouse / orderedQty / maxCartonQty1 / category）、
 *      base（baselineDaily 的结果）、season（seasonality.json 里这个 ASIN 的条目，可空）、config
 * 返回 state：
 *   'none'     — 放弃 / 没有数据，不显示
 *   'no-sales' — 基线 0，没法算
 *   'ship'     — 本周要发 qty 件
 *   'hold'     — 本周不用发
 */
export function simulateRestock({ today, product, base, season, config }) {
  const cfg = resolveDynamicConfig(config)
  if (!product || product.category === '放弃' || !base) return { state: 'none' }
  const manual = num(season?.baseline?.daily)
  const daily = manual > 0 ? manual : base.daily
  const baseInfo = { ...base, auto: base.daily, daily, manual: manual > 0 ? season.baseline : null }
  if (!(daily > 0)) return { state: 'no-sales', base: baseInfo }

  const factor = seasonFactor(season, base, cfg)
  const demand = (d) => daily * factor(d)
  /** today ~ date（不含 date）的累计需求 */
  const cumCache = new Map([[today, 0]])
  let cumDate = today
  let cumVal = 0
  const cumulative = (date) => {
    if (cumCache.has(date)) return cumCache.get(date)
    if (date < cumDate) {
      cumDate = today
      cumVal = 0
    }
    while (cumDate < date) {
      cumVal += demand(cumDate)
      cumDate = addDays(cumDate, 1)
      cumCache.set(cumDate, cumVal)
    }
    return cumVal
  }

  const sellable = orZero(product.sellable)
  const reservedBack = Math.max(0, orZero(product.reserved) - cfg.reservedReturnDays * daily)
  const inbound = orZero(product.inbound)
  const stock = sellable + reservedBack + inbound

  // 不再补货时哪天开始断货（当天的需求已经超过现货）
  const stockoutDate = (supply) => {
    for (let d = today, i = 0; i < 400; i++, d = addDays(d, 1)) {
      if (cumulative(addDays(d, 1)) > supply) return d
    }
    return null
  }

  // 至少模拟一班；交货日不够（停发期太长）时只算到有下一班的那班
  const horizon = Math.max(1, Math.floor(cfg.horizonBatches) || 1)
  const dates = deliveryDates(today, horizon + 1, cfg)
  const batches = []
  let planned = 0
  for (let i = 0; i < Math.min(horizon, dates.length - 1); i++) {
    const date = dates[i]
    const landing = addDays(date, cfg.landingDays)
    const coverTo = addDays(addDays(dates[i + 1], cfg.landingDays), cfg.safetyDays)
    const need = cumulative(coverTo) - stock - planned
    const qty = roundBatchQty(need, product.maxCartonQty1, cfg)
    // 本班落地前一天的库存（不含本班）
    const beforeLanding = stock + planned - cumulative(landing)
    planned += qty
    batches.push({ date, landing, coverTo, qty, need: Math.max(0, need), beforeLanding, factor: factor(landing), lastBeforeBlackout: daysBetween(date, dates[i + 1]) > 7 })
  }

  const first = batches[0]
  const runOut = stockoutDate(stock)
  // 第一班落地前就断货：海运来不及
  const gapFrom = first.beforeLanding < 0 ? runOut : null
  const local = orZero(product.localWarehouse)
  const ordered = orZero(product.orderedQty)
  return {
    state: first.qty > 0 ? 'ship' : 'hold',
    qty: first.qty,
    date: first.date,
    landing: first.landing,
    lastBeforeBlackout: first.lastBeforeBlackout,
    stock: { sellable, reservedBack, inbound, total: stock },
    local,
    ordered,
    shortage: Math.max(0, first.qty - local - ordered),
    runOut,
    gapFrom,
    base: baseInfo,
    factorNow: factor(today),
    factorAtLanding: first.factor,
    batches,
  }
}

const mmdd = (date) => (date ? `${date.slice(5, 7)}/${date.slice(8, 10)}` : '')

/** 季节系数距今天数，超过 staleDays 算过期 */
export function seasonAge(updatedAt, today) {
  if (!updatedAt || !today) return null
  return daysBetween(updatedAt, today)
}

/**
 * 建议补货单元格（列宽约 110px，第二部分拆成几条短行 lines，每行一个信息，不会挤出格子）：
 *   要发 → 「本周发 N 件」+「落地 01/30」「货源够 / 还差 M 未下单 / 未下单」
 *   不用发 → 「本周不用发」+「现货够到 MM/DD」
 *   落地前断货 → 「MM/DD 断货」「海运来不及」，红色
 * sub 是 lines 用 · 连起来的一行（复制、导出用）
 */
export function dynamicSuggestedView(sim) {
  const s = sim || { state: 'none' }
  if (s.state === 'none') return null
  if (s.state === 'no-sales') {
    // 基线窗口一天逐日数据都没有：是缺数据，不是没卖
    const text = s.base && !s.base.manual && !s.base.days ? '前 21 天缺逐日数据' : '前 21 天没卖'
    return { head: s.base && !s.base.manual && !s.base.days ? '缺数据' : '没销量', qty: '', lines: [text], sub: text, tone: 'dim' }
  }
  const sub = []
  let tone = s.state === 'ship' ? 'ship' : 'dim'
  if (s.gapFrom) {
    sub.push(`${mmdd(s.gapFrom)} 断货`, '海运来不及')
    tone = 'bad'
  } else if (s.state === 'ship') {
    sub.push(`落地 ${mmdd(s.landing)}`)
    if (s.shortage > 0) sub.push(s.shortage === s.qty ? '未下单' : `还差 ${s.shortage} 未下单`)
    else sub.push('货源够')
  } else {
    sub.push(s.runOut ? `现货够到 ${mmdd(addDays(s.runOut, -1))}` : '现货够一年以上')
  }
  return {
    head: s.state === 'ship' ? '本周发' : '本周不用发',
    qty: s.state === 'ship' ? `${s.qty} 件` : '',
    lines: sub,
    sub: sub.join(' · '),
    tone,
    blackout: s.state === 'ship' && s.lastBeforeBlackout,
  }
}

function fmt(n, digits = 0) {
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
}

/** 建议补货悬停提示 */
export function dynamicSuggestedTitle(sim, { season, seasonUpdatedAt, today, config } = {}) {
  const cfg = resolveDynamicConfig(config)
  const s = sim || {}
  if (!s.base) return '没有逐日销量或库存数据，算不出建议补货'
  const b = s.base
  const lines = []
  if (b.manual) lines.push(`日均基线 ${fmt(b.daily, 1)}（人工：${b.manual.note || '手填'}；自动算是 ${fmt(b.auto, 1)}）`)
  else lines.push(`日均基线 ${fmt(b.daily, 1)} = ${mmdd(b.from)}~${mmdd(b.to)} ${b.days} 天卖 ${fmt(b.units)} 件${b.excluded.length ? `（剔除大促 ${b.excluded.length} 天）` : ''}`)
  if (b.missing?.length) lines.push(`缺 ${b.missing.length} 天逐日数据，按有数据的天算`)
  if (s.state === 'no-sales') return lines.join('\n')
  if (season?.monthIndex) {
    lines.push(`季节系数：现在 ×${fmt(s.factorNow, 2)}，落地时 ×${fmt(s.factorAtLanding, 2)}${clampedMomentum(season, cfg) !== 1 ? `（含主体热度 ×${fmt(clampedMomentum(season, cfg), 2)}）` : ''}`)
    if (season.note) lines.push(`依据：${season.note}`)
  } else lines.push('没有季节系数，按 ×1')
  const age = seasonAge(seasonUpdatedAt, today)
  if (age != null && age > cfg.staleDays) lines.push(`⚠ 季节系数 ${age} 天没更新（${seasonUpdatedAt}）`)
  const st = s.stock
  lines.push(`FBA 库存 ${fmt(st.total)} = 可售 ${fmt(st.sellable)} + 预留回流 ${fmt(st.reservedBack)} + 入库中 ${fmt(st.inbound)}`)
  lines.push(`本地仓 ${fmt(s.local)}，已下单 ${fmt(s.ordered)}${s.shortage > 0 ? `，本周要发的还差 ${fmt(s.shortage)} 件未下单` : ''}`)
  const first = s.batches[0]
  lines.push(`${mmdd(first.date)} 交货 → ${mmdd(first.landing)} 落地，要补到 ${mmdd(first.coverTo)}（下一班落地 + ${cfg.safetyDays} 天）`)
  if (s.lastBeforeBlackout) lines.push('这是春节前末班，要撑到节后首班落地')
  if (s.gapFrom) lines.push(`不补的话 ${mmdd(s.gapFrom)} 断货，比本班落地早，海运救不了`)
  const later = s.batches.slice(1, 5).filter((x) => x.qty > 0)
  if (later.length) lines.push(`之后几班：${later.map((x) => `${mmdd(x.date)} ${x.qty}`).join('、')}`)
  return lines.join('\n')
}
