<script setup>
import { computed, ref } from 'vue'
import { fmtNum } from '../lib/trendMetrics.js'

/**
 * 展开行第 2 个 Tab 内的「广告表现看板」：
 * 展示 Listing 销售库存表中的 10 项广告表现指标 + 流量转化漏斗 + 投放状态判断。
 */
const props = defineProps({
  product: { type: Object, default: null },
  dateRange: { type: String, default: '' },
})

function numOf(key) {
  const raw = props.product?.[key]
  if (raw == null || raw === '') return NaN
  const n = Number(String(raw).replace(/[$,%\s]/g, '').trim())
  return Number.isFinite(n) ? n : NaN
}

function fmtInt(n) {
  return Number.isFinite(n) ? fmtNum(n, 0) : '—'
}
function fmtMoney(n) {
  if (!Number.isFinite(n)) return '—'
  return `${n < 0 ? '-' : ''}$${fmtNum(Math.abs(n), 2)}`
}
function fmtPct(n) {
  return Number.isFinite(n) ? `${n.toFixed(2)}%` : '—'
}

const raw = computed(() => ({
  impressions: numOf('adImpressions'),
  clicks: numOf('adClicks'),
  ctr: numOf('adCtr'),
  spend: numOf('adSpend'),
  cpc: numOf('adCpc'),
  orders: numOf('adOrders'),
  sales: numOf('adSales'),
  cvr: numOf('adCvr'),
  acos: numOf('adAcos'),
  acoas: numOf('adAcoas'),
}))

const hasAnyField = computed(() => Object.values(raw.value).some((v) => Number.isFinite(v)))
const hasActivity = computed(() => {
  const r = raw.value
  return (
    (Number.isFinite(r.impressions) && r.impressions > 0) ||
    (Number.isFinite(r.clicks) && r.clicks > 0) ||
    (Number.isFinite(r.spend) && r.spend > 0) ||
    (Number.isFinite(r.orders) && r.orders > 0) ||
    (Number.isFinite(r.sales) && r.sales > 0)
  )
})

const expandedWhenIdle = ref(false)
const showDetails = computed(() => hasActivity.value || expandedWhenIdle.value)

const statusBadge = computed(() => {
  const r = raw.value
  if (!hasAnyField.value) return { label: '暂无广告数据', tone: 'muted' }
  if (!hasActivity.value) return { label: '未投放广告', tone: 'muted' }
  if (Number.isFinite(r.spend) && r.spend > 0 && (!Number.isFinite(r.orders) || r.orders === 0)) {
    return { label: '有花费无转化', tone: 'bad' }
  }
  if ((Number.isFinite(r.acoas) && r.acoas > 15) || (Number.isFinite(r.acos) && r.acos > 35)) {
    return { label: '广告成本偏高', tone: 'bad' }
  }
  if ((Number.isFinite(r.acoas) && r.acoas > 10) || (Number.isFinite(r.acos) && r.acos > 25)) {
    return { label: '需持续优化', tone: 'warn' }
  }
  return { label: '投放表现健康', tone: 'good' }
})

function acosTone(v) {
  if (!Number.isFinite(v)) return ''
  if (v > 35) return 'bad'
  if (v > 25) return 'warn'
  return 'good'
}

function acoasTone(v) {
  if (!Number.isFinite(v)) return ''
  if (v > 15) return 'bad'
  if (v > 10) return 'warn'
  return 'good'
}

function cvrTone(v, clicks) {
  if (!Number.isFinite(v)) return ''
  if (v >= 10) return 'good'
  if (v < 5 && Number.isFinite(clicks) && clicks >= 20) return 'warn'
  return ''
}

function barPct(v, max) {
  if (!Number.isFinite(v) || v <= 0) return 0
  return Math.min(100, Math.round((v / max) * 100))
}

const funnelMetrics = computed(() => {
  const r = raw.value
  return [
    {
      key: 'adImpressions',
      label: '广告曝光',
      value: fmtInt(r.impressions),
      dim: !Number.isFinite(r.impressions) || r.impressions === 0,
      hint: 'Impressions',
    },
    {
      key: 'adClicks',
      label: '广告点击',
      value: fmtInt(r.clicks),
      dim: !Number.isFinite(r.clicks) || r.clicks === 0,
      hint: 'Clicks',
    },
    {
      key: 'adCtr',
      label: '广告点击率(%)',
      value: fmtPct(r.ctr),
      dim: !Number.isFinite(r.ctr),
      bar: barPct(r.ctr, 2.5),
      hint: 'CTR',
    },
    {
      key: 'adOrders',
      label: '广告订单',
      value: fmtInt(r.orders),
      dim: !Number.isFinite(r.orders) || r.orders === 0,
      hint: 'Orders',
    },
    {
      key: 'adCvr',
      label: '广告转化率(%)',
      value: fmtPct(r.cvr),
      dim: !Number.isFinite(r.cvr),
      tone: cvrTone(r.cvr, r.clicks),
      bar: barPct(r.cvr, 20),
      hint: 'CVR',
    },
  ]
})

const efficiencyMetrics = computed(() => {
  const r = raw.value
  return [
    {
      key: 'adSpend',
      label: '广告花费',
      value: fmtMoney(r.spend),
      dim: !Number.isFinite(r.spend) || r.spend === 0,
      hint: 'Spend',
    },
    {
      key: 'adCpc',
      label: '广告CPC',
      value: fmtMoney(r.cpc),
      dim: !Number.isFinite(r.cpc),
      hint: 'Cost / Click',
    },
    {
      key: 'adSales',
      label: '广告销售额',
      value: fmtMoney(r.sales),
      dim: !Number.isFinite(r.sales) || r.sales === 0,
      hint: 'Ad Sales',
    },
    {
      key: 'adAcos',
      label: 'ACOS(%)',
      value: fmtPct(r.acos),
      dim: !Number.isFinite(r.acos),
      tone: acosTone(r.acos),
      bar: barPct(r.acos, 60),
      hint: '花费 / 广告额',
    },
    {
      key: 'adAcoas',
      label: 'ACoAS(%)',
      value: fmtPct(r.acoas),
      dim: !Number.isFinite(r.acoas),
      tone: acoasTone(r.acoas),
      bar: barPct(r.acoas, 30),
      hint: '花费 / 总销售额',
    },
  ]
})
</script>

<template>
  <section class="ad-board" :class="{ 'ad-board-idle': !hasActivity }">
    <div class="ad-board-head">
      <div class="ad-board-title-group">
        <span class="ad-board-dot" :class="`tone-${statusBadge.tone}`" />
        <strong class="ad-board-title">广告表现看板</strong>
        <span v-if="dateRange" class="ad-board-range">统计区间 {{ dateRange }}</span>
        <span v-else class="ad-board-range">Listing 统计周期</span>
      </div>
      <div class="ad-board-head-right">
        <span class="ad-status-pill" :class="`tone-${statusBadge.tone}`">{{ statusBadge.label }}</span>
        <button
          v-if="!hasActivity"
          type="button"
          class="ad-idle-toggle"
          @click="expandedWhenIdle = !expandedWhenIdle"
        >
          {{ expandedWhenIdle ? '收起指标' : '展开指标' }}
        </button>
      </div>
    </div>

    <div v-if="hasActivity" class="ad-funnel">
      <div class="ad-funnel-node">
        <span>曝光</span>
        <strong>{{ fmtInt(raw.impressions) }}</strong>
      </div>
      <div class="ad-funnel-step">
        <span class="ad-funnel-line" />
        <em class="ad-funnel-rate">CTR {{ fmtPct(raw.ctr) }}</em>
        <span class="ad-funnel-arrow">›</span>
      </div>
      <div class="ad-funnel-node">
        <span>点击</span>
        <strong>{{ fmtInt(raw.clicks) }}</strong>
      </div>
      <div class="ad-funnel-step">
        <span class="ad-funnel-line" />
        <em class="ad-funnel-rate">CVR {{ fmtPct(raw.cvr) }}</em>
        <span class="ad-funnel-arrow">›</span>
      </div>
      <div class="ad-funnel-node">
        <span>订单</span>
        <strong>{{ fmtInt(raw.orders) }}</strong>
      </div>
      <div class="ad-funnel-step">
        <span class="ad-funnel-line" />
        <em class="ad-funnel-rate">CPC {{ fmtMoney(raw.cpc) }}</em>
        <span class="ad-funnel-arrow">›</span>
      </div>
      <div class="ad-funnel-node ad-funnel-node-accent">
        <span>广告销售额</span>
        <strong>{{ fmtMoney(raw.sales) }}</strong>
      </div>
    </div>

    <div v-if="showDetails" class="ad-grid-groups">
      <div class="ad-metric-row">
        <div
          v-for="m in funnelMetrics"
          :key="m.key"
          class="ad-card"
          :class="[m.tone ? `tone-${m.tone}` : '', { 'is-dim': m.dim }]"
        >
          <div class="ad-card-top">
            <span class="ad-card-label">{{ m.label }}</span>
            <span class="ad-card-hint">{{ m.hint }}</span>
          </div>
          <div class="ad-card-value">{{ m.value }}</div>
          <div v-if="m.bar != null" class="ad-card-bar">
            <i :style="{ width: `${m.bar}%` }" />
          </div>
        </div>
      </div>

      <div class="ad-metric-row">
        <div
          v-for="m in efficiencyMetrics"
          :key="m.key"
          class="ad-card"
          :class="[m.tone ? `tone-${m.tone}` : '', { 'is-dim': m.dim }]"
        >
          <div class="ad-card-top">
            <span class="ad-card-label">{{ m.label }}</span>
            <span class="ad-card-hint">{{ m.hint }}</span>
          </div>
          <div class="ad-card-value">{{ m.value }}</div>
          <div v-if="m.bar != null" class="ad-card-bar">
            <i :style="{ width: `${m.bar}%` }" />
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ad-board {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--surface-2);
}
.ad-board-idle {
  background: var(--panel);
  padding: 10px 14px;
}
.ad-board-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.ad-board-head-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.ad-idle-toggle {
  padding: 2px 9px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease, background-color 0.14s ease;
}
.ad-idle-toggle:hover {
  color: var(--text-strong);
  border-color: rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.05);
}
.ad-board-title-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.ad-board-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--muted);
  flex-shrink: 0;
}
.ad-board-dot.tone-good {
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(99, 226, 183, 0.18);
}
.ad-board-dot.tone-warn {
  background: var(--amber);
  box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.18);
}
.ad-board-dot.tone-bad {
  background: var(--red);
  box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.18);
}
.ad-board-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-strong);
  letter-spacing: -0.01em;
}
.ad-board-range {
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.ad-status-pill {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.08);
  color: var(--muted);
}
.ad-status-pill.tone-good {
  background: var(--green-soft);
  color: var(--green);
}
.ad-status-pill.tone-warn {
  background: var(--amber-soft);
  color: var(--amber);
}
.ad-status-pill.tone-bad {
  background: var(--red-soft);
  color: var(--red);
}

.ad-funnel {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--bg);
  border: 1px solid var(--line-soft);
  overflow-x: auto;
}
.ad-funnel-node {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 12px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  min-width: 92px;
  flex-shrink: 0;
}
.ad-funnel-node span {
  font-size: 12px;
  color: var(--muted);
}
.ad-funnel-node strong {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-strong);
  font-variant-numeric: tabular-nums;
}
.ad-funnel-node-accent {
  border-color: rgba(96, 165, 250, 0.36);
  background: rgba(59, 130, 246, 0.10);
}
.ad-funnel-step {
  flex: 1;
  min-width: 84px;
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
}
.ad-funnel-line {
  flex: 1;
  height: 1px;
  background: var(--line);
}
.ad-funnel-rate {
  font-style: normal;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.ad-funnel-arrow {
  font-size: 14px;
  line-height: 1;
  color: var(--muted);
}

.ad-grid-groups {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ad-metric-row {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.ad-card {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 5px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line-soft);
  background: var(--panel);
  min-width: 0;
  transition: border-color 0.16s ease, background 0.16s ease;
}
.ad-card:hover {
  border-color: var(--line);
  background: var(--surface-3);
}
.ad-card-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}
.ad-card-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ad-card-hint {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.ad-card-value {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-strong);
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
  white-space: nowrap;
}
.ad-card.is-dim .ad-card-value {
  color: var(--dim);
  font-weight: 600;
}
.ad-card.tone-good {
  border-color: rgba(99, 226, 183, 0.28);
  background: rgba(99, 226, 183, 0.07);
}
.ad-card.tone-good .ad-card-value {
  color: var(--green);
}
.ad-card.tone-warn {
  border-color: rgba(251, 191, 36, 0.28);
  background: rgba(251, 191, 36, 0.08);
}
.ad-card.tone-warn .ad-card-value {
  color: var(--amber);
}
.ad-card.tone-bad {
  border-color: rgba(248, 113, 113, 0.32);
  background: rgba(248, 113, 113, 0.09);
}
.ad-card.tone-bad .ad-card-value {
  color: var(--red);
}
.ad-card-bar {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
  margin-top: 2px;
}
.ad-card-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: rgba(255, 255, 255, 0.35);
  transition: width 0.25s ease;
}
.ad-card.tone-good .ad-card-bar i {
  background: var(--green);
}
.ad-card.tone-warn .ad-card-bar i {
  background: var(--amber);
}
.ad-card.tone-bad .ad-card-bar i {
  background: var(--red);
}

@media (max-width: 1280px) {
  .ad-metric-row {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 768px) {
  .ad-metric-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
