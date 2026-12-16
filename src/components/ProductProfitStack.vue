<script setup>
defineProps({ lines: { type: Array, required: true } })
</script>

<template>
  <div class="win-stack" :style="{ '--win-rows': lines.length }">
    <div v-for="{ win, tone, title, value } in lines" :key="win" class="win-line profit-line" :class="tone" :title="title">
      <span v-if="value?.reason" class="profit-unknown">{{ value.reason.split('、')[0] }}</span>
      <template v-else-if="value">
        <span class="profit-amount" :class="{ 'profit-loss': value.loss }">{{ value.amount }}</span>
        <span class="profit-rate" :class="{ 'profit-over': value.over, 'profit-under': value.over === false, 'profit-loss': value.loss }">
          <span v-if="value.over" aria-label="大于 18%">✓</span>{{ value.percent }}
        </span>
      </template>
    </div>
  </div>
</template>
