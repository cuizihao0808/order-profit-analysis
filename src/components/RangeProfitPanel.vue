<script setup>
import { computed, h, onMounted, ref, watch } from 'vue'
import { addDays, estimateProfit, referencePrices, sumProfitRows } from '../lib/dailyFacts.js'
import { fmtNum } from '../lib/trendMetrics.js'

/**
 * 区间利润：任选 PT 日期区间，把逐日 MCP 数据相加，按领星「订单利润」口径算估算毛利润。
 * 数据来自 /api/daily-facts（src/data/daily-facts/*.json + costs.json）。
 */
const props = defineProps({
  /** [{ asin, shopCode, name, category }] */
  products: { type: Array, default: () => [] },
  search: { type: String, default: '' },
})

const STORAGE_KEY = 'opa.rangeProfit.v1'
const days = ref([])
const costs = ref({})
const loading = ref(true)
const loadError = ref('')

const stored = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
  } catch {
    return {}
  }
})()
const range = ref(Array.isArray(stored.range) ? stored.range : null)
const shop = ref(stored.shop || 'ALL')
const category = ref(stored.category || 'active')
watch([range, shop, category], () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ range: range.value, shop: shop.value, category: category.value }))
})

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const r = await fetch('/api/daily-facts', { cache: 'no-store' })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const data = await r.json()
    days.value = data.days || []
    costs.value = data.costs?.items || {}
  } catch (e) {
    loadError.value = `读取逐日数据失败：${e.message}`
  } finally {
    loading.value = false
  }
}
onMounted(load)

const salesDays = computed(() => days.value.filter((d) => d.sales).map((d) => d.date).sort())
const firstDay = computed(() => salesDays.value[0] || '')
const lastDay = computed(() => salesDays.value.at(-1) || '')

const PRESETS = [
  { id: 'y', label: '昨日', make: (T) => [T, T] },
  { id: '7', label: '前7天', make: (T) => [addDays(T, -6), T] },
  { id: '14', label: '前14天', make: (T) => [addDays(T, -13), T] },
  { id: '30', label: '前30天', make: (T) => [addDays(T, -29), T] },
  {
    id: 'lw',
    label: '上周',
    make: (T) => {
      const dow = new Date(`${T}T00:00:00Z`).getUTCDay()
      const sat = dow === 6 ? T : addDays(T, -(dow + 1))
      return [addDays(sat, -6), sat]
    },
  },
  { id: 'mtd', label: '本月', make: (T) => [`${T.slice(0, 8)}01`, T] },
]
function applyPreset(p) {
  if (lastDay.value) range.value = p.make(lastDay.value)
}
watch(lastDay, (T) => {
  if (T && (!range.value || range.value[1] > T)) range.value = PRESETS[1].make(T)
})

const from = computed(() => range.value?.[0] || '')
const to = computed(() => range.value?.[1] || '')
function isDateDisabled(ts) {
  const d = new Date(ts + 8 * 3600e3).toISOString().slice(0, 10)
  return !firstDay.value || d < firstDay.value || d > lastDay.value
}

const productByKey = computed(() => new Map(props.products.map((p) => [`${p.shopCode}::${p.asin}`, p])))
const refs = computed(() => referencePrices(days.value))
const estimate = computed(() => {
  if (!from.value || !to.value) return { rows: new Map(), missingDays: [] }
  return estimateProfit({ days: days.value, from: from.value, to: to.value, costs: costs.value, refPrices: refs.value })
})

const rows = computed(() => {
  const q = props.search.trim().toLowerCase()
  const out = []
  for (const r of estimate.value.rows.values()) {
    if (!r.units && !r.vine && !r.adCost && !r.refundNet) continue
    const [code, asin] = r.key.split('::')
    const p = productByKey.value.get(r.key)
    const cat = p?.category || '未建档'
    if (shop.value !== 'ALL' && code !== shop.value) continue
    if (category.value === 'active' && !['正常', '新品', '未建档'].includes(cat)) continue
    if (category.value !== 'active' && category.value !== 'all' && cat !== category.value) continue
    const name = p?.name || r.name || ''
    if (q && !asin.toLowerCase().includes(q) && !name.toLowerCase().includes(q)) continue
    out.push({ ...r, shopCode: code, asin, name, category: cat })
  }
  return out.sort((a, b) => b.revenue - a.revenue)
})
const total = computed(() => sumProfitRows(rows.value))
const shopOptions = computed(() => {
  const codes = [...new Set(props.products.map((p) => p.shopCode))].sort()
  return [{ value: 'ALL', label: '全部店铺' }, ...codes.map((c) => ({ value: c, label: c }))]
})
const CATEGORY_OPTIONS = [
  { value: 'active', label: '正常+新品' },
  { value: '正常', label: '正常' },
  { value: '新品', label: '新品' },
  { value: 'all', label: '全部（含放弃）' },
]

const money = (n) => (Number.isFinite(n) ? `${n < 0 ? '-' : ''}$${fmtNum(Math.abs(n), 2)}` : '—')
const pct = (n) => (n == null || !Number.isFinite(n) ? '—' : `${n.toFixed(1)}%`)
const negMoney = (n) => (n ? money(-Math.abs(n)) : '—')

const kpis = computed(() => {
  const t = total.value
  return [
    { label: '销量', value: fmtNum(t.units, 0), sub: t.vine ? `另有 Vine ${t.vine} 件` : '' },
    { label: '预估销售额', value: money(t.revenue), sub: t.filled ? `其中 Pending 补价 ${money(t.filled)}` : '' },
    { label: '广告花费', value: money(t.adCost), sub: `广告费率 ${pct(t.adRate)}` },
    { label: '采购 + 头程', value: money(t.purchase + t.firstLeg), sub: t.vineCost ? `Vine 成本 ${money(t.vineCost)}` : '' },
    { label: '估算毛利润', value: money(t.profit), sub: `毛利率 ${pct(t.margin)}`, tone: t.profit < 0 ? 'bad' : 'good' },
    { label: 'ROI', value: t.roi == null ? '—' : t.roi.toFixed(2), sub: '毛利润 / 采购成本' },
  ]
})

const sorter = (key) => (a, b) => (a[key] ?? -Infinity) - (b[key] ?? -Infinity)
const numCol = (title, key, fmt, extra = {}) => ({
  title,
  key,
  align: 'right',
  sorter: sorter(key),
  render: (r) => fmt(r[key]),
  ...extra,
})
const columns = [
  { title: '店铺', key: 'shopCode', width: 58, fixed: 'left' },
  {
    title: 'ASIN（品名）',
    key: 'asin',
    width: 230,
    fixed: 'left',
    render: (r) => h('div', { class: 'rp-asin' }, [h('span', { class: 'mono' }, r.asin), h('span', { class: 'rp-name' }, r.name || '')]),
  },
  numCol('销量', 'units', (v) => fmtNum(v, 0), { width: 64 }),
  numCol('Vine', 'vine', (v) => (v ? fmtNum(v, 0) : '—'), { width: 56 }),
  numCol('预估销售额', 'revenue', money, { width: 104 }),
  numCol('Pending补价', 'filled', (v) => (v ? money(v) : '—'), { width: 96 }),
  numCol('佣金', 'commission', negMoney, { width: 88 }),
  numCol('FBA费', 'fba', negMoney, { width: 92 }),
  numCol('退款净额', 'refundNet', (v) => (v ? money(v) : '—'), { width: 88 }),
  numCol('广告花费', 'adCost', negMoney, { width: 92 }),
  numCol('广告费率', 'adRate', pct, { width: 76 }),
  numCol('采购成本', 'purchase', negMoney, { width: 96 }),
  numCol('头程', 'firstLeg', negMoney, { width: 80 }),
  numCol('Vine成本', 'vineCost', negMoney, { width: 82 }),
  numCol('毛利润', 'profit', money, {
    width: 96,
    render: (r) => h('span', { class: r.profit < 0 ? 'rp-bad' : '' }, money(r.profit)),
  }),
  numCol('毛利率', 'margin', pct, { width: 70, render: (r) => h('span', { class: r.margin < 0 ? 'rp-bad' : '' }, pct(r.margin)) }),
  numCol('ROI', 'roi', (v) => (v == null ? '—' : v.toFixed(2)), { width: 60 }),
  numCol('退款率', 'refundRate', pct, { width: 66 }),
  {
    title: '备注',
    key: 'flags',
    width: 130,
    render: (r) => h('span', { class: 'rp-flags' }, r.flags.join('、')),
  },
]
const summary = () => {
  const t = total.value
  const cell = (v) => ({ value: v })
  return {
    shopCode: cell('合计'),
    asin: cell(`${rows.value.length} 个 ASIN`),
    units: cell(fmtNum(t.units, 0)),
    vine: cell(t.vine ? fmtNum(t.vine, 0) : '—'),
    revenue: cell(money(t.revenue)),
    filled: cell(t.filled ? money(t.filled) : '—'),
    commission: cell(negMoney(t.commission)),
    fba: cell(negMoney(t.fba)),
    refundNet: cell(money(t.refundNet)),
    adCost: cell(negMoney(t.adCost)),
    adRate: cell(pct(t.adRate)),
    purchase: cell(negMoney(t.purchase)),
    firstLeg: cell(negMoney(t.firstLeg)),
    vineCost: cell(negMoney(t.vineCost)),
    profit: cell(money(t.profit)),
    margin: cell(pct(t.margin)),
    roi: cell(t.roi == null ? '—' : t.roi.toFixed(2)),
    refundRate: cell(pct(t.refundRate)),
    flags: cell(''),
  }
}
const pendingDays = computed(() =>
  days.value.filter((d) => d.sales && !d.sales.settled && d.date >= from.value && d.date <= to.value).map((d) => d.date),
)
const fmtMd = (d) => (d ? d.slice(5).replace('-', '/') : '')
</script>

<template>
  <section class="range-profit">
    <div class="rp-bar">
      <strong>区间利润</strong>
      <NDatePicker
        v-model:formatted-value="range"
        type="daterange"
        value-format="yyyy-MM-dd"
        :is-date-disabled="isDateDisabled"
        :clearable="false"
        size="small"
        class="rp-picker"
      />
      <NButtonGroup size="small">
        <NButton v-for="p in PRESETS" :key="p.id" secondary :disabled="!lastDay" @click="applyPreset(p)">{{ p.label }}</NButton>
      </NButtonGroup>
      <NSelect v-model:value="shop" :options="shopOptions" size="small" class="rp-select" />
      <NSelect v-model:value="category" :options="CATEGORY_OPTIONS" size="small" class="rp-select" />
      <span class="rp-spacer" />
      <span class="muted">逐日数据 {{ fmtMd(firstDay) }}–{{ fmtMd(lastDay) }}（PT）</span>
      <NButton size="small" secondary :loading="loading" @click="load">刷新</NButton>
    </div>

    <div v-if="loadError" class="rp-warn">{{ loadError }}</div>
    <div v-else-if="!loading && !lastDay" class="rp-warn">还没有逐日数据，见 README「每日 MCP 数据」。</div>
    <template v-else>
      <div v-if="estimate.missingDays.length" class="rp-warn">
        区间里有 {{ estimate.missingDays.length }} 天没有逐日数据（{{ estimate.missingDays.map(fmtMd).join('、') }}），这些天按 0 计。
      </div>
      <div class="rp-kpis">
        <div v-for="k in kpis" :key="k.label" class="rp-kpi" :class="k.tone && `rp-${k.tone}`">
          <div class="rp-kpi-label">{{ k.label }}</div>
          <div class="rp-kpi-value">{{ k.value }}</div>
          <div class="rp-kpi-sub">{{ k.sub }}</div>
        </div>
      </div>
      <NDataTable
        :columns="columns"
        :data="rows"
        :row-key="(r) => r.key"
        :summary="summary"
        :loading="loading"
        size="small"
        :scroll-x="2000"
        :max-height="'calc(100vh - 330px)'"
        virtual-scroll
        class="rp-table"
      />
      <p class="rp-note">
        估算口径（对齐领星「订单利润」，按下单日，不是结算利润）：毛利润 = 预估销售额 − 佣金 15% − FBA 配送费 + 退款净额 − 广告花费 − 采购成本 − 头程 − Vine 赠品成本。
        采购和头程取利润表人民币成本 ÷ 6.6；采购按（销量 − 可再售退货）计；Vine 件扣采购 + 头程 + FBA 费；FBA 费按订单日期分旺季 / 平季。
        <strong>不含</strong>仓储费、促销折扣、推广费、入库配置费（MCP 没有这些数据）。
        <template v-if="pendingDays.length">
          {{ pendingDays.map(fmtMd).join('、') }} 的金额还没收敛，Pending 订单按该 ASIN 已收敛日的均价补（没有就用 listing 售价），见「Pending补价」列。
        </template>
      </p>
    </template>
  </section>
</template>

<style scoped>
.range-profit {
  padding: 8px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.rp-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rp-picker {
  width: 260px;
}
.rp-select {
  width: 140px;
}
.rp-spacer {
  flex: 1;
}
.rp-warn {
  color: var(--warning-color, #f0a020);
  font-size: 13px;
}
.rp-kpis {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 10px;
}
.rp-kpi {
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 8px;
  padding: 8px 12px;
}
.rp-kpi-label {
  font-size: 12px;
  opacity: 0.7;
}
.rp-kpi-value {
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.rp-kpi-sub {
  font-size: 12px;
  opacity: 0.6;
  min-height: 16px;
}
.rp-bad .rp-kpi-value,
.rp-bad {
  color: #e88080;
}
.rp-good .rp-kpi-value {
  color: #63e2b7;
}
.rp-asin {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}
.rp-name {
  font-size: 12px;
  opacity: 0.7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rp-flags {
  color: #f0a020;
  font-size: 12px;
}
.rp-note {
  font-size: 12px;
  opacity: 0.65;
  line-height: 1.6;
  margin: 0;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
</style>
