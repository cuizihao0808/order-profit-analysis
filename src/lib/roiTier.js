/**
 * 补货档位（2026-12-09 定）：按前 90 天估算 ROI（估算利润 ÷ 采购成本，不含头程）把产品分成四档，
 * 另有「缺成本」「新品期」两个状态。父体按全部变体的利润 / 采购成本加总后再算，不平均。
 *
 * 门槛的依据：页面 ROI 没扣头程（约占采购成本 17%）和仓储 / 推广等（约 7%），约 25% 才是真实零线；
 * 资金一年约转 2.5 圈，40% 起才有正常回报，60% 起才值得加量。
 */

/** 四个 ROI 档，从高到低；min 是 ROI 下限（0.6 = 60%） */
export const ROI_TIERS = [
  { id: 'grow', label: '加量', min: 0.6, range: 'ROI ≥ 60%', advice: '放心补，可加量' },
  { id: 'keep', label: '正常补', min: 0.4, range: 'ROI 40%~60%', advice: '正常补，不加量' },
  { id: 'careful', label: '慎补', min: 0.25, range: 'ROI 25%~40%', advice: '慎补，提价或降广告后再补' },
  { id: 'stop', label: '不补', min: -Infinity, range: 'ROI < 25%', advice: '不补，清完为止' },
]
const STATE_NO_COST = { id: 'nocost', label: '缺成本', range: '缺成本', advice: '补齐利润表后才能定档' }
const STATE_NEW = { id: 'new', label: '新品期', range: '新品期', advice: '不按 ROI 定档' }
/** 筛选和图例用的全部状态，顺序即展示顺序 */
export const ROI_TIER_STATES = [...ROI_TIERS, STATE_NO_COST, STATE_NEW]
const STATE_BY_ID = Object.fromEntries(ROI_TIER_STATES.map((s) => [s.id, s]))

/** estimateProfit 行上表示「成本不全、利润偏高」的标记 */
const COST_FLAGS = ['缺成本', '缺采购成本', '缺FBA费']
const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const hasCostGap = (r) => COST_FLAGS.some((f) => (r.flags instanceof Set ? r.flags.has(f) : Array.isArray(r.flags) && r.flags.includes(f)))

export function tierOfRoi(roi) {
  return ROI_TIERS.find((t) => roi >= t.min) || ROI_TIERS[ROI_TIERS.length - 1]
}

/**
 * 定档。members：该产品（或父体全部变体）在 90 天窗口里的 estimateProfit 行，没销量的变体可以不传或传 undefined。
 * 返回 { id, label, roi, sold, missing, partial, reason }：
 *   id ''        定不了档（reason 说明：窗口数据不全 / 90 天没销量）
 *   id 'new'     分类是新品
 *   id 'nocost'  卖过的变体全部缺成本，或采购成本合计为 0
 *   其余         四个 ROI 档；partial = 有个别变体缺成本，ROI 偏高
 */
export function decideRoiTier({ members, category, windowReady = true }) {
  const none = (reason) => ({ id: '', label: '', roi: null, sold: 0, missing: 0, partial: false, reason })
  if (!windowReady) return none('逐日数据不满 90 天')
  const sold = (members || []).filter((r) => r && (num(r.units) > 0 || num(r.vine) > 0))
  if (!sold.length) return none('前 90 天没有销量')
  const missing = sold.filter(hasCostGap).length
  const profit = sold.reduce((a, r) => a + num(r.profit), 0)
  const purchase = sold.reduce((a, r) => a + num(r.purchase), 0)
  const roi = purchase > 0 ? profit / purchase : null
  const base = { roi, sold: sold.length, missing, partial: false, reason: '' }
  if (category === '新品') return { ...base, ...pick(STATE_NEW) }
  if (roi == null || missing === sold.length) return { ...base, roi: null, ...pick(STATE_NO_COST) }
  return { ...base, ...pick(tierOfRoi(roi)), partial: missing > 0 }
}
const pick = (s) => ({ id: s.id, label: s.label })

/** 截断不四舍五入：59.96% 显示 59%，不会和「40%~60%」档位对不上 */
const pct = (roi) => `${Math.trunc(roi * 100) || 0}%`

/** 档位的一句话说明，气泡第一行：「ROI ≥ 60%：放心补，可加量」 */
export function roiTierSummary(id) {
  const state = STATE_BY_ID[id]
  return state ? `${state.range}：${state.advice}` : ''
}

/**
 * 档位色标的悬停气泡，逐行：第一行是档位说明，后面是这个产品自己的 ROI 和缺成本提醒。
 * 定不了档时只有一行原因。
 */
export function buildRoiTierTip(d, { isParent = false } = {}) {
  if (!d) return []
  if (!d.id) return d.reason ? [`没有档位：${d.reason}`] : []
  const lines = [roiTierSummary(d.id)]
  if (d.roi != null) lines.push(`${isParent ? '父体合计 ' : ''}前 90 天 ROI ${pct(d.roi)}`)
  if (d.partial) lines.push(`${d.missing} 个变体缺成本，ROI 偏高`)
  else if (d.id === 'new' && d.missing) lines.push(`${d.missing} 个变体缺成本`)
  return lines
}

/**
 * 档位和「建议补货」冲突时的提示级别：不补 → red，慎补 → amber，其余 ''。
 * 只在建议补货有待发件数时用。
 */
export function restockConflictTone(tierId) {
  return tierId === 'stop' ? 'red' : tierId === 'careful' ? 'amber' : ''
}

/** 各档位的父组数量：groups 的档位 id 列表 → [{ id, label, count }]（只留有数的），定不了档的不计 */
export function countRoiTiers(tierIds) {
  const counts = new Map()
  for (const id of tierIds) if (id) counts.set(id, (counts.get(id) || 0) + 1)
  return ROI_TIER_STATES.filter((s) => counts.has(s.id)).map((s) => ({ id: s.id, label: s.label, count: counts.get(s.id) }))
}
