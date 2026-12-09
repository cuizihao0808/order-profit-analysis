import { describe, expect, it } from 'vitest'
import { buildRoiTierTip, countRoiTiers, decideRoiTier, restockConflictTone, roiTierSummary, tierOfRoi } from '../src/lib/roiTier.js'

const row = (profit, purchase, extra = {}) => ({ units: 10, vine: 0, profit, purchase, flags: new Set(), ...extra })

describe('tierOfRoi', () => {
  it('puts the boundary values in the higher tier', () => {
    expect(tierOfRoi(0.6).id).toBe('grow')
    expect(tierOfRoi(0.5999).id).toBe('keep')
    expect(tierOfRoi(0.4).id).toBe('keep')
    expect(tierOfRoi(0.25).id).toBe('careful')
    expect(tierOfRoi(0.2499).id).toBe('stop')
    expect(tierOfRoi(-3).id).toBe('stop')
  })
})

describe('decideRoiTier', () => {
  it('sums profit and purchase across variants instead of averaging ROI', () => {
    // 单看是 200% 和 -50%，合计 (20 − 100) ÷ (10 + 200) = -38%
    const d = decideRoiTier({ members: [row(20, 10), row(-100, 200)] })
    expect(d.id).toBe('stop')
    expect(d.roi).toBeCloseTo(-80 / 210)
    expect(d.sold).toBe(2)
  })

  it('ignores variants without sales in the window', () => {
    const d = decideRoiTier({ members: [row(70, 100), undefined, row(0, 0, { units: 0 })] })
    expect(d.id).toBe('grow')
    expect(d.sold).toBe(1)
  })

  it('returns no tier when nothing sold or the window is incomplete', () => {
    expect(decideRoiTier({ members: [] })).toMatchObject({ id: '', reason: '前 90 天没有销量' })
    expect(decideRoiTier({ members: [row(70, 100)], windowReady: false })).toMatchObject({ id: '', reason: '逐日数据不满 90 天' })
  })

  it('marks the whole product as missing cost when every sold variant lacks cost', () => {
    const d = decideRoiTier({ members: [row(50, 0, { flags: new Set(['缺成本']) })] })
    expect(d).toMatchObject({ id: 'nocost', roi: null, missing: 1 })
  })

  it('keeps the tier but flags it as partial when only some variants lack cost', () => {
    const d = decideRoiTier({ members: [row(90, 100), row(30, 0, { flags: ['缺采购成本'] })] })
    expect(d).toMatchObject({ id: 'grow', partial: true, missing: 1 })
    expect(buildRoiTierTip(d, { isParent: true })).toEqual(['ROI ≥ 60%：放心补，可加量', '父体合计 前 90 天 ROI 120%', '1 个变体缺成本，ROI 偏高'])
  })

  it('does not rate new products, even with a Vine-only variant', () => {
    const d = decideRoiTier({ members: [row(-40, 20, { units: 0, vine: 3 })], category: '新品' })
    expect(d.id).toBe('new')
    expect(d.roi).toBe(-2)
  })
})

describe('roiTierSummary / buildRoiTierTip', () => {
  it('describes each state in one line', () => {
    expect(roiTierSummary('grow')).toBe('ROI ≥ 60%：放心补，可加量')
    expect(roiTierSummary('keep')).toBe('ROI 40%~60%：正常补，不加量')
    expect(roiTierSummary('careful')).toBe('ROI 25%~40%：慎补，提价或降广告后再补')
    expect(roiTierSummary('stop')).toBe('ROI < 25%：不补，清完为止')
    expect(roiTierSummary('nocost')).toBe('缺成本：补齐利润表后才能定档')
    expect(roiTierSummary('new')).toBe('新品期：不按 ROI 定档')
    expect(roiTierSummary('')).toBe('')
  })
  it('puts the tier summary first, then the product ROI', () => {
    expect(buildRoiTierTip(decideRoiTier({ members: [row(31, 100)] }))).toEqual(['ROI 25%~40%：慎补，提价或降广告后再补', '前 90 天 ROI 31%'])
  })
  it('has no ROI line when the cost is missing, and explains a missing tier', () => {
    expect(buildRoiTierTip(decideRoiTier({ members: [row(50, 0, { flags: new Set(['缺成本']) })] }))).toEqual(['缺成本：补齐利润表后才能定档'])
    expect(buildRoiTierTip(decideRoiTier({ members: [] }))).toEqual(['没有档位：前 90 天没有销量'])
  })
})

describe('restockConflictTone / countRoiTiers', () => {
  it('only warns for the two low tiers', () => {
    expect(restockConflictTone('stop')).toBe('red')
    expect(restockConflictTone('careful')).toBe('amber')
    expect(restockConflictTone('grow')).toBe('')
    expect(restockConflictTone('nocost')).toBe('')
  })
  it('counts groups per tier in display order and skips unrated ones', () => {
    expect(countRoiTiers(['stop', 'grow', '', 'grow', 'nocost'])).toEqual([
      { id: 'grow', label: '加量', count: 2 },
      { id: 'stop', label: '不补', count: 1 },
      { id: 'nocost', label: '缺成本', count: 1 },
    ])
  })
})

describe('edge inputs', () => {
  it('falls back to the lowest tier for NaN', () => {
    expect(tierOfRoi(NaN).id).toBe('stop')
  })

  it('accepts flags as a Set, as missing, and non-numeric numbers', () => {
    const withSet = { units: 2, profit: 50, purchase: 100, flags: new Set(['缺FBA费']) }
    const noFlags = { units: 'x', vine: 1, profit: 'bad', purchase: 100 }
    const d = decideRoiTier({ members: [withSet, noFlags, undefined], category: '正常' })
    expect(d).toMatchObject({ id: 'careful', sold: 2, missing: 1, partial: true, roi: 0.25 })
    expect(decideRoiTier({ members: undefined, category: '正常' }).reason).toBe('前 90 天没有销量')
  })

  it('treats a zero purchase total as missing cost', () => {
    expect(decideRoiTier({ members: [{ units: 1, profit: 5, purchase: 0, flags: [] }], category: '正常' })).toMatchObject({ id: 'nocost', roi: null })
  })

  it('buildRoiTierTip handles no decision, no reason, and new products with missing cost', () => {
    expect(buildRoiTierTip(null)).toEqual([])
    expect(buildRoiTierTip({ id: '', reason: '' })).toEqual([])
    expect(buildRoiTierTip({ id: 'new', roi: null, missing: 2, partial: false })).toEqual([roiTierSummary('new'), '2 个变体缺成本'])
    expect(buildRoiTierTip({ id: 'new', roi: null, missing: 0, partial: false })).toEqual([roiTierSummary('new')])
    expect(roiTierSummary('nope')).toBe('')
  })
})
