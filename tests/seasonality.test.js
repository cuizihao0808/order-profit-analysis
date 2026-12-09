import { describe, expect, it } from 'vitest'
import { analyzeFamily, analyzeKeyword, buildSeasonality, controlLevels } from '../scripts/seasonality.mjs'

const AS_OF = '2026-12-05'
/** 60 个周六（新 → 旧），rankOf(日期, 距今周数) 给排名，返回 null 表示那周不在榜 */
function weekly(rankOf) {
  const out = []
  for (let age = 0; age < 60; age++) {
    const d = new Date(Date.parse(`${AS_OF}T00:00:00Z`) - age * 7 * 86400000).toISOString().slice(0, 10)
    const r = rankOf(d, age)
    if (r != null) out.push([d, r])
  }
  return { found: true, weekly: out }
}
const month = (d) => new Date(Date.parse(d) - 3 * 86400000).getUTCMonth() + 1
/** 12 月搜索量是平时的 2 倍：排名 = 基准 × 2^(-1/0.8) */
const decemberPeak = (base) => weekly((d) => (month(d) === 12 ? Math.round(base * 2 ** -1.25) : base))

describe('seasonality script', () => {
  it('turns ranks into a normalised month index', () => {
    const a = analyzeKeyword(decemberPeak(10000), { asOf: AS_OF, control: new Map() })
    expect(a.usable).toBe(true)
    expect(a.yoy).toBeCloseTo(1, 1)
    expect(a.index[12] / a.index[6]).toBeCloseTo(2, 1)
  })

  it('rejects sparse, missing and boom-bust keywords', () => {
    const ctx = { asOf: AS_OF, control: new Map() }
    expect(analyzeKeyword({ found: false, weekly: [] }, ctx)).toMatchObject({ usable: false, reason: '不在 ABA 榜' })
    expect(analyzeKeyword(weekly((d, age) => (age < 10 ? 500 : null)), ctx).reason).toBe('60 周只在榜 10 周')
    // 一年冷了 100 倍
    const boom = analyzeKeyword(weekly((d, age) => (age < 20 ? 1000 * 316 : 1000)), ctx)
    expect(boom.usable).toBe(false)
    expect(boom.reason).toContain('爆款涨退潮')
    // 去年同期不在榜
    expect(analyzeKeyword(weekly((d, age) => (age < 50 ? 500 : null)), ctx).reason).toBe('缺去年同期数据')
  })

  it('undoes the gift-season squeeze on Nov/Dec with control words', () => {
    // 对照词 12 月排名被挤低（搜索量看起来只剩一半），产品词也一样被挤 → 扣完后 12 月不再显得冷
    const squeezed = (base) => weekly((d) => (month(d) === 12 ? Math.round(base * 2 ** 1.25) : base))
    const control = controlLevels({ keywords: { c: squeezed(300) } }, ['c', 'missing'])
    const a = analyzeKeyword(squeezed(8000), { asOf: AS_OF, control })
    expect(a.index[12]).toBeCloseTo(1, 1)
    expect(controlLevels({ keywords: {} }, ['x']).size).toBe(0)
  })

  it('blends product and host words and derives host momentum', () => {
    const raw = {
      dataAsOf: AS_OF,
      keywords: {
        p: decemberPeak(20000),
        // 主体词最近 4 周比去年同期热一倍，前 4 周和去年持平 → 动量 √2 夹到 1.3
        h: weekly((d, age) => (age < 4 ? Math.round(5000 * 2 ** -1.25) : 5000)),
        bad: { found: false, weekly: [] },
      },
    }
    const res = analyzeFamily({ product: ['p', 'bad'], host: ['h'] }, raw, { asOf: AS_OF, control: new Map() })
    expect(res.hostMomentum).toBe(1.3)
    expect(res.monthIndex[12]).toBeGreaterThan(res.monthIndex[6])
    expect(res.note).toContain('主体「h」')
    expect(res.note).toContain('未用：bad（不在 ABA 榜）')

    const none = analyzeFamily({ product: [], host: [] }, raw, { asOf: AS_OF, control: new Map() })
    expect(none).toMatchObject({ monthIndex: null, hostMomentum: 1, note: '没有能用的关键词，按 ×1' })
  })

  it('writes one entry per ASIN with the manual baseline carried over', () => {
    const raw = { dataAsOf: AS_OF, keywords: { p: decemberPeak(20000), c: decemberPeak(300) } }
    const out = buildSeasonality(
      {
        control: ['c'],
        families: [
          { id: 'f1', asins: ['TZH::A', 'TZH::B'], product: ['p'], host: [] },
          { id: 'f2', asins: ['TZH::C'], product: [], host: [], baseline: { daily: 28, note: '人工' } },
        ],
      },
      raw,
      '2026-12-09',
    )
    expect(out.updatedAt).toBe('2026-12-09')
    expect(out.abaAsOf).toBe(AS_OF)
    expect(Object.keys(out.items)).toEqual(['TZH::A', 'TZH::B', 'TZH::C'])
    expect(out.items['TZH::A'].family).toBe('f1')
    expect(out.items['TZH::C'].baseline).toEqual({ daily: 28, note: '人工' })
    expect(out.items['TZH::A'].baseline).toBeUndefined()
  })
})
