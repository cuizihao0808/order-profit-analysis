/**
 * 2026-12-10 排查修掉的页面 bug 回归用例。
 */
import { NDropdown } from 'naive-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CZH, TZH, asins, createApi, mountApp, rowOf, settle, stubBrowser } from './helpers/appHarness.js'

let api
let browser

beforeEach(() => {
  api = createApi()
  browser = stubBrowser(api)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 记住一个店铺筛选（同时写上开发会话号，不然挂载时会当成服务器重启清掉 opa: 缓存） */
function rememberShop(name) {
  localStorage.setItem('opa:dev-session:v1', 'test')
  localStorage.setItem('opa:shop-filter:v1', name)
}

const emptyText = (wrapper) => wrapper.find('.table-wrap .empty').text()

/** 95 天有销量、金额已收敛的逐日数据：B0A1 / B0A2 有成本（利润率很高 → 正常补），B0B1 没成本 */
function withNinetyDays() {
  api.db.dailyFacts = {
    ...api.db.dailyFacts,
    days: Array.from({ length: 95 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 9, 11 - i)).toISOString().slice(0, 10)
      return {
        date,
        sales: { settled: true },
        items: {
          'TZH::B0A1': { units: 1, amount: 30 },
          'TZH::B0A2': { units: 1, amount: 30 },
          'TZH::B0B1': { units: 1, amount: 10 },
        },
      }
    }),
    costs: {
      items: {
        'TZH::B0A1': { unitCostCny: 33, fbaOffPeak: 5, fbaPeak: 5 },
        'TZH::B0A2': { unitCostCny: 33, fbaOffPeak: 5, fbaPeak: 5 },
      },
    },
  }
}

const tierButtons = (wrapper) => wrapper.findAll('.tier-filter button')

describe('档位筛选', () => {
  it('搜索筛到 0 个时档位筛选不丢：按钮还在（显示 0）、结果为空，清掉搜索后仍只看这一档', async () => {
    withNinetyDays()
    const wrapper = await mountApp()
    const add = () => tierButtons(wrapper).find((b) => b.text().includes('正常补'))
    expect(add()).toBeTruthy()
    await add().trigger('click')
    expect(asins(wrapper)).toEqual(['B0A1', 'B0A2'])

    // 之前：搜 B0B1 会把档位重置成「全部」，B0B1 冒出来
    await wrapper.find('.top-search input').setValue('B0B1')
    await settle()
    expect(asins(wrapper)).toEqual([])
    expect(add().classes()).toContain('on')
    expect(add().text()).toContain('0')

    await wrapper.find('.top-search input').setValue('')
    await settle()
    expect(asins(wrapper)).toEqual(['B0A1', 'B0A2'])
    wrapper.unmount()
  })

  it('换到没有这一档的 Tab 时退回全部', async () => {
    withNinetyDays()
    const wrapper = await mountApp()
    await tierButtons(wrapper).find((b) => b.text().includes('正常补')).trigger('click')
    await wrapper.findAll('.view-switch input[type="radio"]').find((r) => r.element.value === 'cat-abandoned').setValue(true)
    await settle()
    expect(asins(wrapper)).toEqual(['B0D1'])
    expect(tierButtons(wrapper).some((b) => b.classes().includes('on'))).toBe(false)
    wrapper.unmount()
  })
})

describe('店铺筛选', () => {
  it('记住的店铺已经不存在：退回全部，表不再是空的', async () => {
    rememberShop('已删除的店')
    const wrapper = await mountApp()
    expect(asins(wrapper)).toHaveLength(4)
    expect(localStorage.getItem('opa:shop-filter:v1')).toBe('__all__')
    wrapper.unmount()
  })

  it('改名正在筛选的店铺，筛选跟着改名', async () => {
    rememberShop(CZH)
    const wrapper = await mountApp()
    expect(asins(wrapper)).toEqual(['B0C1'])
    // 直接走组件里的保存：模拟编辑表单
    const vm = wrapper.vm.$.setupState
    vm.shopEditingId = 'shop-1'
    vm.shopForm = { name: 'CZH-改名', country: '', note: '' }
    // 模拟服务端改名后 GET /shops 返回新名字
    await vm.saveShop()
    await settle()
    expect(api.db.shops.find((s) => s.id === 'shop-1').name).toBe('CZH-改名')
    expect(vm.shopFilter).toBe('CZH-改名')
    wrapper.unmount()
  })
})

describe('加载状态', () => {
  it('加载中显示「正在加载」，不会被记住的店铺筛选改成「还没有周数据」', async () => {
    rememberShop(TZH)
    let release
    const gate = new Promise((r) => (release = r))
    const original = api.fetchMock.getMockImplementation()
    api.fetchMock.mockImplementation((url, init) =>
      String(url).startsWith('/api/weeks') ? gate.then(() => original(url, init)) : original(url, init),
    )
    const wrapper = await mountApp()
    expect(emptyText(wrapper)).toBe('正在加载…')
    release()
    await settle()
    expect(asins(wrapper).length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('网络失败时显示加载失败的原因', async () => {
    const original = api.fetchMock.getMockImplementation()
    api.fetchMock.mockImplementation((url, init) =>
      String(url) === '/api/products' ? Promise.reject(new Error('断网了')) : original(url, init),
    )
    const wrapper = await mountApp()
    expect(emptyText(wrapper)).toBe('加载失败：断网了，请刷新重试')
    wrapper.unmount()
  })

  it('最新一周快照读不到：提示读取失败，而不是「当前筛选条件下没有数据」', async () => {
    delete api.db.snapshots['2周']
    const wrapper = await mountApp()
    expect(emptyText(wrapper)).toBe('最新一周数据读取失败，请刷新重试')
    wrapper.unmount()
  })
})

describe('批量改分类', () => {
  it('有保存失败的：提示成功 / 失败个数，失败的保留勾选，不弹 alert', async () => {
    const wrapper = await mountApp()
    await rowOf(wrapper, 'B0B1').find('input[type=checkbox]').setValue(true)
    await rowOf(wrapper, 'B0C1').find('input[type=checkbox]').setValue(true)
    api.fail.add('PUT /api/products/B0B1')
    wrapper.find('.selbar').findComponent(NDropdown).vm.$emit('select', '观望')
    await settle()
    expect(wrapper.find('.toast').text()).toContain('成功 1 个，失败 1 个：B0B1')
    expect(browser.alert).not.toHaveBeenCalled()
    expect(wrapper.find('.selbar').text()).toContain('已选 1 个 ASIN')
    // 成功的 B0C1 离开「正常」Tab，失败的 B0B1 回滚后还在
    expect(asins(wrapper)).toEqual(['B0A1', 'B0A2', 'B0B1'])
    wrapper.unmount()
  })

  it('回滚只还原这次改的字段，期间保存成功的别的字段不被抹掉', async () => {
    const wrapper = await mountApp()
    const vm = wrapper.vm.$.setupState
    // 第一个请求挂着，期间改另一个字段并保存成功，然后第一个失败
    let rejectFirst
    const original = api.fetchMock.getMockImplementation()
    api.fetchMock.mockImplementationOnce(
      () => new Promise((_, reject) => (rejectFirst = reject)),
    )
    const first = vm.patchProduct('B0B1', { name: '改坏了' }, { shopId: 'shop-2' })
    api.fetchMock.mockImplementation(original)
    await vm.patchProduct('B0B1', { localWarehouse: 9 }, { shopId: 'shop-2' })
    rejectFirst(new Error('超时'))
    expect(await first).toBe(false)
    const p = vm.products.find((x) => x.asin === 'B0B1')
    expect(p.name).toBe('收纳包')
    expect(p.localWarehouse).toBe(9)
    wrapper.unmount()
  })
})

describe('周备注', () => {
  it('一条备注保存失败只回滚它自己，别的 ASIN 刚存的备注留着', async () => {
    const wrapper = await mountApp()
    const vm = wrapper.vm.$.setupState
    let rejectFirst
    const original = api.fetchMock.getMockImplementation()
    api.fetchMock.mockImplementationOnce(() => new Promise((_, reject) => (rejectFirst = reject)))
    const first = vm.patchWeekNote('B0C1', '会失败')
    api.fetchMock.mockImplementation(original)
    await vm.patchWeekNote('B0B1', '存上了')
    rejectFirst(new Error('超时'))
    await first
    expect(vm.currentWeek.notes.B0B1).toBe('存上了')
    expect(vm.currentWeek.notes.B0C1).toBeUndefined()
    expect(vm.currentWeek.notes.B0A1).toBe('10整箱')
    wrapper.unmount()
  })
})

it('ROI 后按五个周期显示商品利润，父体按合计判断，缺价不标绿', async () => {
  withNinetyDays()
  api.db.dailyMeta.windows.yesterday = ['2026-10-11', '2026-10-11']
  const costs = api.db.dailyFacts.costs.items
  costs['TZH::B0A1'].forwarderUnitCny = 6.6
  costs['TZH::B0A2'].forwarderUnitCny = 79.2
  const wrapper = await mountApp()
  expect(wrapper.find('th.col-roi + th.col-profit').text()).toContain('大于 18%')
  const a = rowOf(wrapper, 'B0A1').findAll('.profit-line')
  expect(a.map((line) => line.find('.profit-amount').text())).toEqual(['$14.50', '$101.50', '$435.00', '$870.00', '$1,305.00'])
  expect(a[1].find('.profit-over').text()).toContain('48.33%')
  expect(a[1].attributes('title')).toContain('已扣货代费 $7.00')
  expect(rowOf(wrapper, 'B0A2').find('.profit-under').text()).toBe('11.67%')
  expect(rowOf(wrapper, 'B0B1').find('.profit-unknown').text()).toBe('缺成本')
  const parent = wrapper.find('.parent-summary-row .profit-line.win-7d')
  expect(parent.find('.profit-amount').text()).toBe('$126.00')
  expect(parent.find('.profit-over').text()).toContain('30.00%')
  wrapper.unmount()
})
