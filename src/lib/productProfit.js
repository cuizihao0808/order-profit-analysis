import { RATE_CNY } from './dailyFacts.js'
import { fmtNum } from './trendMetrics.js'

/** 只用于主表商品利润。ROI、补货档位和周快照继续用原来的订单利润。 */
export function productProfit(rows, costs) {
  let amount = 0
  let revenue = 0
  let freight = 0
  let hit = false
  for (const r of rows) {
    if (!r) continue
    hit = true
    const c = costs[r.key]
    if (r.flags.length) return { reason: r.flags.join('、') }
    if ((r.units || r.vine || r.sellableReturns) && !(c?.unitCostCny > 0)) return { reason: '缺采购成本' }
    if (r.units && !(c.forwarderUnitCny > 0)) return { reason: '缺货代费' }
    // 与结算复核一致，按销量摊货代。先合计各变体金额，再求父体加权利润率。
    if (r.units) freight += (r.units * c.forwarderUnitCny) / RATE_CNY
    amount += r.profit
    revenue += r.revenue
  }
  if (!hit) return null
  amount -= freight
  const rate = revenue > 0 ? (amount / revenue) * 100 : null
  // 比较未按展示精度舍入的结果，排除浮点运算在恰好 18% 时的尾差。
  const over = rate == null ? null : rate - 18 > 1e-9
  const money = (n) => `${n <= -0.005 ? '-' : ''}$${fmtNum(Math.abs(n), 2)}`
  const percent = rate == null ? '—' : `${rate.toFixed(2)}%`
  const status = rate == null ? '无销售额，不判断利润率' : over ? '大于 18%' : '未超过 18%'
  return {
    amount: money(amount), percent, over, loss: amount < 0,
    detail: `已扣货代费 ${money(freight)}，商品利润 ${money(amount)}，利润率 ${percent}（${status}）`,
  }
}
