<script setup>
import { computed } from 'vue'
import { fmtNum } from '../lib/trendMetrics.js'

/** 展开行「建议补货」：逐班模拟结果（lib/dynamicRestock.js 的 simulateRestock），第一班就是本周发的量 */
const props = defineProps({
  sim: { type: Object, required: true },
  title: { type: String, default: '' }, // 和单元格悬停提示同一份说明
})

const mmdd = (d) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}` : '—')
const batches = computed(() => props.sim?.batches || [])
const lines = computed(() => String(props.title || '').split('\n').filter((l) => l && l !== '点开看之后几班'))
</script>

<template>
  <div class="plan-detail sim-detail">
    <div class="pd-head">
      <strong>逐班模拟</strong>
      <span class="muted">每周六交货，落地 = 交货 + 47 天；每班补到下一班落地 + 15 天</span>
    </div>

    <div class="pd-batches">
      <div
        v-for="(b, i) in batches"
        :key="b.date"
        class="pd-batch"
        :class="{ now: i === 0, gap: b.beforeLanding < 0 }"
        :title="`${b.date} 交货 → ${b.landing} 落地\n补到 ${b.coverTo}\n落地前一天库存约 ${fmtNum(Math.round(b.beforeLanding))}\n落地时季节系数 ×${b.factor.toFixed(2)}`"
      >
        <span class="pd-batch-key">{{ mmdd(b.date) }}{{ i === 0 ? ' 本周' : '' }}</span>
        <strong>{{ b.qty || '—' }}</strong>
        <small>{{ b.beforeLanding < 0 ? '落地前断货' : b.lastBeforeBlackout ? '春节前末班' : `落地 ${mmdd(b.landing)}` }}</small>
      </div>
    </div>

    <ul class="sim-notes">
      <li v-for="(l, i) in lines" :key="i">{{ l }}</li>
    </ul>
  </div>
</template>

<style scoped>
.plan-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
  line-height: 1.6;
}
.pd-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  color: var(--muted);
}
.pd-head strong {
  color: var(--text-strong);
  font-size: 14px;
  font-weight: 700;
}
.pd-batches {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pd-batch {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 82px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-2);
  color: var(--text-strong);
  line-height: 1.35;
}
.pd-batch-key {
  font-size: 12px;
  color: var(--muted);
}
.pd-batch strong {
  font-size: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.pd-batch small {
  font-size: 11.5px;
  color: var(--muted);
}
.pd-batch.now {
  background: var(--amber-soft);
  border-color: rgba(251, 191, 36, 0.35);
  color: var(--amber);
}
.pd-batch.gap {
  background: var(--red-soft);
  border-color: rgba(248, 113, 113, 0.4);
  color: var(--red);
}
.pd-batch.gap small {
  color: var(--red);
  font-weight: 600;
}
.muted {
  color: var(--muted);
}
.sim-notes {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--muted);
}
</style>
