/**
 * 主表的纯展示逻辑：列配置、筛选、父 ASIN 分组排序、表头分组、单元格展示、剪贴板表格。
 * 这里不碰 Vue 状态，App.vue 把“怎么取值”作为参数传进来。
 */
import { sortFullCartonFirst } from './productUpdates.js'
import { toNum } from './weekSnapshot.js'

/* ================= 列配置 ================= */

/**
 * 主表两组按时间窗口排的列：每组都是 昨日 → 前 7 天 → 前 30 天。
 * 列名是内部名（周表沿用的「销量 / 广告费率 / 退货率」就是前 7 天，「月销量」等是前 30 天）。
 */
export const SALES_COL_SEQUENCE = ['昨日销量', '昨日销售额', '昨日ROI', '昨日商品利润', '销量', '销售额', '7天ROI', '7天商品利润', '月销量', '月销售额', '30天ROI', '30天商品利润', '月订单数', '日均销量', 'Vine赠品销量', '60天销量', '60天销售额', '60天ROI', '60天商品利润', '90天销量', '90天销售额', '90天ROI', '90天商品利润']
export const OPS_COL_SEQUENCE = [
  '昨日广告花费',
  '昨日广告订单',
  '昨日ACOS',
  '昨日TACOS',
  '昨日退货率',
  '昨日退款率',
  '退货率',
  '退款率',
  '7天ACOS',
  '广告费率',
  '30天退货率',
  '30天退款率',
  '30天ACOS',
  '30天TACOS',
  '60天ACOS',
  '60天TACOS',
  '60天退货率',
  '60天退款率',
  '90天ACOS',
  '90天TACOS',
  '90天退货率',
  '90天退款率',
]

/** 把 sequence 里出现的列按 sequence 的顺序聚到一起，放在其中最靠前那一列的位置 */
function gatherInOrder(arr, sequence) {
  const set = new Set(sequence)
  const at = arr.findIndex((c) => set.has(c?.name))
  if (at < 0) return arr
  const picked = sequence.map((name) => arr.find((c) => c?.name === name)).filter(Boolean)
  const rest = arr.filter((c) => !set.has(c?.name))
  const before = arr.slice(0, at).filter((c) => !set.has(c?.name)).length
  rest.splice(before, 0, ...picked)
  return rest
}

/**
 * 固定几组列的相对位置：销售、运营两组各按 昨日 → 前 7 天 → 前 30 天 排在一起；备注固定在最后。
 */
export function ensureColumnsOrder(cols) {
  let arr = Array.isArray(cols) ? cols.slice() : []
  arr = gatherInOrder(arr, SALES_COL_SEQUENCE)
  arr = gatherInOrder(arr, OPS_COL_SEQUENCE)

  const noteIdx = arr.findIndex((c) => c?.name === '备注')
  if (noteIdx >= 0) arr.push(...arr.splice(noteIdx, 1))

  return arr
}

/**
 * 合并列配置：保留浏览器里存过的顺序和显隐（只认当前可用的列），
 * 没存过时按默认顺序放默认可见列；剩下的新列追加在后面，默认列可见、其余隐藏。
 * stored 为空即“重置为默认”。
 */
export function mergeColumnConfig(available, stored, defaultOrder) {
  const availableSet = new Set(available)
  const defaultSet = new Set(defaultOrder)
  const merged = []
  const seen = new Set()
  const push = (name, visible) => {
    merged.push({ name, visible })
    seen.add(name)
  }
  for (const item of Array.isArray(stored) ? stored : []) {
    if (item && typeof item.name === 'string' && availableSet.has(item.name) && !seen.has(item.name)) {
      push(item.name, item.visible !== false)
    }
  }
  if (!merged.length) {
    for (const name of defaultOrder) if (availableSet.has(name) && !seen.has(name)) push(name, true)
  }
  for (const name of available) if (!seen.has(name)) push(name, defaultSet.has(name))
  return ensureColumnsOrder(merged)
}

/** 把 list[idx] 往前 / 往后挪一位，越界返回原数组 */
export function moveItem(list, idx, delta) {
  const next = idx + delta
  if (idx < 0 || idx >= list.length || next < 0 || next >= list.length) return list
  const arr = list.slice()
  const [item] = arr.splice(idx, 1)
  arr.splice(next, 0, item)
  return arr
}

/* ================= 筛选 ================= */

/** 静态补货的值是不是一个具体件数（不是空、不是“无需补货”） */
export function isRestockQty(value) {
  return value !== '' && value != null && value !== '无需补货' && Number.isFinite(toNum(value))
}

/** FBA 库存（可售 + 预留 + 入库中）够卖不到这么多天，算「断货风险」 */
export const STOCKOUT_RISK_DAYS = 15
/** 全部库存（FBA + 本地仓 + 已下单）够卖超过这么多天，算「库存偏多」（补货规则是不够 3 个月补 1 个月，正常最多 4 个月） */
export const OVERSTOCK_DAYS = 120

/** 补货状态（互斥，按严重程度排），补货筛选下拉就按这个顺序 */
export const SUPPLY_STATUSES = [
  { id: 'stockout-risk', label: '断货风险', tip: `FBA 可售+预留+入库中，按近 30 天日均够卖不到 ${STOCKOUT_RISK_DAYS} 天` },
  { id: 'need-unordered', label: '需补未下单', tip: '静态补货要补，本地仓和已下单都没有' },
  { id: 'need-arranged', label: '需补已部分安排', tip: '静态补货要补，有本地仓或已下单，但还不够这次的量' },
  { id: 'ok', label: '正常', tip: '不需要补货，库存也不算多' },
  { id: 'overstock', label: '库存偏多', tip: `FBA + 本地仓 + 已下单，按近 30 天日均够卖超过 ${OVERSTOCK_DAYS} 天（没销量但有库存也算）` },
]

function supplyFacts({ localWarehouse, orderedQty, needRestock, restockQty, suggestedQty }) {
  const local = toNum(localWarehouse)
  const ordered = toNum(orderedQty)
  const hasLocal = Number.isFinite(local) && local > 0
  const hasOrdered = Number.isFinite(ordered) && ordered > 0
  const ready = (hasLocal ? local : 0) + (hasOrdered ? ordered : 0)
  const covers = (qty) => {
    const n = toNum(qty)
    return Number.isFinite(n) && n > 0 && ready >= n
  }
  const stillNeed = !!needRestock && !(ready > 0 && (covers(restockQty) || covers(suggestedQty)))
  return { hasLocal, hasOrdered, ready, stillNeed }
}

const nonNeg = (v) => {
  const n = toNum(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * 一个 ASIN 的补货状态（SUPPLY_STATUSES 的 id），互斥，按严重程度先命中先算：
 * 断货风险 → 需补未下单 → 需补已部分安排 → 库存偏多 → 正常
 */
export function supplyStatus(input = {}) {
  const { sellable, reserved, inbound, monthSales } = input
  const { hasLocal, hasOrdered, ready, stillNeed } = supplyFacts(input)
  const daily = nonNeg(monthSales) / 30
  const fba = nonNeg(sellable) + nonNeg(reserved) + nonNeg(inbound)
  if (daily > 0 && fba / daily < STOCKOUT_RISK_DAYS) return 'stockout-risk'
  if (stillNeed) return hasLocal || hasOrdered ? 'need-arranged' : 'need-unordered'
  const total = fba + ready
  if (daily > 0 ? total / daily > OVERSTOCK_DAYS : total > 0) return 'overstock'
  return 'ok'
}

/**
 * 补货筛选：
 * SUPPLY_STATUSES 里的状态 id（互斥）/ ordered 已下单 / local-warehouse 本地仓有货；
 * 旧值 need-restock 需要补货 / no-restock 不需要 / need-restock-no-local-no-ordered 仍可用
 * 本地仓库 + 已下单合计 ≥ 静态补货件数或建议补货件数，视为这次已经补上，不算「需要补货」
 */
export function matchesSupplyFilter(filter, input) {
  const { needRestock } = input
  const { hasLocal, hasOrdered, stillNeed } = supplyFacts(input)
  if (SUPPLY_STATUSES.some((s) => s.id === filter)) return supplyStatus(input) === filter
  switch (filter) {
    case 'need-restock':
      return stillNeed
    case 'no-restock':
      return !stillNeed
    case 'ordered':
      return hasOrdered
    case 'local-warehouse':
      return hasLocal
    case 'need-restock-no-local-no-ordered':
      return needRestock && !hasLocal && !hasOrdered
    default:
      return true
  }
}

/* ================= 分组排序 ================= */

export function normalizeAsinKey(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
}

/**
 * 按父 ASIN 分组。
 * - 组内按排序值（主表用近 7 天销售额）降序，再把整箱产品提前；组头优先取 ASIN 等于父 ASIN 的那一行
 * - 组间按组头排序值降序，再把含整箱产品的组提前
 * get: { parentKey(row), sortValue(row), packingMode(row) }
 */
export function groupByParent(rows, get) {
  const map = new Map()
  for (const row of rows) {
    const parent = get.parentKey(row)
    if (!parent) continue
    if (!map.has(parent)) map.set(parent, [])
    map.get(parent).push(row)
  }
  const sortValue = (row) => {
    const n = get.sortValue(row)
    return Number.isFinite(n) ? n : Number.NEGATIVE_INFINITY
  }
  const result = []
  for (const [key, members] of map) {
    const sorted = sortFullCartonFirst(
      members.slice().sort((a, b) => sortValue(b) - sortValue(a)),
      get.packingMode,
    )
    const header = sorted.find((r) => normalizeAsinKey(r.asin) === normalizeAsinKey(key)) || sorted[0]
    result.push({ key, header, children: sorted.filter((r) => r !== header) })
  }
  return sortFullCartonFirst(
    result.sort((a, b) => sortValue(b.header) - sortValue(a.header)),
    (group) => ([group.header, ...group.children].some((r) => get.packingMode(r) === 'full') ? 'full' : 'mixed'),
  )
}

/** 稳定排序：按组内成员 key 的最小值升序，key 相同保持原顺序 */
export function sortGroupsBy(list, keyOf) {
  const minKey = (g) => [g.header, ...g.children].map(keyOf).reduce((m, k) => (m === undefined || k < m ? k : m), undefined)
  return list
    .map((g, index) => ({ g, index, key: minKey(g) }))
    .sort((a, b) => (a.key === b.key ? a.index - b.index : a.key < b.key ? -1 : 1))
    .map((x) => x.g)
}

/**
 * 表格里一组一行：多成员的组不显示父 ASIN 自己那一行（它只是组名），
 * 只剩父体一行时照常显示。
 */
export function flattenGroups(groups) {
  const rows = []
  for (const g of groups) {
    let members = [g.header, ...g.children]
    if (members.length > 1) {
      const withoutParent = members.filter((r) => normalizeAsinKey(r.asin) !== g.key)
      if (withoutParent.length) members = withoutParent
    }
    members.forEach((row, idx) => rows.push({ row, groupKey: g.key, isGroupHead: idx === 0, groupSize: members.length }))
  }
  return rows
}

/* ================= 表头 / 单元格 ================= */

/** 时间窗口在堆叠单元格内自上而下的排列顺序 */
export const STACKED_WINDOWS = ['昨日', '前7天', '前30天', '前60天', '前90天']

/**
 * 主表紧凑列规格：
 * - 销售与运营的核心指标按五个时间窗口纵向对齐
 * - 广告花费 / 广告单 / 自然单收拢到紧邻右侧的「广告 · 订单」列，按同样的窗口逐行对齐
 * - 产品分类嵌入左侧「产品」列，建议补货与批次进度合并
 */
export const COMPACT_COL_SPECS = [
  {
    id: 'metric-sales',
    kind: 'windowed',
    label: '销量',
    group: '销售',
    numeric: true,
    colClass: 'col-sales',
    slots: { 昨日: '昨日销量', 前7天: '销量', 前30天: '月销量', 前60天: '60天销量', 前90天: '90天销量' },
  },
  {
    id: 'metric-revenue',
    kind: 'windowed',
    label: '销售额',
    group: '销售',
    numeric: true,
    colClass: 'col-revenue',
    slots: { 昨日: '昨日销售额', 前7天: '销售额', 前30天: '月销售额', 前60天: '60天销售额', 前90天: '90天销售额' },
  },
  {
    id: 'metric-roi',
    kind: 'windowed',
    label: 'ROI',
    group: '销售',
    numeric: true,
    colClass: 'col-roi',
    slots: { 昨日: '昨日ROI', 前7天: '7天ROI', 前30天: '30天ROI', 前60天: '60天ROI', 前90天: '90天ROI' },
  },
  {
    id: 'metric-profit',
    kind: 'windowed',
    label: '商品利润 / 利润率',
    group: '销售',
    numeric: true,
    colClass: 'col-profit',
    slots: { 昨日: '昨日商品利润', 前7天: '7天商品利润', 前30天: '30天商品利润', 前60天: '60天商品利润', 前90天: '90天商品利润' },
  },
  {
    id: 'metric-acos',
    kind: 'windowed',
    label: 'ACOS',
    group: '运营',
    numeric: true,
    colClass: 'col-rate',
    slots: { 昨日: '昨日ACOS', 前7天: '7天ACOS', 前30天: '30天ACOS', 前60天: '60天ACOS', 前90天: '90天ACOS' },
  },
  {
    id: 'metric-tacos',
    kind: 'windowed',
    label: 'TACOS',
    group: '运营',
    numeric: true,
    colClass: 'col-rate',
    slots: { 昨日: '昨日TACOS', 前7天: '广告费率', 前30天: '30天TACOS', 前60天: '60天TACOS', 前90天: '90天TACOS' },
  },
  {
    id: 'metric-return',
    kind: 'windowed',
    label: '退货率',
    group: '运营',
    numeric: true,
    colClass: 'col-rate',
    slots: { 昨日: '昨日退货率', 前7天: '退货率', 前30天: '30天退货率', 前60天: '60天退货率', 前90天: '90天退货率' },
  },
  {
    id: 'metric-refund',
    kind: 'windowed',
    label: '退款率',
    group: '运营',
    numeric: true,
    colClass: 'col-rate',
    slots: { 昨日: '昨日退款率', 前7天: '退款率', 前30天: '30天退款率', 前60天: '60天退款率', 前90天: '90天退款率' },
  },
  {
    id: 'window-extra',
    kind: 'window-extra',
    label: '广告 / 自然订单',
    headerLines: ['广告 · 订单', ''],
    dataLabel: '广告花费/广告单/自然单',
    group: '',
    numeric: true,
    colClass: 'col-win-extra',
    // 每行一个窗口，三格对齐：花费 / 广告单 / 自然单（自然单 = 总订单 - 广告订单）
    parts: [
      { id: 'spend', label: '花费' },
      { id: 'ad', label: '广告单' },
      { id: 'organic', label: '自然单' },
    ],
    slots: {
      昨日: [
        { col: '昨日广告花费', part: 'spend' },
        { col: '昨日广告订单', part: 'ad' },
        { col: '昨日自然订单', part: 'organic' },
      ],
      前7天: [
        { col: '7天广告花费', part: 'spend' },
        { col: '7天广告订单', part: 'ad' },
        { col: '7天自然订单', part: 'organic' },
      ],
      前30天: [
        { col: '30天广告花费', part: 'spend' },
        { col: '30天广告订单', part: 'ad' },
        { col: '30天自然订单', part: 'organic' },
      ],
      前60天: [
        { col: '60天广告花费', part: 'spend' },
        { col: '60天广告订单', part: 'ad' },
        { col: '60天自然订单', part: 'organic' },
      ],
      前90天: [
        { col: '90天广告花费', part: 'spend' },
        { col: '90天广告订单', part: 'ad' },
        { col: '90天自然订单', part: 'organic' },
      ],
    },
  },
  {
    id: 'tier-combo',
    kind: 'tier-combo',
    label: '补货档位',
    dataLabel: '补货档位',
    group: '补货',
    numeric: true,
    colClass: 'col-tier',
    members: ['补货档位', '占款'],
  },
  {
    id: 'plan-combo',
    kind: 'plan-combo',
    label: '建议 / 进度',
    dataLabel: '建议补货/批次进度',
    group: '补货',
    numeric: true,
    colClass: 'col-plan',
    // 节前补货 / 采购金额 叠在建议补货下面（行有五个窗口高，竖向有空间；单开列会挤掉产品列）
    members: ['建议补货', '批次进度', '节前补货', '采购金额'],
  },
]

const GROUPED_SPEC_GROUPS = new Set(['销售', '运营'])
/** 主表自带的单列（不算「手动打开的额外列」，不影响 fit-table） */
const SINGLE_COL_CLASS = {
  静态补货: 'col-restock',
  补货档位: 'col-tier',
  备注: 'col-note',
}
const WINDOW_EXTRA_SPEC = COMPACT_COL_SPECS.find((s) => s.kind === 'window-extra')

function specMembers(spec) {
  if (spec.kind === 'windowed') return Object.values(spec.slots)
  if (spec.kind === 'window-extra') {
    return Object.values(spec.slots).flatMap((items) => items.map((it) => it.col))
  }
  return spec.members || []
}

function materializeSpec(spec, visibleSet) {
  if (spec.kind === 'windowed') {
    const slots = {}
    const sourceCols = []
    for (const w of STACKED_WINDOWS) {
      const col = spec.slots[w]
      if (col && visibleSet.has(col)) {
        slots[w] = col
        sourceCols.push(col)
      }
    }
    if (!sourceCols.length) return null
    return { ...spec, dataLabel: spec.label, slots, sourceCols }
  }
  if (spec.kind === 'window-extra') {
    const slots = {}
    const sourceCols = []
    for (const w of STACKED_WINDOWS) {
      const items = (spec.slots[w] || []).filter((it) => visibleSet.has(it.col))
      if (items.length) {
        slots[w] = items
        sourceCols.push(...items.map((it) => it.col))
      }
    }
    if (!sourceCols.length) return null
    const used = new Set(Object.values(slots).flatMap((items) => items.map((it) => it.part)))
    const parts = spec.parts.filter((p) => used.has(p.id))
    const dataLabel = parts.length === spec.parts.length ? spec.dataLabel : parts.map((p) => p.label).join('/')
    return { ...spec, parts, dataLabel, slots, sourceCols }
  }
  if (spec.kind === 'tier-combo') {
    const hasTier = visibleSet.has('补货档位')
    const hasCapital = visibleSet.has('占款')
    if (!hasTier && !hasCapital) return null
    const label = hasTier ? '补货档位' : '占款'
    return { ...spec, label, dataLabel: hasTier && hasCapital ? '补货档位/占款' : label, hasTier, hasCapital, sourceCols: spec.members.filter((m) => visibleSet.has(m)) }
  }
  const hasSuggested = visibleSet.has('建议补货')
  const hasProgress = visibleSet.has('批次进度')
  const hasSplit = visibleSet.has('节前补货')
  const hasAmount = visibleSet.has('采购金额')
  if (!hasSuggested && !hasProgress && !hasSplit && !hasAmount) return null
  // 建议补货 + 节前补货合成一格叫「补货结论」（2026-12-18）
  const label = hasSuggested && hasProgress ? '建议 / 进度' : hasSuggested ? '补货结论' : hasProgress ? '批次进度' : '节前补货'
  return {
    ...spec,
    label,
    dataLabel: hasSuggested && hasProgress ? '建议补货/批次进度' : label,
    hasSuggested,
    hasProgress,
    hasSplit,
    hasAmount,
    sourceCols: spec.members.filter((m) => visibleSet.has(m)),
  }
}

/**
 * 把「当前可见的非固定列」折叠成主表渲染列：
 * - 产品分类并入左侧「产品」列（通过 showCategory 控制）
 * - 核心时间窗口列（销售 + 运营）连贯排列，「广告 · 订单」列紧随其后对齐同样的窗口行
 * - 自动在首个堆叠时间窗口列前插入「周期」轴列，仅列出当前有可见指标的窗口
 * - 其余字段（如 静态补货、备注，以及用户在字段设置里手动打开的库存/店铺等列）原样作为单列渲染
 */
export function buildCompactTableColumns(visibleColNames, groupOf = {}) {
  const names = Array.isArray(visibleColNames) ? visibleColNames : []
  const visibleSet = new Set(names)
  const showCategory = visibleSet.has('产品分类')

  const specByMember = new Map()
  for (const spec of COMPACT_COL_SPECS) {
    for (const m of specMembers(spec)) specByMember.set(m, spec)
  }

  const emittedSpecs = new Set()
  const emittedGroups = new Set()
  const columns = []
  let wantWindowExtra = false
  let windowExtraFallbackIndex = -1

  const emitSpec = (spec) => {
    if (emittedSpecs.has(spec.id)) return
    emittedSpecs.add(spec.id)
    const built = materializeSpec(spec, visibleSet)
    if (built) columns.push(built)
  }

  for (const name of names) {
    if (name === '产品分类') continue
    const spec = specByMember.get(name)
    if (spec) {
      if (spec.kind === 'window-extra') {
        wantWindowExtra = true
        if (windowExtraFallbackIndex < 0) windowExtraFallbackIndex = columns.length
        continue
      }
      if (GROUPED_SPEC_GROUPS.has(spec.group)) {
        if (emittedGroups.has(spec.group)) continue
        emittedGroups.add(spec.group)
        for (const s of COMPACT_COL_SPECS) if (s.group === spec.group) emitSpec(s)
      } else {
        emitSpec(spec)
      }
      continue
    }
    const colClass = SINGLE_COL_CLASS[name] || 'col-extra'
    columns.push({
      id: name,
      kind: 'single',
      name,
      label: name,
      dataLabel: name,
      group: groupOf[name] || '',
      colClass,
      sourceCols: [name],
    })
  }

  if (wantWindowExtra) {
    const builtExtra = materializeSpec(WINDOW_EXTRA_SPEC, visibleSet)
    if (builtExtra) {
      let lastWindowed = -1
      for (let i = columns.length - 1; i >= 0; i -= 1) {
        if (columns[i].kind === 'windowed') {
          lastWindowed = i
          break
        }
      }
      const insertAt = lastWindowed >= 0 ? lastWindowed + 1 : windowExtraFallbackIndex
      columns.splice(insertAt, 0, builtExtra)
    }
  }

  const activeWindows = STACKED_WINDOWS.filter((w) =>
    columns.some((col) => (col.kind === 'windowed' || col.kind === 'window-extra') && col.slots[w]),
  )
  if (activeWindows.length) {
    let insertAt = columns.findIndex((col) => col.kind === 'windowed' || col.kind === 'window-extra')
    const group = columns[insertAt]?.group
    while (group && insertAt > 0 && columns[insertAt - 1]?.group === group) insertAt -= 1
    columns.splice(insertAt, 0, {
      id: 'window-axis',
      kind: 'window-axis',
      label: '周期',
      dataLabel: '周期',
      group: '',
      colClass: 'col-window',
      sourceCols: [],
    })
  }

  const hasExtraCols = columns.some((col) => col.kind === 'single' && col.colClass === 'col-extra')

  return { columns, activeWindows, showCategory, hasExtraCols }
}

/** 表头分组：跳过固定列，相邻同组列合并；没有组名的列各占一格 */
export function buildHeaderGroups(displayCols, groupOf) {
  const out = []
  for (const col of displayCols) {
    if (col.fixed) continue
    const name = (groupOf && groupOf[col.name]) || col.group || ''
    const last = out[out.length - 1]
    if (last && name && last.name === name) last.span += 1
    else out.push({ name, span: 1, first: col.id || col.name })
  }
  return out
}

/** 计算两个 YYYY-MM-DD 日期相差的自然周数（周一为一周起点） */
function calendarWeekDiff(fromDate, toDate) {
  const from = Date.parse(`${fromDate}T00:00:00Z`)
  const to = Date.parse(`${toDate}T00:00:00Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  const mondayOf = (ms) => {
    const day = new Date(ms).getUTCDay()
    return ms - ((day + 6) % 7) * 86400000
  }
  return Math.round((mondayOf(to) - mondayOf(from)) / (7 * 86400000))
}

/** 批次相对时间标签：逾期 N 天 / 今天 / N 天后（≤7天）/ 下周 / 下下周 / N 周后 */
export function relativeBatchLabel(inDays, today = '', date = '') {
  if (inDays == null) return ''
  if (inDays < 0) return `逾期 ${-inDays} 天`
  if (inDays === 0) return '今天'
  if (inDays <= 7) return `${inDays} 天后`
  const calWeeks = today && date ? calendarWeekDiff(today, date) : null
  const weeks = calWeeks != null && calWeeks > 0 ? calWeeks : Math.max(1, Math.round(inDays / 7))
  if (weeks === 1) return '下周'
  if (weeks === 2) return '下下周'
  return `${weeks} 周后`
}

/** 建议补货单元格：第一行件数，第二行「相对时间 · 批次」（今天 / N 天后 / 下周 / 下下周 / N 周后 / 逾期 N 天）；7 天内 soon、逾期 bad */
export function suggestedView(suggested, hasPlan, today = '') {
  const s = suggested || { state: 'none' }
  if (s.state === 'pending') {
    const label = relativeBatchLabel(s.inDays, today, s.date)
    const tone = s.inDays != null && s.inDays < 0 ? 'bad' : s.inDays != null && s.inDays <= 7 ? 'soon' : ''
    return { qty: `${s.qty} 件`, sub: label ? `${label} · ${s.batch}` : s.batch, tone }
  }
  if (s.state === 'done') return { qty: '', sub: '已发完', tone: 'done' }
  return { qty: '', sub: hasPlan ? '计划不补' : '', tone: '' }
}

/** 静态补货里要人工看的提示（新品、断货周只进悬停提示） */
const RESTOCK_REVIEW_FLAGS = ['下滑', '爆量', '停滞']

function fmtQty(n) {
  const v = Number(n)
  if (!Number.isFinite(v)) return '—'
  return Math.round(v).toLocaleString('en-US')
}

/**
 * 静态补货单元格：第一行永远是结论——「补 N 件」（单位由模板加）/ 「停滞-人工」/ 「够用」（ok=true，淡灰）；
 * 第二行「月销 M · 覆盖 x.x 月」（紧凑模式拆两行）。下滑 / 爆量 / 停滞这些人工提示只在要补时显示，够用时只进悬停提示。
 * 算不出返回 null
 */
export function restockView(decision) {
  const d = decision || {}
  if (!d.text) return null
  const subParts = d.monthly > 0 ? [`月销 ${fmtQty(d.monthly)}`, `覆盖 ${d.coverMonths.toFixed(1)} 月`] : ['近 4 周没有销量']
  const ok = !d.qty && d.text === '无需补货'
  return {
    qty: d.qty ? String(d.qty) : '',
    boxes: d.boxes ? `${d.boxes} 箱` : '',
    status: d.qty ? '' : ok ? '够用' : d.text,
    ok,
    sub: subParts.join(' · '),
    subParts,
    flags: ok ? [] : (d.flags || []).filter((f) => RESTOCK_REVIEW_FLAGS.includes(f)),
  }
}

/** 静态补货的悬停提示：怎么算出来的 + 需要人工看的点；config 是补货配置（3 个月 / 1 个月） */
export function restockTitle(decision, config) {
  const d = decision || {}
  if (!d.text) return '没有周销量或 FBA 库存数据，算不出静态补货'
  const b = d.basis || {}
  const p = d.parts || {}
  const cover = config?.coverMonths ?? 3
  const lines = [
    `月销 ${fmtQty(d.monthly)} 件（指数平滑周销 × 30/7${b.vineAdjusted ? '，已扣 Vine' : ''}）`,
  ]
  if (b.declining) {
    lines.push(`下滑：近 4 周均折月 ${fmtQty(b.recentMonthly)}，比平滑值 ${fmtQty(b.smoothedMonthly)} 低，按低的算`)
  }
  lines.push(
    `库存位置 ${fmtQty(d.position)} = FBA ${fmtQty(p.fbaTotal)} + 本地仓 ${fmtQty(p.localWarehouse)} + 已下单 ${fmtQty(p.orderedQty)}`,
    `阈值 ${fmtQty(d.threshold)} = ${cover} 个月${p.cycleWeeks ? ` + 补货用时 ${p.cycleWeeks} 周` : ''}`,
  )
  if (d.coverMonths != null) lines.push(`覆盖 ${d.coverMonths.toFixed(1)} 个月`)
  if (b.surge) lines.push('爆量：上周销量是前 4 周均的 2 倍以上，确认是否持续')
  if (b.stalled) lines.push('停滞：近 4 周没有销量，人工确认是不是断货')
  if (b.isNew) lines.push(`新品：出单 ${b.weeksOnSale} 周，爬坡期月销偏低`)
  if (b.stockoutWeeks?.length) {
    lines.push(`近 ${config?.stockoutLookbackWeeks ?? 8} 周断货周：${b.stockoutWeeks.join('、')}（没有剔除）`)
  }
  lines.push('只做预警，实际发货以「建议补货」为准')
  return lines.join('\n')
}

/** 批次进度：已发 / 计划件数 + 百分比；没有计划件数返回 null */
export function progressView(summary) {
  if (!summary?.plannedQty) return null
  return {
    text: `${summary.shippedQty} / ${summary.plannedQty.toLocaleString('en-US')}`,
    pct: (summary.shippedQty / summary.plannedQty) * 100,
  }
}

/* ================= 剪贴板表格 ================= */

/** 单元格转文本：null/undefined 为空，换行和制表符换成空格，免得粘贴后错行 */
function cellText(v) {
  return v == null ? '' : String(v).replace(/[\r\n\t]+/g, ' ')
}

function escapeHtml(text) {
  return cellText(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 带边框的 HTML 表格：粘贴进 Word / Excel 保留表格 */
export function buildClipboardTableHtml(header, rows) {
  const cellStyle = 'border:1px solid #999;padding:4px 8px;'
  const headHtml = header
    .map((h) => `<th style="${cellStyle}background:#f0f0f0;font-weight:bold;">${escapeHtml(h)}</th>`)
    .join('')
  const bodyHtml = rows
    .map((row) => `<tr>${header.map((_, i) => row[i]).map((v) => `<td style="${cellStyle}">${escapeHtml(v)}</td>`).join('')}</tr>`)
    .join('')
  return `<table style="border-collapse:collapse;"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`
}

/** 转为全角字符：聊天框多为非等宽字体，只有全角字符宽度一致，才能保证各列对齐 */
export function toFullWidth(text) {
  return String(text)
    .replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0))
    .replace(/ /g, '　')
    .replace(/×/g, 'ｘ')
    .replace(/—/g, '－')
}

/** 纯文本表格：所有字符全角，每列用全角空格补齐到同一长度 */
export function buildClipboardTableText(header, rows) {
  const cells = [header, ...rows].map((row) => header.map((_, i) => toFullWidth(cellText(row[i]))))
  const widths = header.map((_, i) => Math.max(...cells.map((row) => [...row[i]].length)))
  const pad = (v, i) => v + '　'.repeat(widths[i] - [...v].length)
  const line = (row) => row.map(pad).join('｜')
  const divider = widths.map((w) => '－'.repeat(w)).join('＋')
  return [line(cells[0]), divider, ...cells.slice(1).map(line)].join('\n')
}
