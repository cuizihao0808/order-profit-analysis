import { expect, it } from 'vitest'
import { productProfit } from '../src/lib/productProfit.js'

const costs = { A: { unitCostCny: 11, forwarderUnitCny: 3.3, firstLegCny: 10 } }
const a = { key: 'A', units: 4, revenue: 100, profit: 20, flags: [] }

it('只扣独立货代费，恰好 18% 不标绿，显示舍入不改变判断', () => {
  expect(productProfit([a], costs)).toMatchObject({ amount: '$18.00', percent: '18.00%', over: false })
  expect(productProfit([{ ...a, revenue: 99.99 }], costs)).toMatchObject({ percent: '18.00%', over: true })
  expect(productProfit([{ ...a, revenue: 100.01 }], costs).over).toBe(false)
})

it('父体按销售额加权，包含仅有费用的变体，缺成本时不判定', () => {
  const b = { ...a, key: 'B', revenue: 0, units: 0, profit: -2 }
  expect(productProfit([a, b, undefined], costs)).toMatchObject({ amount: '$16.00', percent: '16.00%', over: false })
  expect(productProfit([b], costs)).toMatchObject({ amount: '-$2.00', percent: '—', over: null, loss: true })
  expect(productProfit([a, { ...b, units: 1 }], costs).reason).toBe('缺采购成本')
  expect(productProfit([a], { A: { unitCostCny: 2, firstLegCny: 1 } }).reason).toBe('缺货代费')
  expect(productProfit([{ ...a, flags: ['缺FBA费'] }], costs).reason).toBe('缺FBA费')
  expect(productProfit([undefined], costs)).toBeNull()
})
