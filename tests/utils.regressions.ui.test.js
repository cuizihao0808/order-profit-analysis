/**
 * 复制、趋势周加载的回归用例（2026-12-10 排查）。
 */
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeClipboard } from '../src/utils/clipboard.js'
import { useTrendWeeks } from '../src/composables/useTrendWeeks.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete document.execCommand
})

describe('writeClipboard', () => {
  it('Clipboard API 被拒（没权限 / 没聚焦）时退回 execCommand，之前直接失败', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => Promise.reject(new Error('NotAllowedError'))) },
      configurable: true,
    })
    document.execCommand = vi.fn(() => true)
    await writeClipboard('B0A1')
    expect(document.execCommand).toHaveBeenCalledWith('copy')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('execCommand 也失败时抛错，调用方不会误报「已复制」', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    document.execCommand = vi.fn(() => false)
    await expect(writeClipboard('B0A1')).rejects.toThrow('复制失败')
    expect(document.querySelector('textarea')).toBeNull()
  })
})

describe('useTrendWeeks', () => {
  it('某一周网络失败不抛未处理的错误，加载到的周照常用，下次再拉缺的', async () => {
    const weeks = ref([{ id: '2周' }, { id: '1周' }])
    let fail = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (decodeURIComponent(url).endsWith('/1周')) {
          if (fail) throw new Error('断网')
        }
        return { ok: true, json: async () => ({ rows: [], from: url }) }
      }),
    )
    const t = useTrendWeeks(weeks)
    await expect(t.ensureTrendWeeks()).resolves.toBeUndefined()
    expect(t.trendWeeks.value.map((w) => w.id)).toEqual(['2周'])
    expect(t.trendReady.value).toBe(false)
    expect(t.trendLoading.value).toBe(false)
    fail = false
    await t.ensureTrendWeeks()
    expect(t.trendWeeks.value.map((w) => w.id)).toEqual(['1周', '2周'])
  })
})
