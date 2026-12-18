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
 * 起订量（2026-12-18 定，只管「正常」分类里 正常补 / 补不加量 两档，由调用方传 moq）：
 *   每一班只要要发，整箱至少 5 箱、混装至少 200 套，不够就往上补到起订量，不等下一班（卖得好的不能断货）。
 *   整箱 / 混装认「装箱方式」按钮；整箱没填箱规时按混装 200 套算，并提示缺箱规。
 *   因起订量多发、这一班够卖超过 120 天，提示「起订量偏多」。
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
  moqBoxes: 5, // 起订量：整箱至少几箱
  moqLoose: 200, // 起订量：混装至少几套
  overstockDays: 120, // 起订量多发后，这一班够卖超过几天算偏多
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

/**
 * 发货量取整：有箱规按整箱（小数 ≥ 0.3 进一箱）；混装取 5 的倍数，不足 15 件返回 0（并入下一班）。
 * moq（'full' 整箱 / 'mixed' 混装 / 空 = 不管起订量）：取整后只要要发，就补到起订量——整箱至少 moqBoxes 箱、混装至少 moqLoose 套。
 * moq 是 'full' 但没有箱规：按混装起订量算（调用方另外提示缺箱规）。
 */
export function roundBatchQty(qty, cartonQty, config, moq = null) {
  const cfg = resolveDynamicConfig(config)
  if (!(qty > 0)) return 0
  const carton = num(cartonQty)
  if (carton > 0 && moq !== 'mixed') {
    const boxes = qty / carton
    let n = Math.floor(boxes)
    if (boxes - n >= cfg.cartonRoundUp - 1e-9) n += 1
    if (n > 0 && moq === 'full') n = Math.max(n, cfg.moqBoxes)
    return n * carton
  }
  // 混装不足 15 件（按取整前的需求算）这班先不发，累计到下一班
  if (qty < cfg.mixedMinQty) return 0
  const m = cfg.mixedMultiple > 0 ? cfg.mixedMultiple : 1
  const q = Math.ceil(qty / m - 1e-9) * m
  return moq ? Math.max(q, Math.ceil(cfg.moqLoose / m - 1e-9) * m) : q
}

/** 起订量（件）：整箱 = 箱数 × 箱规；混装 / 缺箱规 = 套数；不管起订量返回 0 */
export function moqUnits(moq, cartonQty, config) {
  const cfg = resolveDynamicConfig(config)
  const carton = num(cartonQty)
  if (moq === 'full' && carton > 0) return cfg.moqBoxes * carton
  return moq ? cfg.moqLoose : 0
}

/**
 * 逐班模拟。
 * 输入：today（本地日期）、product（主数据：sellable / reserved / inbound / localWarehouse / orderedQty / maxCartonQty1 / category）、
 *      base（baselineDaily 的结果）、season（seasonality.json 里这个 ASIN 的条目，可空）、config、
 *      moq（'full' / 'mixed' / 空：这个 ASIN 要不要按起订量发，调用方按分类 + 档位 + 装箱方式定）
 * 返回 state：
 *   'none'     — 放弃 / 没有数据，不显示
 *   'no-sales' — 基线 0，没法算
 *   'ship'     — 本周要发 qty 件
 *   'hold'     — 本周不用发
 */
export function simulateRestock({ today, product, base, season, config, moq = null }) {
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

  const carton = num(product.maxCartonQty1)
  const mode = moq === 'full' || moq === 'mixed' ? moq : null
  // 整箱没填箱规：按混装起订量算，另外提示
  const missingCarton = mode === 'full' && !(carton > 0)
  const roundMode = missingCarton ? 'mixed' : mode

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
    const qty = roundBatchQty(need, product.maxCartonQty1, cfg, roundMode)
    // 本班落地前一天的库存（不含本班）
    const beforeLanding = stock + planned - cumulative(landing)
    planned += qty
    batches.push({ date, landing, coverTo, qty, need: Math.max(0, need), beforeLanding, factor: factor(landing), lastBeforeBlackout: daysBetween(date, dates[i + 1]) > 7 })
  }

  const first = batches[0]
  // 起订量：第一班不按起订量时本来发多少；多发了多少；这一班够卖几天（按落地时的日需求）
  let moqInfo = null
  if (mode) {
    const plain = roundBatchQty(first.need, roundMode === 'mixed' ? null : product.maxCartonQty1, cfg)
    const atLanding = demand(first.landing)
    moqInfo = {
      mode,
      missingCarton,
      carton: carton > 0 ? carton : null,
      min: moqUnits(roundMode, product.maxCartonQty1, cfg),
      plain,
      raised: first.qty > plain,
      coverDays: first.qty > 0 && atLanding > 0 ? first.qty / atLanding : null,
    }
    moqInfo.overstock = moqInfo.raised && moqInfo.coverDays != null && moqInfo.coverDays > cfg.overstockDays
  }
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
    moq: moqInfo,
    batches,
  }
}

const mmdd = (date) => (date ? `${date.slice(5, 7)}/${date.slice(8, 10)}` : '')

/**
 * 停发前要发多少、其中多少要新采购（2026-12-18 定）：
 *   合计 = 从本周起到停发前末班（含）的各班之和；前 maxBatches 班里没有停发就取前 maxBatches 班
 *   存货发 = min(合计, 本地仓 + 已下单)；需新采购 = 合计 − 存货
 *   「不补」档（blockBuy）不新采购：newBuy 记 0，缺口放在 blocked
 *   采购金额 = 新采购 × 采购单价 × invoiceUp（含票）
 * 没有模拟结果（none / no-sales）返回 null。
 */
export function restockSplit(sim, { unitCostCny = 0, invoiceUp = 1.05, blockBuy = false, maxBatches = 5 } = {}) {
  if (!sim?.batches?.length) return null
  const cut = sim.batches.findIndex((b) => b.lastBeforeBlackout)
  const span = cut >= 0 && cut < maxBatches ? sim.batches.slice(0, cut + 1) : sim.batches.slice(0, maxBatches)
  const total = span.reduce((a, b) => a + (Number(b.qty) || 0), 0)
  const have = orZero(sim.local) + orZero(sim.ordered)
  const fromStock = Math.min(total, have)
  const gap = total - fromStock
  const newBuy = blockBuy ? 0 : gap
  const unit = orZero(unitCostCny)
  return {
    total,
    fromStock,
    newBuy,
    blocked: blockBuy ? gap : 0,
    amount: unit > 0 ? Math.round(newBuy * unit * invoiceUp) : null,
    lastDate: span.at(-1).date,
    beforeBlackout: cut >= 0 && cut < maxBatches,
    batches: span.length,
  }
}

/**
 * 节前补货单元格：从上往下读就是算式——共需多少、存货能发多少、还要买多少（或为什么不买）。
 * 每行 { text, tone }：tone 'muted' 普通说明 / 'buy' 要采购 / 'ok' 不用采购 / 'bad' 缺货但不采购
 */
export function restockSplitView(split) {
  if (!split) return null
  const scope = split.beforeBlackout ? '春节前' : `后 ${split.batches} 班`
  if (!split.total) return { lines: [{ text: `${scope}不用发货`, tone: 'muted' }] }
  const lines = [
    { text: `${scope}共需 ${split.total}`, tone: 'muted' },
    { text: `存货可发 ${split.fromStock}`, tone: 'muted' },
  ]
  if (split.newBuy > 0) lines.push({ text: `需新采购 ${split.newBuy}`, tone: 'buy' })
  else if (split.blocked > 0) lines.push({ text: '利润低，不采购', tone: 'bad' }, { text: `会缺 ${split.blocked} 件`, tone: 'bad' })
  else lines.push({ text: '不用采购', tone: 'ok' })
  return { lines }
}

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
  const m = s.moq
  if (m) {
    const rule = m.mode === 'full' && m.carton ? `整箱至少 ${cfg.moqBoxes} 箱（${fmt(m.min)} 件）` : `混装至少 ${fmt(m.min)} 套`
    lines.push(`起订量：${rule}${m.missingCarton ? '；装箱方式是整箱但没填箱规，先按混装算' : ''}`)
    if (m.raised) lines.push(`按需本来发 ${fmt(m.plain)} 件，补到起订量发 ${fmt(s.qty)} 件${m.coverDays != null ? `，够卖约 ${fmt(m.coverDays)} 天` : ''}${m.overstock ? `（超过 ${cfg.overstockDays} 天，偏多）` : ''}`)
  }
  if (s.gapFrom) lines.push(`不补的话 ${mmdd(s.gapFrom)} 断货，比本班落地早，海运救不了`)
  const later = s.batches.slice(1, 5).filter((x) => x.qty > 0)
  if (later.length) lines.push(`之后几班：${later.map((x) => `${mmdd(x.date)} ${x.qty}`).join('、')}`)
  return lines.join('\n')
}

/**
 * 「补货结论」单元格（2026-12-18 定 6A：建议补货 + 节前补货合成一格，从上往下读）：
 *   第一行 做什么：本周发 N 件（整箱带箱数）/ 本周不用发 / 没销量 / 缺数据
 *   第二行起 为什么：落地日 · 货源够 / 还差 M 未下单；按起订量发；起订量偏多够卖 X 天；缺箱规；落地前断货海运来不及
 *   最后一行 春节前要不要采购：还要买 N 件 / 不用买 / 不补会缺 N 件
 * 每行 { text, tone }：tone 'muted' 普通 / 'buy' 要采购或要处理 / 'ok' 不用处理 / 'bad' 会断货、缺货 / 'warn' 提醒
 * sim 为空（父体合计行）时只出春节前采购那一行。
 */
export function restockConclusion(sim, split) {
  const s = sim || null
  const lines = []
  let head = null
  if (s && s.state !== 'none') {
    const view = dynamicSuggestedView(s)
    if (s.state === 'no-sales') return { head: { label: view.head, qty: '' }, tone: 'dim', lines: [{ text: view.lines[0], tone: 'muted' }], blackout: false }
    const m = s.moq
    const boxes = s.state === 'ship' && m?.carton && m.mode === 'full' && s.qty % m.carton === 0 ? s.qty / m.carton : null
    head = { label: view.head, qty: view.qty, boxes: boxes ? `${boxes} 箱` : '' }
    for (const text of view.lines) lines.push({ text, tone: s.gapFrom ? 'bad' : text.includes('未下单') ? 'buy' : 'muted' })
    if (m?.raised) lines.push({ text: `按起订量 ${m.mode === 'full' && m.carton ? `${m.min / m.carton} 箱` : `${m.min} 套`}`, tone: 'muted' })
    if (m?.overstock) lines.push({ text: `起订量偏多，够卖 ${Math.round(m.coverDays)} 天`, tone: 'warn' })
    if (m?.missingCarton) lines.push({ text: '缺箱规，按 200 套算', tone: 'warn' })
  }
  const sp = split || null
  if (sp) {
    const scope = sp.beforeBlackout ? '春节前' : `后 ${sp.batches} 班`
    // 列宽约 125px：一行一件事，免得挤出格子
    if (sp.blocked > 0) lines.push({ text: '不新采购', tone: 'bad' }, { text: `${scope}会缺 ${sp.blocked} 件`, tone: 'bad' })
    else if (sp.newBuy > 0) lines.push({ text: `${scope}要买 ${sp.newBuy} 件`, tone: 'buy' })
    else if (sp.total > 0) lines.push({ text: `${scope}不用买`, tone: 'ok' })
  }
  if (!head && !lines.length) return null
  const tone = !s ? 'dim' : s.gapFrom ? 'bad' : s.state === 'ship' ? 'ship' : 'dim'
  return { head, tone, lines, blackout: !!(s && s.state === 'ship' && s.lastBeforeBlackout) }
}
