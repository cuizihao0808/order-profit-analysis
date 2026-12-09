import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asins, createApi, mountApp, rowOf, settle, stubBrowser } from './helpers/appHarness.js'

// 重点关注配置用测试数据，不读仓库里的真实清单
vi.mock('../src/data/focusProducts.json', () => ({ default: { 'shop-2': ['B0B1', 'B0A1'], 'shop-1': [] } }))

let api
let browser

beforeEach(() => {
  api = createApi()
  browser = stubBrowser(api)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('ASIN 工作台', () => {
  it('shows only the latest week, grouped by parent, without abandoned ASINs', async () => {
    const wrapper = await mountApp()
    expect(api.requests.map((r) => r.path)).toContain('/api/weeks/2周')
    expect(wrapper.find('.daily-tag').text()).toBe('销量/库存截至 10/11')
    // 父组按近 7 天销售额排序（组头 B0A1 200 在 B0C1 300 之后、B0B1 50 之前）；放弃的 B0D1 不显示
    expect(asins(wrapper)).toEqual(['B0C1', 'B0A1', 'B0A2', 'B0B1'])
    expect(wrapper.find('.result-count').text()).toBe('3 个父组 · 4 个 ASIN')
    // 两个变体的父组 B0P1 上方有一行父体合计；单变体的组没有
    expect(wrapper.findAll('tr.parent-summary-row .parent-summary-asin').map((a) => a.text())).toEqual(['B0P1'])
    expect(wrapper.find('tr.parent-summary-row').text()).toContain('2 个变体')
    // 只请求了最新一周，趋势还没打开
    expect(api.requests.map((r) => r.path)).not.toContain('/api/weeks/1周')
    wrapper.unmount()
  })

  it('renders alerts, restock badges and the suggested batch', async () => {
    const wrapper = await mountApp()
    const a1 = rowOf(wrapper, 'B0A1')
    expect(a1.classes()).toContain('row-need-restock')
    expect(a1.find('.focus-star').exists()).toBe(true)
    expect(a1.find('.shop-code').text()).toBe('TZH')
    // 周销 5 → 10，平滑后 6.5 件/周 ≈ 月销 28；库存位置 10 + 已下单 30 = 40 < 3 个月 + 2 周 → 发 1 个月，取 5 的倍数
    expect(a1.find('.restock-cell strong').text()).toBe('30 件')
    expect(a1.find('.restock-cell small').text()).toBe('月销 28 · 覆盖 1.4 月')
    expect(a1.find('.restock-cell').attributes('title')).toContain('库存位置 40 = FBA 10 + 本地仓 0 + 已下单 30')
    expect(rowOf(wrapper, 'B0B1').find('.restock-cell small').text()).toBe('月销 34 · 覆盖 14.6 月')
    // 三个率取每日 MCP 近 7 天，不取周快照：广告费率 20 > 15 标红，退货率 3.5 正常，空值留白不画破折号
    expect(a1.findAll('.v-bad').map((c) => c.text())).toEqual(['20.00%'])
    expect(rowOf(wrapper, 'B0A2').findAll('.v-bad').map((c) => c.text())).toEqual(['12.50%'])
    // 昨日指标纵向叠在「昨日」行，补充明细（昨广 / 30天订单日均）同三行对齐，空值留白
    expect(a1.findAll('.win-axis-label').map((c) => c.text())).toEqual(['昨日', '前7天', '前30天', '前60天', '前90天'])
    expect(a1.findAll('.win-line.win-yesterday').map((c) => c.text())).toContain('55.00%')
    expect(a1.findAll('.win-line.win-yesterday').map((c) => c.text())).toContain('3')
    expect(a1.findAll('.win-line.win-7d').map((c) => c.text())).toContain('$200.00')
    expect(a1.findAll('.win-extra-val').map((c) => c.text())).toContain('广告花费 $5.50 · 广告订单 1')
    expect(a1.findAll('.win-line').map((c) => c.text())).not.toContain('—')
    expect(a1.find('.suggest-cell').text()).toBe('30 件3 天后 · 10/17')
    expect(a1.find('.suggest-cell').attributes('title')).toContain('下一批 2026-10-17，3 天后')
    // 批次进度默认不在主表展示（可在字段设置里手动打开）
    expect(a1.find('.progress-cell').exists()).toBe(false)

    const b1 = rowOf(wrapper, 'B0B1')
    // 毛利润 / ROI 不在主表，负数只在展开行「周利润」里标红
    expect(b1.findAll('.v-bad').map((c) => c.text())).toEqual([])
    expect(b1.find('.suggest-cell').text()).toBe('8 件下周 · 10/24')
    expect(b1.find('.suggest-cell').attributes('title')).toContain('下一批 2026-10-24，下周（10 天后）')
    expect(rowOf(wrapper, 'B0A2').find('.suggest-cell').text()).toBe('计划不补')
    expect(rowOf(wrapper, 'B0C1').find('.suggest-cell').exists()).toBe(false)
    wrapper.unmount()
  })

  it('asks for a manual check on a stalled SKU instead of flagging it for restock', async () => {
    const { buildRestockBasis } = await import('../src/lib/restockRules.js')
    api.db.restockBasisOverride['shop-2::B0B1'] = buildRestockBasis(
      [30, 30, 30, 30, 0, 0, 0, 0].map((sales, i) => ({ week: `${i + 1}周`, sales })),
    )
    api.db.products.find((p) => p.asin === 'B0B1').fbaTotal = 10
    const wrapper = await mountApp()
    const b1 = rowOf(wrapper, 'B0B1')
    expect(b1.find('.restock-cell strong').text()).toBe('停滞-人工')
    expect(b1.find('.restock-flag').text()).toBe('停滞')
    expect(b1.find('.restock-cell').attributes('title')).toContain('停滞：近 4 周没有销量，人工确认是不是断货')
    expect(b1.classes()).not.toContain('row-need-restock')
    wrapper.unmount()
  })

  it('switches between the four category tabs', async () => {
    const wrapper = await mountApp()
    const switchTo = async (value) => {
      await wrapper.findAll('.view-switch input[type="radio"]').find((r) => r.element.value === value).setValue(true)
      await settle()
    }

    // 只有四个分类 Tab，重点关注 / 有补货计划 / 区间利润已去掉
    expect(wrapper.findAll('.view-switch input[type="radio"]').map((r) => r.element.value)).toEqual([
      'cat-normal',
      'cat-watch',
      'cat-new',
      'cat-abandoned',
    ])
    await switchTo('cat-normal')
    expect(asins(wrapper)).toHaveLength(4)
    // 分类 Tab：放弃的只在「放弃」Tab 显示，分类筛选胶囊隐藏
    await switchTo('cat-abandoned')
    expect(asins(wrapper)).toEqual(['B0D1'])
    expect(wrapper.findAll('.filter-chip').map((c) => c.find('.filter-chip-label').text())).not.toContain('分类')
    expect(localStorage.getItem('opa:view:v1')).toBe('cat-abandoned')
    await switchTo('cat-new')
    expect(asins(wrapper)).toEqual([])
    wrapper.unmount()
  })

  it('shows variants of one parent together and folds them', async () => {
    const wrapper = await mountApp()
    // 折叠按钮在父体合计行上，折叠后只留合计行
    const toggle = () => wrapper.find('tbody .parent-summary-row .group-chevron')
    expect(toggle().attributes('aria-expanded')).toBe('true')
    await toggle().trigger('click')
    expect(asins(wrapper)).toEqual(['B0C1', 'B0B1'])
    // 折叠只影响显示，计数仍算全部 ASIN；按浏览器记住
    expect(wrapper.find('.result-count').text()).toBe('3 个父组 · 4 个 ASIN')
    expect(JSON.parse(localStorage.getItem('opa:collapsed-groups:v1'))).toEqual(['B0P1'])
    await toggle().trigger('click')
    expect(asins(wrapper)).toEqual(['B0C1', 'B0A1', 'B0A2', 'B0B1'])

    const allBtn = () => wrapper.find('.toggle-all-groups')
    expect(allBtn().text()).toBe('折叠全部变体')
    await allBtn().trigger('click')
    expect(asins(wrapper)).toEqual(['B0C1', 'B0B1'])
    expect(allBtn().text()).toBe('展开全部变体')
    await allBtn().trigger('click')
    expect(asins(wrapper)).toHaveLength(4)

    // 点合计行空白处也能折叠；合计行勾选框选中整组
    await wrapper.find('tbody .parent-summary-row td.num, tbody .parent-summary-row td:nth-child(3)').trigger('click')
    expect(asins(wrapper)).toEqual(['B0C1', 'B0B1'])
    await wrapper.find('tbody .parent-summary-row .select-col input').setValue(true)
    expect(wrapper.find('.selbar').text()).toContain('已选 2 个 ASIN')
    wrapper.unmount()
  })

  it('animates folding: variant rows stay while collapsing, then are removed', async () => {
    const wrapper = await mountApp()
    const original = window.matchMedia
    const originalAnimate = Element.prototype.animate
    window.matchMedia = () => ({ matches: false })
    // jsdom 没有 Web Animations：给一个立刻结束的假动画
    const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel() {} }))
    Element.prototype.animate = animate
    Element.prototype.getAnimations ??= () => []
    try {
      const toggle = () => wrapper.find('tbody .parent-summary-row .group-chevron')
      expect(wrapper.findAll('tbody tr[data-variant-of="B0P1"]')).toHaveLength(2)
      await toggle().trigger('click')
      // 收起：箭头立刻转过去，子体行播完动画才移除
      expect(toggle().attributes('aria-expanded')).toBe('false')
      expect(animate).toHaveBeenCalled()
      await settle()
      expect(asins(wrapper)).toEqual(['B0C1', 'B0B1'])

      animate.mockClear()
      await toggle().trigger('click')
      await settle()
      expect(animate).toHaveBeenCalled()
      expect(asins(wrapper)).toHaveLength(4)
    } finally {
      window.matchMedia = original
      Element.prototype.animate = originalAnimate
      wrapper.unmount()
    }
  })

  it('filters by search text across ASIN and product name', async () => {
    const wrapper = await mountApp()
    await wrapper.find('.top-search input').setValue('垫高')
    expect(asins(wrapper)).toEqual(['B0A1', 'B0A2'])
    await wrapper.find('.filter-reset').trigger('click')
    expect(asins(wrapper)).toHaveLength(4)
    wrapper.unmount()
  })

  it('expands a row into detail tabs, marks a batch shipped and saves invoice text', async () => {
    const wrapper = await mountApp()
    // 点勾选框不展开，点行里的空白单元格才展开
    await rowOf(wrapper, 'B0A1').find('.select-col input').trigger('click')
    expect(wrapper.find('.inventory-detail-grid').exists()).toBe(false)
    await rowOf(wrapper, 'B0A1').find('td.num').trigger('click')
    expect(rowOf(wrapper, 'B0A1').find('.row-expand-caret').classes()).toContain('open')
    const tabs = () => wrapper.findAll('.detail-tab')
    expect(tabs().map((t) => t.text())).toEqual(['库存详情', '周利润', '8 周趋势', '补货批次', '发票获取'])
    expect(wrapper.find('.inventory-detail-grid').text()).toContain('静态补货30')
    expect(wrapper.find('.inventory-detail-grid').text()).toContain('静态月销月销 28 · 覆盖 1.4 月')

    // 周利润：最新一周在上，按周看毛利润 / ROI
    await tabs()[1].trigger('click')
    await settle()
    const weekRows = wrapper.findAll('.profit-table tbody tr').map((tr) => tr.findAll('td').map((td) => td.text()))
    expect(weekRows.map((r) => r[0])).toEqual(['2周10-04~10-10', '1周09-27~10-03'])
    expect(weekRows[0].slice(1, 7)).toEqual(['10', '$100.00', '$50.00', '—', '$20.00', '2.50'])

    await tabs()[2].trigger('click')
    await settle()
    expect(wrapper.find('.ad-board').text()).toContain('广告表现看板')
    expect(wrapper.find('.ad-board').text()).toContain('09/12–10/11')
    expect(wrapper.findAll('.ad-board .ad-card')).toHaveLength(10)
    expect(wrapper.find('.ad-board').text()).toContain('80,054')
    expect(wrapper.find('.ad-board').text()).toContain('32.18%')
    expect(wrapper.find('.trend-panel').text()).toContain('+100.0%')
    expect(wrapper.find('.trend-notes').text()).toContain('2周10整箱')

    await tabs()[3].trigger('click')
    await wrapper.find('.pd-batch').trigger('click')
    await settle()
    expect(api.calls('PUT', '/api/replenishment/shipped')[0].entries).toEqual([{ asin: 'B0A1', date: '2026-10-17' }])
    expect(rowOf(wrapper, 'B0A1').find('.suggest-cell').text()).toBe('20 件下周 · 10/24')

    // 没有补货计划的行，补货批次 Tab 不可用，自动退回库存详情
    await rowOf(wrapper, 'B0C1').find('td.num').trigger('click')
    expect(tabs()[3].attributes('disabled')).toBeDefined()
    expect(wrapper.find('.inventory-detail-grid').exists()).toBe(true)

    await tabs()[4].trigger('click')
    const invoice = () => wrapper.find('.invoice-status-input')
    expect(invoice().element.value).toBe('')
    await invoice().setValue('已联系供应商\n等待开票')
    await invoice().trigger('blur')
    await settle()
    expect(api.calls('PUT', '/api/products/B0C1')).toEqual([
      { invoiceStatus: '已联系供应商\n等待开票', shopId: 'shop-1' },
    ])
    await tabs()[0].trigger('click')
    await tabs()[4].trigger('click')
    expect(invoice().element.value).toBe('已联系供应商\n等待开票')
    wrapper.unmount()
  })

  it('shows the batch bar only while rows are selected', async () => {
    const wrapper = await mountApp()
    expect(wrapper.find('.selbar').exists()).toBe(false)
    await rowOf(wrapper, 'B0A1').find('input[type=checkbox]').setValue(true)
    await rowOf(wrapper, 'B0B1').find('input[type=checkbox]').setValue(true)
    expect(wrapper.find('.selbar').text()).toContain('已选 2 个 ASIN')

    await wrapper.findAll('.selbar-btn').find((b) => b.text() === '复制 ASIN').trigger('click')
    await settle()
    expect(browser.writeText).toHaveBeenCalledWith('B0A1\nB0B1')

    await wrapper.find('.selbar-close').trigger('click')
    expect(wrapper.find('.selbar').exists()).toBe(false)
    wrapper.unmount()
  })
})
