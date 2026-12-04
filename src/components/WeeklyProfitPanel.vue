<script setup>
import { computed } from 'vue'
import { METRIC_BY_KEY, fmtMetric } from '../lib/trendMetrics.js'
import { isWeekFieldAlert } from '../lib/weekSnapshot.js'

/**
 * 展开行「周利润」：利润只按周看（来自每周导入的订单利润表），最新一周在最上面。
 * 主表的销量 / 销售额已改成每日 MCP 的近 7 天，和这里的周口径不同，不要相互对数。
 */
const props = defineProps({
  series: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
})

const COLS = ['sales', 'revenue', 'profit', 'margin', 'cost', 'roi', 'adRate', 'refundRate'].map((k) => METRIC_BY_KEY[k])

const rows = computed(() => props.series.filter((s) => s.hasData).slice().reverse())

function cellClass(metric, value) {
  if (metric.alertCol && isWeekFieldAlert(metric.alertCol, value)) return 'bad'
  return ''
}
</script>

<template>
  <div class="profit-panel">
    <div v-if="loading && !series.length" class="profit-empty">正在加载最近几周数据…</div>
    <div v-else-if="!rows.length" class="profit-empty">最近几周的订单利润表里都没有这个 ASIN</div>
    <template v-else>
      <div class="profit-hint">
        按周看，来自每周导入的订单利润表；最新一周是 {{ rows[0].weekId }}（{{ rows[0].range }}）。销量 / 销售额为周口径，与主表的前 7 天不同。
      </div>
      <div class="profit-table-wrap">
        <table class="profit-table">
          <thead>
            <tr>
              <th>周次</th>
              <th v-for="m in COLS" :key="m.key">{{ m.label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(s, i) in rows" :key="s.weekId" :class="{ latest: i === 0 }">
              <td class="week-name">
                {{ s.weekId }}<small>{{ s.range }}</small>
              </td>
              <td v-for="m in COLS" :key="m.key" :class="cellClass(m, s.metrics[m.key])">
                {{ fmtMetric(m, s.metrics[m.key]) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.profit-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.profit-empty {
  padding: 22px 16px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  background: var(--panel);
  color: var(--muted);
  text-align: center;
  font-size: 13px;
}
.profit-hint {
  color: var(--muted);
  font-size: 13px;
}
.profit-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
}
.profit-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  font-variant-numeric: tabular-nums;
}
.profit-table th,
.profit-table td {
  position: static;
  padding: 9px 14px;
  text-align: right;
  white-space: nowrap;
  border-bottom: 1px solid var(--line-soft);
  height: auto;
}
.profit-table th {
  background: var(--header-bg);
  font-weight: 600;
  color: var(--muted);
  font-size: 13px;
}
.profit-table td {
  color: var(--text-strong);
}
.profit-table th:first-child,
.profit-table td.week-name {
  text-align: left;
  font-weight: 600;
  color: var(--text-strong);
}
.profit-table td.week-name small {
  margin-left: 8px;
  font-weight: 400;
  font-size: 12px;
  color: var(--muted);
}
.profit-table tr.latest td {
  background: rgba(59, 130, 246, 0.09);
}
.profit-table tbody tr:hover td {
  background: var(--row-hover);
}
.profit-table tbody tr:last-child td {
  border-bottom: none;
}
.profit-table td.bad {
  color: var(--red);
  font-weight: 600;
}
</style>
