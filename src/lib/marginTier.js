/**
 * 补货档位（2026-12-18 定，取代 12-09 的 ROI 四档）：按 2027 方针的「子体含票利润率 >10% 才新采购」定档。
 *
 * 补货利润率 = 估算利润 − 采购 × 5%（采购价 ×1.05 当含票价）− 销量 × 单件货代费 ÷ 汇率，再 ÷ 销售额。
 * 档位：
 *   A 正常补    近 90 天 >18% 且近 30 天 >10%
 *   B 补不加量  近 90 天 10%~18%，或 90 天 >18% 但近 30 天 ≤10%：照常补，不加量
 *   C 不补      近 90 天 ≤10%：不新采购，本地仓 / 已下单照发
 * 另有「缺成本」「新品期」两个状态。父体按全部变体的金额加总后再算，不平均。
 * 门槛都是严格大于：正好 10% 不补、正好 18% 不算 A。
 */
import { RATE_CNY } from './dailyFacts.js'

export const INVOICE_UP = 1.05
const EPS = 1e-9

export const MARGIN_TIERS = [
  { id: 'a', label: '正常补', range: '90 天 >18% 且 30 天 >10%', advice: '正常补' },
  { id: 'b', label: '补不加量', range: '90 天 10%~18%（或 30 天 ≤10%）', advice: '照常补，不加量' },
  { id: 'c', label: '不补', range: '90 天 ≤10%', advice: '不新采购，本地仓 / 已下单照发' },
]
const STATE_NO_COST = { id: 'nocost', label: '缺成本', range: '缺成本', advice: '补齐利润表后才能定档' }
const STATE_NEW = { id: 'new', label: '新品期', range: '新品期', advice: '不按利润率定档' }
/** 筛选和图例用的全部状态，顺序即展示顺序 */
export const TIER_STATES = [...MARGIN_TIERS, STATE_NO_COST, STATE_NEW]
const STATE_BY_ID = Object.fromEntries(TIER_STATES.map((s) => [s.id, s]))

/** estimateProfit 行上表示「成本不全、利润偏高」的标记 */
const COST_FLAGS = ['缺成本', '缺采购成本', '缺FBA费']
const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const flagList = (r) => (r.flags instanceof Set ? [...r.flags] : Array.isArray(r.flags) ? r.flags : [])
const hasCostGap = (r) => flagList(r).some((f) => COST_FLAGS.includes(f))
const isSold = (r) => r && (num(r.units) > 0 || num(r.vine) > 0)

/** 单行的补货口径利润（美元）：估算利润 − 采购 × 5% − 销量 × 货代费 ÷ 汇率；hasFw = 扣到了货代费 */
export function adjustedProfit(r, costs = {}, rate = RATE_CNY) {
  const fw = num(costs[r?.key]?.forwarderUnitCny)
  const units = num(r?.units)
  return { profit: num(r?.profit) - num(r?.purchase) * (INVOICE_UP - 1) - (fw > 0 ? (units * fw) / rate : 0), hasFw: fw > 0 }
}

/**
 * 一组 estimateProfit 行（一个子体，或父体的全部变体）的补货利润率。
 * costs 按行的 key（店铺简码::ASIN）取货代费；没有货代费的变体不扣，记进 missingFw。
 * 返回 null（没有卖过的行），或 { rate, profit, revenue, sold, missing, missingFw }；rate 在销售额为 0 时是 null。
 */
export function restockMargin(rows, costs = {}, { rate = RATE_CNY } = {}) {
  const sold = (rows || []).filter(isSold)
  if (!sold.length) return null
  let profit = 0
  let revenue = 0
  let missing = 0
  let missingFw = 0
  for (const r of sold) {
    if (hasCostGap(r)) missing += 1
    const adj = adjustedProfit(r, costs, rate)
    if (num(r.units) > 0 && !adj.hasFw) missingFw += 1
    profit += adj.profit
    revenue += num(r.revenue)
  }
  return { rate: revenue > 0 ? profit / revenue : null, profit, revenue, sold: sold.length, missing, missingFw }
}

/** 按 90 / 30 天利润率定 A / B / C */
export function tierOfMargin(rate90, rate30) {
  if (!(rate90 - 0.1 > EPS)) return MARGIN_TIERS[2]
  if (rate90 - 0.18 > EPS && rate30 != null && rate30 - 0.1 > EPS) return MARGIN_TIERS[0]
  return MARGIN_TIERS[1]
}

/**
 * 定档。members90 / members30：该产品（或父体全部变体）在两个窗口里的 estimateProfit 行。
 * 返回 { id, label, rate90, rate30, sold, missing, missingFw, partial, reason }：
 *   id ''        定不了档（reason 说明）
 *   id 'new'     分类是新品
 *   id 'nocost'  卖过的变体全部缺成本
 *   'a'/'b'/'c'  三个档；partial = 有变体缺成本或缺货代费，利润率偏高
 */
export function decideMarginTier({ members90, members30, costs = {}, category, windowReady = true, rate } = {}) {
  const none = (reason) => ({ id: '', label: '', rate90: null, rate30: null, sold: 0, missing: 0, missingFw: 0, partial: false, reason })
  if (!windowReady) return none('逐日数据不满 90 天')
  const m90 = restockMargin(members90, costs, { rate })
  if (!m90) return none('前 90 天没有销量')
  const m30 = restockMargin(members30, costs, { rate })
  const base = { rate90: m90.rate, rate30: m30?.rate ?? null, sold: m90.sold, missing: m90.missing, missingFw: m90.missingFw, partial: false, reason: '' }
  if (category === '新品') return { ...base, ...pick(STATE_NEW) }
  if (m90.rate == null || m90.missing === m90.sold) return { ...base, rate90: null, rate30: null, ...pick(STATE_NO_COST) }
  return { ...base, ...pick(tierOfMargin(m90.rate, base.rate30)), partial: m90.missing > 0 || m90.missingFw > 0 }
}
const pick = (s) => ({ id: s.id, label: s.label })

/** 一位小数，截断不四舍五入：10.04% 显示 10.0%，不会和「>10%」对不上 */
const pct = (rate) => `${(Math.trunc(rate * 1000) / 10 || 0).toFixed(1)}%`

/** 档位的一句话说明：「90 天 >18% 且 30 天 >10%：正常补」 */
export function tierSummary(id) {
  const state = STATE_BY_ID[id]
  return state ? `${state.range}：${state.advice}` : ''
}

/** 档位色标的悬停气泡，逐行：档位说明、这个产品的 90 / 30 天利润率、缺成本提醒 */
export function buildTierTip(d, { isParent = false } = {}) {
  if (!d) return []
  if (!d.id) return d.reason ? [`没有档位：${d.reason}`] : []
  const lines = [tierSummary(d.id)]
  if (d.rate90 != null) {
    lines.push(`${isParent ? '父体合计 ' : ''}补货利润率：90 天 ${pct(d.rate90)} · 30 天 ${d.rate30 == null ? '—' : pct(d.rate30)}`)
    lines.push('口径：采购价 ×1.05 含票、扣货代费')
  }
  if (d.missing) lines.push(`${d.missing} 个变体缺成本，利润率偏高`)
  if (d.missingFw) lines.push(`${d.missingFw} 个变体缺货代费，没扣`)
  return lines
}

/** 「不补」档还缺货时标红（存货照发不算冲突） */
export function restockConflictTone(tierId, newBuy) {
  return tierId === 'c' && newBuy > 0 ? 'red' : ''
}

/** 各档位的父组数量：groups 的档位 id 列表 → [{ id, label, count }]（只留有数的），定不了档的不计 */
export function countTiers(tierIds) {
  const counts = new Map()
  for (const id of tierIds) if (id) counts.set(id, (counts.get(id) || 0) + 1)
  return TIER_STATES.filter((s) => counts.has(s.id)).map((s) => ({ id: s.id, label: s.label, count: counts.get(s.id) }))
}
