import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FilterChip from '../src/components/FilterChip.vue'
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
    expect(wrapper.find('.daily-tag').text()).toBe('销量/库存截止至 10/12 00:00')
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
    // 静态补货 v14 起默认隐藏，这里打开来测
    localStorage.setItem('opa:dev-session:v1', 'test') // 同一会话，挂载时不清本地配置
    localStorage.setItem('opa:column-config:v14', JSON.stringify([{ name: '静态补货', visible: true }]))
    const wrapper = await mountApp()
    const tipOf = async (cell) => {
      await cell.trigger('mouseenter')
      const text = document.querySelector('.tier-tip')?.textContent || ''
      await cell.trigger('mouseleave')
      return text
    }
    const a1 = rowOf(wrapper, 'B0A1')
    expect(a1.classes()).toContain('row-need-restock')
    expect(a1.find('.focus-star').exists()).toBe(true)
    expect(a1.find('.shop-code').text()).toBe('TZH')
    // 周销 5 → 10，平滑后 6.5 件/周 ≈ 月销 28；库存位置 10 + 已下单 30 = 40 < 3 个月 + 2 周 → 发 1 个月，取 5 的倍数
    expect(a1.find('.restock-cell strong').text()).toBe('补 30 件')
    expect(a1.find('.restock-cell small').text()).toBe('月销 28 · 覆盖 1.4 月')
    expect(a1.find('.restock-cell').attributes('title')).toContain('库存位置 40 = FBA 10 + 本地仓 0 + 已下单 30')
    expect(rowOf(wrapper, 'B0B1').find('.restock-cell small').text()).toBe('月销 34 · 覆盖 14.6 月')
    // 够用的行第一行写「够用」（淡灰），不再挂下滑 / 爆量这些提示
    expect(rowOf(wrapper, 'B0B1').find('.restock-ok').text()).toBe('够用')
    expect(rowOf(wrapper, 'B0B1').find('.restock-flag').exists()).toBe(false)
    // 三个率取每日 MCP 近 7 天，不取周快照：广告费率 20 > 15 标红，退货率 3.5 正常，空值留白不画破折号
    expect(a1.findAll('.v-bad').map((c) => c.text())).toEqual(['20.00%'])
    expect(rowOf(wrapper, 'B0A2').findAll('.v-bad').map((c) => c.text())).toEqual(['12.50%'])
    // 昨日指标纵向叠在「昨日」行，「广告 · 订单」列每个窗口一行：花费 / 广告单 / 自然单，空值留白
    expect(a1.findAll('.win-axis-label').map((c) => c.text())).toEqual(['昨日', '前7天', '前30天', '前60天', '前90天'])
    expect(a1.findAll('.win-line.win-yesterday').map((c) => c.text())).toContain('55.00%')
    expect(a1.findAll('.win-line.win-yesterday').map((c) => c.text())).toContain('3')
    expect(a1.findAll('.win-line.win-7d').map((c) => c.text())).toContain('$200.00')
    const yExtra = a1.find('.win-extra-line.win-yesterday')
    expect(yExtra.find('.win-extra-win').text()).toBe('昨日')
    expect(yExtra.findAll('.win-extra-cell').map((c) => c.text()).slice(0, 2)).toEqual(['$5.50', '1'])
    expect(a1.findAll('.win-line').map((c) => c.text())).not.toContain('—')
    // 建议补货：日均 2 × 72 天（到下一班 12/10 落地 + 15 天）− 现货 10 → 135；现货 10/19 就卖完，比 12/03 落地早 → 红
    expect(a1.find('.suggest-cell .suggest-head').text()).toBe('本周发135 件')
    expect(a1.findAll('.suggest-cell .conclusion-line').map((l) => l.text()).slice(0, 2)).toEqual(['10/19 断货', '海运来不及'])
    expect(a1.find('.suggest-cell').classes()).toContain('tone-bad')
    const a1Tip = await tipOf(a1.find('.suggest-cell'))
    expect(a1Tip).toContain('10/17 交货 → 12/03 落地，要补到 12/25')
    expect(a1Tip).toContain('还差 105 件未下单')
    // 批次进度默认不在主表展示（可在字段设置里手动打开）
    expect(a1.find('.progress-cell').exists()).toBe(false)

    const b1 = rowOf(wrapper, 'B0B1')
    // 毛利润 / ROI 不在主表，负数只在展开行「周利润」里标红
    expect(b1.findAll('.v-bad').map((c) => c.text())).toEqual([])
    // 季节系数：12 月指数 2，落地时 ×2
    const b1Tip = await tipOf(b1.find('.suggest-cell'))
    expect(b1Tip).toContain('季节系数：现在 ×1.00，落地时 ×2.00')
    expect(b1Tip).toContain('依据：测试词')
    expect(rowOf(wrapper, 'B0A2').find('.suggest-cell').text()).toBe('没销量前 21 天没卖')
    expect(await tipOf(rowOf(wrapper, 'B0A2').find('.suggest-cell'))).not.toContain('点开看之后几班')
    wrapper.unmount()
  })

  it('asks for a manual check on a stalled SKU instead of flagging it for restock', async () => {
    const { buildRestockBasis } = await import('../src/lib/restockRules.js')
    api.db.restockBasisOverride['shop-2::B0B1'] = buildRestockBasis(
      [30, 30, 30, 30, 0, 0, 0, 0].map((sales, i) => ({ week: `${i + 1}周`, sales })),
    )
    api.db.products.find((p) => p.asin === 'B0B1').fbaTotal = 10
    localStorage.setItem('opa:dev-session:v1', 'test') // 同一会话，挂载时不清本地配置
    localStorage.setItem('opa:column-config:v14', JSON.stringify([{ name: '静态补货', visible: true }]))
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

  it('keeps the table when every shown group is a folded parent summary', async () => {
    const wrapper = await mountApp()
    // 筛到只剩一个多变体父体，再全部折叠：表头和合计行都要还在，不能变成「没有数据」
    await wrapper.find('.top-search input').setValue('垫高')
    await wrapper.find('.toggle-all-groups').trigger('click')
    await settle()
    expect(asins(wrapper)).toEqual([])
    expect(wrapper.find('.empty').exists()).toBe(false)
    expect(wrapper.find('.main-table thead').exists()).toBe(true)
    expect(wrapper.findAll('tbody .parent-summary-row')).toHaveLength(1)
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

  it('keeps a parent group whole when only some variants match a row filter, dimming the misses', async () => {
    const wrapper = await mountApp()
    // 搜 B0A1：同父体的 B0A2 没命中也整组显示，但变淡
    await wrapper.find('.top-search input').setValue('B0A1')
    expect(asins(wrapper)).toEqual(['B0A1', 'B0A2'])
    expect(rowOf(wrapper, 'B0A1').classes()).not.toContain('row-filter-miss')
    expect(rowOf(wrapper, 'B0A2').classes()).toContain('row-filter-miss')
    await wrapper.find('.filter-reset').trigger('click')

    // 补货选「已下单」：只有 B0A1 有已下单，B0A2 跟着整组显示
    const chip = wrapper.findAllComponents(FilterChip).find((c) => c.props('label') === '补货')
    chip.vm.$emit('update:modelValue', 'ordered')
    await settle()
    expect(asins(wrapper)).toEqual(['B0A1', 'B0A2'])
    expect(rowOf(wrapper, 'B0A1').classes()).not.toContain('row-filter-miss')
    expect(rowOf(wrapper, 'B0A2').classes()).toContain('row-filter-miss')
    expect(wrapper.find('tr.parent-summary-row').text()).toContain('2 个变体')

    // 不开筛选时没有变淡的行
    await wrapper.find('.filter-reset').trigger('click')
    expect(wrapper.findAll('tr.row-filter-miss')).toHaveLength(0)
    wrapper.unmount()
  })

  it('does not remember the supply filter between visits', async () => {
    localStorage.setItem('opa:supply-filter:v1', 'ordered')
    const wrapper = await mountApp()
    const chip = wrapper.findAllComponents(FilterChip).find((c) => c.props('label') === '补货')
    expect(chip.props('modelValue')).toBe('__all__')
    expect(localStorage.getItem('opa:supply-filter:v1')).toBeNull()
    expect(wrapper.findAllComponents(FilterChip).map((c) => c.props('label'))).not.toContain('库存健康')
    wrapper.unmount()
  })

  it('warns about to-do groups hidden by filters and jumps to them', async () => {
    const wrapper = await mountApp()
    // 不开筛选时，要处理的都在眼前，没有提示
    expect(wrapper.find('.attention-bar').exists()).toBe(false)
    // 补货下拉每项带数量：B0A1 月销 40、FBA 没货 → 断货风险
    const chip = wrapper.findAllComponents(FilterChip).find((c) => c.props('label') === '补货')
    const labels = chip.props('options').map((o) => o.label)
    expect(labels).toContain('断货风险 1')
    expect(labels).toContain('待处理 1')

    // 搜 B0C1 把 B0P1 组藏起来 → 提示条出现
    await wrapper.find('.top-search input').setValue('B0C1')
    await settle()
    const bar = wrapper.find('.attention-bar')
    expect(bar.text()).toContain('筛选外还有 1 个父体要处理')
    expect(bar.text()).toContain('断货风险 1')

    // 点「查看本 Tab」：清掉搜索，补货切到「待处理」
    await bar.find('.attention-bar-btn').trigger('click')
    await settle()
    expect(chip.props('modelValue')).toBe('attention')
    expect(asins(wrapper)).toEqual(['B0A1', 'B0A2'])
    expect(rowOf(wrapper, 'B0A2').classes()).toContain('row-filter-miss')
    expect(wrapper.find('.attention-bar').exists()).toBe(false)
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
    expect(tabs().map((t) => t.text())).toEqual(['库存详情', '周利润', '8 周趋势', '建议补货', '发票获取'])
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
    const sim = wrapper.find('.sim-detail')
    expect(sim.findAll('.pd-batch').map((b) => b.find('.pd-batch-key').text()).slice(0, 3)).toEqual(['10/17 本周', '10/24', '10/31'])
    expect(sim.find('.pd-batch.now strong').text()).toBe('135')
    expect(sim.find('.pd-batch.gap small').text()).toBe('落地前断货')
    expect(sim.find('.sim-notes').text()).toContain('日均基线 2.0')

    // 没销量算不了的行，建议补货 Tab 不可用，自动退回库存详情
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
