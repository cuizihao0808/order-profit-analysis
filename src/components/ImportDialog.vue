<script setup>
import { computed } from 'vue'
import { NAlert, NButton, NModal, NSelect, NSpin, NTable, NTag } from 'naive-ui'

const props = defineProps({
  showImportPanel: { type: Boolean, required: true },
  importLoading: { type: Boolean, required: true },
  importBusy: { type: Boolean, required: true },
  importMessage: { type: String, default: '' },
  importScan: { type: Object, required: true },
  importResult: { type: Array, default: null },
  resolvePanel: { type: Object, required: true },
  resolveReady: { type: Boolean, required: true },
  shops: { type: Array, required: true },
})

const emit = defineEmits([
  'close',
  'scan',
  'import-weeks',
  'open-resolve',
  'submit-resolve',
  'close-resolve',
  'delete-week',
])

const shopSelectOptions = computed(() => (props.shops || []).map((s) => ({ label: s.name, value: s.id })))

function importOne(weekId) {
  emit('import-weeks', [weekId])
}

function importAll() {
  const list = (props.importScan?.unimported || []).map((f) => f.weekId)
  emit('import-weeks', list)
}

function openResolve(row, index) {
  emit('open-resolve', { row, index })
}
</script>

<template>
  <NModal
    :show="showImportPanel"
    preset="card"
    class="opa-modal import-dialog"
    title="扫描并导入周数据"
    style="width: min(94vw, 1180px)"
    @update:show="(v) => { if (!v) emit('close') }"
  >
    <div class="modal-stack">
      <NAlert type="info" :show-icon="false">
        周数据目录放在 <code>public/data/第x周/</code>，目录内需包含订单利润表（Listing销售库存表已改为可选）。导入后每周数据会永久保存到 <code>src/data/weeks/</code>。
      </NAlert>

      <div class="drawer-actions">
        <NButton secondary :disabled="importLoading || importBusy" @click="emit('scan')">
          {{ importLoading ? '扫描中...' : '重新扫描' }}
        </NButton>
        <div v-if="importMessage" class="import-msg" :class="{ 'is-loading': importLoading || importBusy }">
          <NSpin v-if="importLoading || importBusy" :size="14" />
          <span>{{ importMessage }}</span>
        </div>
      </div>

      <section v-if="importScan.unimported.length" class="modal-section">
        <div class="shop-list-head">待导入（{{ importScan.unimported.length }}）</div>
        <div class="modal-table-wrap">
          <NTable :bordered="true" :single-line="false" size="small" class="opa-table">
            <thead>
              <tr>
                <th style="min-width: 200px">周次 / 目录</th>
                <th style="width: 100px">导入类型</th>
                <th style="min-width: 300px">文件</th>
                <th style="min-width: 170px">时间范围</th>
                <th style="width: 100px">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in importScan.unimported" :key="row.weekId">
                <td>{{ row.weekId }} · {{ row.folderName }}</td>
                <td>
                  <NTag v-if="row.importMode === 'reimport'" size="small" type="warning" :bordered="false">重新导入</NTag>
                  <NTag v-else size="small" type="success" :bordered="false">新导入</NTag>
                </td>
                <td>
                  <div>订单：{{ row.orderFile }}</div>
                  <div class="shop-meta">
                    {{ (row.listingFiles && row.listingFiles.length)
                      ? `库存：${row.listingFiles.join('、')}`
                      : '库存：不用 Listing 表，销量/库存每天从 MCP 拉（见 README）' }}
                  </div>
                </td>
                <td>{{ row.startDate || '—' }} ~ {{ row.endDate || '—' }}</td>
                <td>
                  <NButton
                    type="primary"
                    size="small"
                    :loading="importBusy"
                    :disabled="importBusy || importLoading"
                    @click="importOne(row.weekId)"
                  >
                    导入
                  </NButton>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
        <div class="form-actions">
          <NButton
            type="primary"
            :loading="importBusy"
            :disabled="importBusy || importLoading || !importScan.unimported.length"
            @click="importAll"
          >
            全部导入
          </NButton>
        </div>
      </section>
      <div v-else class="modal-empty-tip">
        没有待导入的周目录。请把新一周文件放到 <code>public/data/第x周/</code> 后再次扫描。
      </div>

      <section v-if="importResult && importResult.length" class="modal-section">
        <div class="shop-list-head">导入结果</div>
        <div class="modal-table-wrap">
          <NTable :bordered="true" :single-line="false" size="small" class="opa-table">
            <thead>
              <tr>
                <th style="width: 90px">状态</th>
                <th style="width: 140px">周次</th>
                <th>摘要</th>
                <th style="width: 148px">动作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, idx) in importResult" :key="`${row.weekId || 'wk'}-${idx}`">
                <td>
                  <NTag v-if="row.error" size="small" type="error" :bordered="false">失败</NTag>
                  <NTag v-else size="small" type="success" :bordered="false">成功</NTag>
                </td>
                <td>{{ row.weekId || '未知周次' }}</td>
                <td>
                  <template v-if="row.error">
                    <span class="trend-bad">{{ row.error }}</span>
                  </template>
                  <template v-else>
                    <div>{{ row.folderName }} · {{ row.rowCount }} 行</div>
                    <div class="shop-meta">
                      新增店铺 {{ (row.newShops || []).length }} · 新增 ASIN {{ (row.newAsins || []).length }}
                      · 未命中 {{ row.unmatchedTotal || 0 }} · Listing 新品 {{ row.listingOnlyAddedTotal || 0 }}
                    </div>
                    <div v-if="row.listingOnlyUnresolvedByFile && row.listingOnlyUnresolvedByFile.length" class="shop-meta" style="color: var(--amber)">
                      待确认：{{ row.listingOnlyUnresolvedByFile.map((x) => `${x.listingFile}(${x.count})`).join(' ｜ ') }}
                    </div>
                  </template>
                </td>
                <td>
                  <NButton
                    v-if="!row.error && row.listingOnlyUnresolvedByFile && row.listingOnlyUnresolvedByFile.length"
                    size="small"
                    secondary
                    :disabled="resolvePanel.busy"
                    @click="openResolve(row, idx)"
                  >
                    选择店铺并写入
                  </NButton>
                  <span v-else class="shop-meta">—</span>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </section>

      <section v-if="resolvePanel.show" class="modal-section resolve-card">
        <div class="shop-list-head">无法推断店铺，手动分配</div>
        <div class="shop-meta">{{ resolvePanel.message }}</div>
        <div class="modal-table-wrap">
          <NTable :bordered="true" :single-line="false" size="small" class="opa-table">
            <thead>
              <tr>
                <th style="width: 160px">ASIN</th>
                <th style="min-width: 220px">来源 Listing</th>
                <th style="min-width: 220px">店铺</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in resolvePanel.items" :key="item.asin">
                <td><span class="shop-id">{{ item.asin }}</span></td>
                <td>{{ item.listingFile || '—' }}</td>
                <td>
                  <NSelect
                    v-model:value="item.shopId"
                    :options="shopSelectOptions"
                    :disabled="resolvePanel.busy"
                    placeholder="请选择店铺"
                    filterable
                    size="small"
                  />
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
        <div class="form-actions">
          <NButton type="primary" :loading="resolvePanel.busy" :disabled="!resolveReady || resolvePanel.busy" @click="emit('submit-resolve')">
            确认写入
          </NButton>
          <NButton secondary :disabled="resolvePanel.busy" @click="emit('close-resolve')">取消</NButton>
        </div>
      </section>

      <section class="modal-section">
        <div class="shop-list-head">已导入（{{ importScan.imported.length }}）</div>
        <div v-if="!importScan.imported.length" class="modal-empty-tip">尚未导入任何周</div>
        <div v-else class="modal-table-wrap">
          <NTable :bordered="true" :single-line="false" size="small" class="opa-table">
            <thead>
              <tr>
                <th style="min-width: 260px">周文件</th>
                <th style="min-width: 170px">时间范围</th>
                <th style="width: 100px; text-align: right">行数</th>
                <th style="min-width: 170px">导入时间</th>
                <th style="width: 90px">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="wk in importScan.imported" :key="wk.id || wk.filename">
                <td>{{ wk.filename }}</td>
                <td>{{ wk.startDate }} ~ {{ wk.endDate }}</td>
                <td style="text-align: right; font-variant-numeric: tabular-nums">{{ wk.rowCount }}</td>
                <td style="font-variant-numeric: tabular-nums">{{ (wk.importedAt || '').replace('T', ' ').slice(0, 19) }}</td>
                <td>
                  <NButton size="small" type="error" secondary @click="emit('delete-week', wk)">删除</NButton>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </section>
    </div>
  </NModal>
</template>
