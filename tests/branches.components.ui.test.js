/**
 * 补分支覆盖：组件里此前没测到的状态（落地前断货 / 春节前末班、空周利润、缺标签的计划、整批已发完、广告成本偏高）。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import AdPerformanceBoard from '../src/components/AdPerformanceBoard.vue'
import PlanDetail from '../src/components/PlanDetail.vue'
import PlanOverview from '../src/components/PlanOverview.vue'
import RestockSimDetail from '../src/components/RestockSimDetail.vue'
import WeeklyProfitPanel from '../src/components/WeeklyProfitPanel.vue'
import { buildShippingSummary } from '../src/lib/replenishmentPlan.js'
import { buildSeries } from '../src/lib/trendMetrics.js'

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

const global = {}

describe('RestockSimDetail', () => {
  const batch = (extra) => ({ coverTo: '2027-03-01', factor: 1, qty: 0, beforeLanding: 10, lastBeforeBlackout: false, ...extra })

  it('标出落地前断货、春节前末班，其余显示落地日；说明行过滤掉空行和「点开看之后几班」', () => {
    const sim = {
      batches: [
        batch({ date: '2026-12-12', landing: '2027-01-28', qty: 0, beforeLanding: -5.4 }),
        batch({ date: '2027-01-16', landing: '2027-03-04', qty: 40, lastBeforeBlackout: true, factor: 1.2 }),
        batch({ date: '2027-02-27', landing: '2027-04-15', qty: 20 }),
        batch({ date: '2027-03-06', landing: '', qty: 15 }),
      ],
    }
    const wrapper = mount(RestockSimDetail, { global, props: { sim, title: '第一行\n\n点开看之后几班\n第二行' } })
    const chips = wrapper.findAll('.pd-batch')
    expect(chips).toHaveLength(4)
    expect(chips[0].classes()).toEqual(expect.arrayContaining(['now', 'gap']))
    expect(chips[0].find('.pd-batch-key').text()).toBe('12/12 本周')
    expect(chips[0].find('strong').text()).toBe('—')
    expect(chips[0].find('small').text()).toBe('落地前断货')
    expect(chips[0].attributes('title')).toContain('落地前一天库存约 -5')

    expect(chips[1].classes()).not.toContain('gap')
    expect(chips[1].classes()).not.toContain('now')
    expect(chips[1].find('strong').text()).toBe('40')
    expect(chips[1].find('small').text()).toBe('春节前末班')
    expect(chips[1].attributes('title')).toContain('落地时季节系数 ×1.20')

    expect(chips[2].find('small').text()).toBe('落地 04/15')
    expect(chips[3].find('small').text()).toBe('落地 —')

    expect(wrapper.findAll('.sim-notes li').map((li) => li.text())).toEqual(['第一行', '第二行'])
  })

  it('没有批次、没有说明时什么都不列', () => {
    const wrapper = mount(RestockSimDetail, { global, props: { sim: {} } })
    expect(wrapper.findAll('.pd-batch')).toHaveLength(0)
    expect(wrapper.findAll('.sim-notes li')).toHaveLength(0)
  })
})

describe('WeeklyProfitPanel', () => {
  const COLUMNS = ['ASIN', '店铺', '销量', '销售额', '毛利润', '广告费率', '采购成本', '退款率']
  const week = (id, values) => ({
    id,
    startDate: '2026-11-29',
    endDate: '2026-12-05',
    columns: COLUMNS,
    rows: values ? [{ asin: 'B0A', values: ['B0A', 'TZH', ...values] }] : [],
  })

  it('没有数据时：加载中显示加载提示，加载完显示没有这个 ASIN', () => {
    expect(mount(WeeklyProfitPanel, { global, props: { series: [], loading: true } }).text()).toContain('正在加载最近几周数据')
    expect(mount(WeeklyProfitPanel, { global, props: { series: [] } }).text()).toContain('最近几周的订单利润表里都没有这个 ASIN')
    // 有周但都没这个 ASIN：即使在加载也按「没有」显示
    const none = buildSeries([week('48周', null)], 'TZH', 'B0A')
    const wrapper = mount(WeeklyProfitPanel, { global, props: { series: none, loading: true } })
    expect(wrapper.text()).toContain('都没有这个 ASIN')
    expect(wrapper.find('table').exists()).toBe(false)
  })

  it('最新一周在最上面，跳过没数据的周，亏损 / 广告费率超标标红', () => {
    const series = buildSeries(
      [week('47周', ['10', '100', '20', '5%', '-50', '1%']), week('48周', null), week('49周', ['8', '80', '-4', '20%', '-40', '0%'])],
      'TZH',
      'B0A',
    )
    const wrapper = mount(WeeklyProfitPanel, { global, props: { series } })
    expect(wrapper.find('.profit-hint').text()).toContain('最新一周是 49周（11-29~12-05）')
    const rows = wrapper.findAll('tbody tr')
    expect(rows.map((r) => r.find('.week-name').text())).toEqual(['49周11-29~12-05', '47周11-29~12-05'])
    expect(rows[0].classes()).toContain('latest')
    expect(rows[1].classes()).not.toContain('latest')
    const bad = rows[0].findAll('td.bad').map((td) => td.text())
    expect(bad).toEqual(['-$4.00', '-0.10', '20.00%'])
    expect(rows[1].findAll('td.bad')).toHaveLength(0)
  })
})

describe('PlanDetail', () => {
  it('计划没有 labels 时用默认列名，未知的应急判断不上色', () => {
    const plan = { shop: 'TZH', file: 'x.csv', updatedAt: '', batches: [] }
    const item = { sku: 'S1', qtyByBatch: {}, emergency: '无必要', reason: '', remark: '' }
    const wrapper = mount(PlanDetail, { global, props: { plan, item, isShipped: () => false, shippedAt: () => '' } })
    const text = wrapper.text()
    expect(text).toContain('节后首班参考')
    expect(text).toContain('在途晚到 7 天时残余缺口')
    expect(text).toContain('应急判断')
    const tag = wrapper.find('.pd-tag')
    expect(tag.text()).toBe('无必要')
    expect(tag.classes()).not.toContain('pd-tag-red')
    expect(tag.classes()).not.toContain('pd-tag-amber')
    expect(wrapper.find('.pd-head').text()).not.toContain('已发')
  })

  it('批次没有备注且未发时显示「待发」', () => {
    const plan = { shop: 'TZH', file: 'x.csv', updatedAt: '', labels: {} }
    const item = { sku: 'S1', qtyByBatch: { '10/17': 4 }, emergency: '' }
    const wrapper = mount(PlanDetail, {
      global,
      props: { plan, item, batches: [{ key: '10/17', date: '2026-10-17', note: '' }], isShipped: () => false, shippedAt: () => '' },
    })
    const chip = wrapper.find('.pd-batch')
    expect(chip.find('small').text()).toBe('待发')
    expect(chip.attributes('title')).toBe('2026-10-17\n点击标记已发货')
  })
})

describe('PlanOverview', () => {
  const PLAN = {
    shop: 'TZH',
    file: 'TZH补货清单.csv',
    updatedAt: '',
    labels: {},
    batches: [
      { key: '10/10', date: '2026-10-10', note: '' },
      { key: '10/17', date: '2026-10-17', note: '仅现货' },
    ],
    weekly: { amount: {}, weight: {} },
    weeklyNotes: {},
    items: [{ sku: 'T1', asin: 'B0T1', qtyByBatch: { '10/10': 10, '10/17': 5 } }],
  }
  const mountOverview = (shipped, extra = {}) =>
    mount(PlanOverview, {
      global,
      props: { plans: [PLAN], plan: PLAN, summary: buildShippingSummary(PLAN, shipped, '2026-10-12'), today: '2026-10-12', shop: 'TZH', ...extra },
    })

  it('计划没有生成日期、没有周备注时用默认文字；金额 / 净重缺失显示 —', () => {
    const wrapper = mountOverview({})
    const text = wrapper.text()
    expect(text).toContain('生成于 —')
    expect(text).toContain('完成 0%')
    const subs = wrapper.findAll('.po-kpi-sub').map((s) => s.text())
    expect(subs.filter((s) => s === '春节前合计')).toHaveLength(2)
    expect(wrapper.findAll('.po-batch-meta')[0].text()).toBe('— · —kg')
  })

  it('选中已全部发货的批次：按钮变成「本批已全部发货」并禁用，进度标绿', () => {
    const wrapper = mountOverview({ B0T1: { '2026-10-10': 't' } }, { batch: '10/10' })
    const bar = wrapper.find('.po-batch-bar')
    expect(bar.text()).toContain('10/10 批次')
    expect(bar.find('.trend-good').text()).toContain('已发 1/1 SKU · 10 件')
    const done = bar.findAll('button').find((b) => b.text() === '本批已全部发货')
    expect(done.attributes('disabled')).toBeDefined()
    expect(bar.findAll('button').some((b) => b.text() === '撤销本批已发货')).toBe(true)
  })

  it('选中逾期未发的批次：进度标红；选中的批次带备注', () => {
    const late = mount(PlanOverview, {
      global,
      props: { plans: [PLAN], plan: PLAN, summary: buildShippingSummary(PLAN, {}, '2026-10-20'), today: '2026-10-20', shop: 'TZH', batch: '10/17' },
    })
    const bar = late.find('.po-batch-bar')
    expect(bar.text()).toContain('仅现货')
    expect(bar.find('.trend-bad').exists()).toBe(true)
    expect(late.findAll('.po-batch-status').map((s) => s.text())).toEqual(['逾期未发', '逾期未发'])
  })

  it('计划件数为 0 时完成比例按 0%', () => {
    const empty = { ...PLAN, items: [{ sku: 'T1', asin: 'B0T1', qtyByBatch: {} }] }
    const wrapper = mount(PlanOverview, {
      global,
      props: { plans: [empty], plan: empty, summary: buildShippingSummary(empty, {}, '2026-10-12'), today: '2026-10-12' },
    })
    expect(wrapper.text()).toContain('完成 0%')
    expect(wrapper.text()).toContain('全部已发完')
  })
})

describe('AdPerformanceBoard', () => {
  it('ACOS / ACoAS 超线时判「广告成本偏高」，卡片按阈值着色；非数字显示 —，负数金额带负号', () => {
    const wrapper = mount(AdPerformanceBoard, {
      global,
      props: {
        product: {
          adImpressions: 1000,
          adClicks: 50,
          adCtr: 'abc',
          adSpend: 100,
          adCpc: 2,
          adOrders: 5,
          adSales: -5,
          adCvr: 3,
          adAcos: 50,
          adAcoas: 20,
        },
      },
    })
    expect(wrapper.find('.ad-status-pill').text()).toBe('广告成本偏高')
    expect(wrapper.find('.ad-status-pill').classes()).toContain('tone-bad')
    expect(wrapper.find('.ad-board-range').text()).toBe('Listing 统计周期')
    const card = (label) => wrapper.findAll('.ad-card').find((c) => c.find('.ad-card-label').text() === label)
    expect(card('广告点击率(%)').find('.ad-card-value').text()).toBe('—')
    expect(card('广告点击率(%)').classes()).toContain('is-dim')
    expect(card('广告销售额').find('.ad-card-value').text()).toBe('-$5.00')
    expect(card('ACOS(%)').classes()).toContain('tone-bad')
    expect(card('ACoAS(%)').classes()).toContain('tone-bad')
    // 点击 ≥ 20 且转化率 < 5% 提示偏低
    expect(card('广告转化率(%)').classes()).toContain('tone-warn')
  })

  it('只看 ACOS 的中间档、转化率高、ACoAS 缺失', () => {
    const wrapper = mount(AdPerformanceBoard, {
      global,
      props: { product: { adImpressions: 500, adClicks: 10, adSpend: 30, adOrders: 2, adSales: 100, adCvr: 20, adAcos: 30 } },
    })
    expect(wrapper.find('.ad-status-pill').text()).toBe('需持续优化')
    const card = (label) => wrapper.findAll('.ad-card').find((c) => c.find('.ad-card-label').text() === label)
    expect(card('ACOS(%)').classes()).toContain('tone-warn')
    expect(card('ACoAS(%)').classes()).not.toContain('tone-bad')
    expect(card('ACoAS(%)').find('.ad-card-value').text()).toBe('—')
    expect(card('广告转化率(%)').classes()).toContain('tone-good')

    // 点击少于 20 时转化率低也不提示；ACoAS 中间档
    const few = mount(AdPerformanceBoard, {
      global,
      props: { product: { adImpressions: 500, adClicks: 10, adSpend: 30, adOrders: 1, adSales: 300, adCvr: 2, adAcos: 10, adAcoas: 12 } },
    })
    expect(few.find('.ad-status-pill').text()).toBe('需持续优化')
    const fewCard = (label) => few.findAll('.ad-card').find((c) => c.find('.ad-card-label').text() === label)
    expect(fewCard('广告转化率(%)').classes()).not.toContain('tone-warn')
    expect(fewCard('ACoAS(%)').classes()).toContain('tone-warn')
    expect(fewCard('ACOS(%)').classes()).toContain('tone-good')
  })

  it('有花费但订单缺失也判「有花费无转化」', () => {
    const wrapper = mount(AdPerformanceBoard, { global, props: { product: { adSpend: '$12.50' } } })
    expect(wrapper.find('.ad-status-pill').text()).toBe('有花费无转化')
  })
})
