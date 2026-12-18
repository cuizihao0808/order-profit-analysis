<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NConfigProvider,
  NDropdown,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NRadioButton,
  NRadioGroup,
  NSelect,
  NSwitch,
  NTable,
  NTag,
  darkTheme,
  dateZhCN,
  zhCN,
} from 'naive-ui'
import ProductProfitStack from './components/ProductProfitStack.vue'
import { productProfit } from './lib/productProfit.js'
import focusConfig from './data/focusProducts.json'
import { decideRestock } from './lib/restockRules.js'
import { RATE_CNY, addDays, estimateProfit, referencePrices } from './lib/dailyFacts.js'
import { INVOICE_UP, TIER_STATES, adjustedProfit, buildTierTip, countTiers, decideMarginTier, restockConflictTone, tierSummary } from './lib/marginTier.js'
import { buildProductPatchTargets } from './lib/productUpdates.js'
import {
  buildClipboardTableHtml,
  buildClipboardTableText,
  buildCompactTableColumns,
  buildHeaderGroups,
  ensureColumnsOrder,
  flattenGroups,
  groupByParent,
  isRestockQty,
  matchesSupplyFilter,
  SUPPLY_STATUSES,
  supplyStatus,
  mergeColumnConfig,
  moveItem,
  normalizeAsinKey,
  relativeBatchLabel,
  restockTitle as buildRestockTitle,
  restockView as buildRestockView,
  sortGroupsBy,
} from './lib/tableView.js'
import { findShopByCode } from './lib/replenishmentPlan.js'
import { baselineDaily, dynamicSuggestedTitle, dynamicSuggestedView, restockConclusion, restockSplit, restockSplitView, simulateRestock } from './lib/dynamicRestock.js'
import { buildSeries, fmtNum } from './lib/trendMetrics.js'
import {
  formatRoi,
  isWeekFieldAlert,
  pairedText,
  shopCodeOf,
  toNum,
  weekRoi,
  weightTypeText as productWeightTypeText,
} from './lib/weekSnapshot.js'
import { useReplenishment } from './composables/useReplenishment.js'
import { useTrendWeeks } from './composables/useTrendWeeks.js'
import { writeClipboard } from './utils/clipboard.js'
import FilterChip from './components/FilterChip.vue'
import RestockSimDetail from './components/RestockSimDetail.vue'
import TrendPanel from './components/TrendPanel.vue'
import WeeklyProfitPanel from './components/WeeklyProfitPanel.vue'
import AdPerformanceBoard from './components/AdPerformanceBoard.vue'


/* ================= 常量 ================= */
const FIXED_COLS = ['品名', 'ASIN'] // 品名列里带主图
const COL_CONFIG_KEY = 'opa:column-config:v14'
/**
 * 旧版列配置沿用列顺序，只改几列的显隐：
 * - v6 → v7：销量 / 销售额改成近 7 天，把近 7 天销售额打开
 * - v7 → v8：Vine赠品销量 不在主表展示（数据照常每天写入，在对话里问）
 * - v8 → v9：打开昨日销量 / 昨日广告花费 / 昨日广告订单 / 昨日ACOS
 * - v9 → v10：打开前7天ACOS 和前30天退货率 / 退款率 / ACOS / TACOS
 * - v10 → v11：默认隐藏「批次进度」，主表补货区只保留「静态补货」与「建议补货」
 * - v11 → v12：加「补货档位」，插在「静态补货」前面（所有旧版配置都补，见 loadStoredConfig）
 * - v12 → v13：「补充明细」改成五个窗口的广告花费 / 广告单 / 自然单，隐藏月订单数 / 日均销量（新列默认可见，不用列）
 * - v13 → v14：建议补货 + 节前补货合成「补货结论」，「静态补货」只是预警，默认隐藏（字段设置里能再打开）
 */
const SHOW_WINDOWED = ['7天ACOS', '30天退货率', '30天退款率', '30天ACOS', '30天TACOS']
const SHOW_YESTERDAY = ['昨日销量', '昨日广告花费', '昨日广告订单', '昨日ACOS', ...SHOW_WINDOWED]
const HIDE_V13 = ['月订单数', '日均销量']
const HIDE_V14 = ['静态补货']
const LEGACY_COL_CONFIGS = [
  { key: 'opa:column-config:v13', show: [], hide: HIDE_V14 },
  { key: 'opa:column-config:v12', show: [], hide: [...HIDE_V13, ...HIDE_V14] },
  { key: 'opa:column-config:v11', show: [], hide: [...HIDE_V13, ...HIDE_V14] },
  { key: 'opa:column-config:v10', show: [], hide: ['批次进度', ...HIDE_V13, ...HIDE_V14] },
  { key: 'opa:column-config:v9', show: SHOW_WINDOWED, hide: ['批次进度', ...HIDE_V13, ...HIDE_V14] },
  { key: 'opa:column-config:v8', show: SHOW_YESTERDAY, hide: ['批次进度', ...HIDE_V13, ...HIDE_V14] },
  { key: 'opa:column-config:v7', show: SHOW_YESTERDAY, hide: ['Vine赠品销量', '批次进度', ...HIDE_V13, ...HIDE_V14] },
  { key: 'opa:column-config:v6', show: ['销售额', ...SHOW_YESTERDAY], hide: ['Vine赠品销量', '批次进度', ...HIDE_V13, ...HIDE_V14] },
]
/** 商品利润与广告订单共用的五个时间窗口 */
const METRIC_WINDOWS = [
  { prefix: '昨日', win: 'yesterday' },
  { prefix: '7天', win: 'sales7' },
  { prefix: '30天', win: 'sales30' },
  { prefix: '60天', win: 'd60' },
  { prefix: '90天', win: 'd90' },
]
const PROFIT_WINDOWS = Object.fromEntries(METRIC_WINDOWS.map(({ prefix, win }) => [prefix + '商品利润', win]))
const PROFIT_NAMES = Object.keys(PROFIT_WINDOWS)
const AD_ORDER_FACT_COLS = Object.fromEntries(
  METRIC_WINDOWS.flatMap(({ prefix, win }) => [
    ...(prefix === '昨日'
      ? []
      : [
          [`${prefix}广告花费`, { win, field: 'adCost', fmt: 'money' }],
          [`${prefix}广告订单`, { win, field: 'adOrders', fmt: 'int' }],
        ]),
    [`${prefix}自然订单`, { win, field: 'organicOrders', fmt: 'int' }],
  ]),
)
const AD_ORDER_COL_NAMES = Object.keys(AD_ORDER_FACT_COLS)
const SHOP_FILTER_KEY = 'opa:shop-filter:v1'
/** 旧版会记住补货筛选；现在每次打开都回到「全部」，启动时顺手清掉这个旧 key */
const LEGACY_SUPPLY_FILTER_KEY = 'opa:supply-filter:v1'
const VIEW_KEY = 'opa:view:v1'
const DEV_SESSION_KEY = 'opa:dev-session:v1'

/** 表头分组：列名 → 组名；相邻同组的列合并成一个组头，不在表里的列不显示组名 */
const COL_GROUPS = {
  销售: [...PROFIT_NAMES, '销量', '昨日销量', '月销量', '月销售额', '昨日销售额', '昨日ROI', '7天ROI', '30天ROI', '60天销量', '60天销售额', '60天ROI', '90天销量', '90天销售额', '90天ROI', '月订单数', '日均销量', 'Vine赠品销量', '销售额', '平均日销', '含税销售额', '净销售额', '平均售价', '广告销售额', '广告销量', '多渠道销量'],
  利润: ['采购成本', '毛利润', '毛利率', 'ROI', '净毛利率', '平均毛利润', '合计成本', '头程成本', '采购均价', '头程均价'],
  运营: ['广告费率', '广告花费', '退货率', '退款率', '昨日广告花费', '昨日广告订单', ...AD_ORDER_COL_NAMES, '昨日ACOS', '昨日TACOS', '昨日退货率', '昨日退款率', '7天ACOS', '30天退货率', '30天退款率', '30天ACOS', '30天TACOS', '60天ACOS', '60天TACOS', '60天退货率', '60天退款率', '90天ACOS', '90天TACOS', '90天退货率', '90天退款率', '退货量', '退款量', '退款金额', '推广费', '平台费', 'FBA发货费'],
  库存: ['可售', '入库中', '不可售', '预留', 'FBA总量', '本地仓库', '已下单', '补货用时'],
  补货: ['补货档位', '静态补货', '建议补货', '批次进度', '节前补货', '采购金额', '占款'],
}
/** 利润类列只按周看，放在展开行「周利润」里，主表不出现 */
const PROFIT_ONLY_COLS = new Set(COL_GROUPS.利润)
const GROUP_OF_COL = Object.fromEntries(Object.entries(COL_GROUPS).flatMap(([g, cols]) => cols.map((c) => [c, g])))

/** 每日 MCP 列的时间窗口（列名是内部名） */
const COL_WINDOWS = {
  昨日: ['昨日销量', '昨日销售额', '昨日ROI', '昨日广告花费', '昨日广告订单', '昨日ACOS', '昨日TACOS', '昨日退货率', '昨日退款率'],
  前7天: ['销量', '销售额', '7天ROI', '退货率', '退款率', '7天ACOS', '广告费率'],
  前30天: ['月销量', '月销售额', '30天ROI', '月订单数', '日均销量', 'Vine赠品销量', '30天退货率', '30天退款率', '30天ACOS', '30天TACOS'],
  前60天: ['60天销量', '60天销售额', '60天ROI', '60天ACOS', '60天TACOS', '60天退货率', '60天退款率'],
  前90天: ['90天销量', '90天销售额', '90天ROI', '90天ACOS', '90天TACOS', '90天退货率', '90天退款率'],
}
for (const name of [...AD_ORDER_COL_NAMES, ...PROFIT_NAMES]) {
  const prefix = METRIC_WINDOWS.find((w) => name.startsWith(w.prefix)).prefix
  COL_WINDOWS[prefix === '昨日' ? '昨日' : `前${prefix}`].push(name)
}
const WINDOW_OF_COL = Object.fromEntries(Object.entries(COL_WINDOWS).flatMap(([w, cols]) => cols.map((c) => [c, w])))

/**
 * 补货筛选：先「待处理」（断货风险 + 需补未下单 + 慎补/不补却有待发），再五个互斥状态（lib/tableView.js 的
 * SUPPLY_STATUSES），最后两个不互斥的「已下单 / 本地仓有货」（本地仓有货 + 单店才能导出 PDF）。
 * 原来的「库存健康」筛选并进来了：它只看可售+预留 vs 月销，不算在途，跟补货重复。
 */
const SUPPLY_EXTRA_OPTIONS = [
  { value: 'ordered', label: '已下单' },
  { value: 'local-warehouse', label: '本地仓有货' },
]
const ATTENTION_FILTER = 'attention'
/** 待处理里的三类，提示条按这个顺序列 */
const ATTENTION_KINDS = [
  { id: 'stockout-risk', label: '断货风险' },
  { id: 'need-unordered', label: '需补未下单' },
  { id: 'tier-conflict', label: '利润低不补但会缺货' },
]

/**
 * ASIN 主数据字段（存于 src/data/products/{shopId}.json）
 * 仅保留下列主属性，其余属性从 xlsx 快照取：
 *   asin / parentAsin / name / category / restockCycle / inventory fields
 */
const MASTER_COL_TO_KEY = {
  ASIN: 'asin',
  '父ASIN': 'parentAsin',
  '品名': 'name',
}

/** Naive UI 暗黑主题全局微调：大字号、深炭底色、现代蓝主色 */
const naiveThemeOverrides = {
  common: {
    fontSize: '14px',
    fontSizeMedium: '14px',
    fontSizeSmall: '13px',
    fontSizeTiny: '12px',
    borderRadius: '8px',
    bodyColor: '#101014',
    cardColor: '#18181c',
    modalColor: '#18181c',
    popoverColor: '#22232c',
    tableColor: '#18181c',
    tableHeaderColor: '#1e2028',
    tableColorHover: '#232530',
    borderColor: 'rgba(255, 255, 255, 0.10)',
    dividerColor: 'rgba(255, 255, 255, 0.08)',
    primaryColor: '#3b82f6',
    primaryColorHover: '#60a5fa',
    primaryColorPressed: '#2563eb',
    primaryColorSuppl: '#3b82f6',
  },
  Button: {
    fontWeight: '600',
    textColorPrimary: '#ffffff',
    textColorHoverPrimary: '#ffffff',
    textColorPressedPrimary: '#ffffff',
    textColorFocusPrimary: '#ffffff',
    textColorDisabledPrimary: 'rgba(255, 255, 255, 0.55)',
  },
  Radio: {
    buttonTextColorActive: '#60a5fa',
    buttonTextColorHover: '#93c5fd',
    buttonBorderColorActive: '#3b82f6',
    buttonColorActive: 'rgba(59, 130, 246, 0.16)',
  },
  Switch: {
    railColorActive: '#3b82f6',
  },
  Card: {
    titleFontSizeMedium: '16px',
    titleFontWeight: '700',
  },
}

/** 产品分类选项 */
const CATEGORY_OPTIONS = ['正常', '新品', '观望', '放弃']
const categorySelectOptions = CATEGORY_OPTIONS.map((c) => ({ label: c, value: c }))
const batchCategoryOptions = CATEGORY_OPTIONS.map((c) => ({ key: c, label: c }))

/**
 * 扩展列定义：
 * - type='edit-select' 可编辑下拉；存于 products.json
 * - type='edit-num'    可编辑数字；存于 products.json
 * - type='calc'        公式计算，不可编辑
 */
const EXTRA_COLS = [
  ...PROFIT_NAMES.map((name) => ({ name, key: PROFIT_WINDOWS[name] + 'Profit', type: 'calc' })),
  { name: '备注', key: 'note', type: 'edit-week-text' },
  { name: '产品分类', key: 'category', type: 'edit-select', options: CATEGORY_OPTIONS },
  { name: '昨日销量', key: 'sales1', type: 'display-num' },
  { name: '昨日广告花费', key: 'adSpend1', type: 'display-money' },
  { name: '昨日广告订单', key: 'adOrders1', type: 'display-num' },
  { name: '昨日ACOS', key: 'adAcos1', type: 'display-pct' },
  { name: '昨日销售额', key: 'factRevenue1', type: 'calc' },
  { name: '昨日ROI', key: 'factRoi1', type: 'calc' },
  { name: '昨日TACOS', key: 'factTacos1', type: 'calc' },
  { name: '昨日退货率', key: 'factReturn1', type: 'calc' },
  { name: '昨日退款率', key: 'factRefund1', type: 'calc' },
  { name: '7天ACOS', key: 'adAcos7', type: 'display-pct' },
  { name: '30天退货率', key: 'returnRate30', type: 'display-pct' },
  { name: '30天退款率', key: 'refundRate30', type: 'display-pct' },
  { name: '30天ACOS', key: 'adAcos', type: 'display-pct' },
  { name: '30天TACOS', key: 'adAcoas', type: 'display-pct' },
  { name: '月销量', key: 'monthSales', type: 'display-num' },
  { name: '月销售额', key: 'monthRevenue', type: 'display-money' },
  { name: '7天ROI', key: 'factRoi7', type: 'calc' },
  { name: '30天ROI', key: 'factRoi30', type: 'calc' },
  { name: '60天销量', key: 'fact60天销量', type: 'calc' },
  { name: '60天销售额', key: 'fact60天销售额', type: 'calc' },
  { name: '60天ROI', key: 'fact60天ROI', type: 'calc' },
  { name: '90天销量', key: 'fact90天销量', type: 'calc' },
  { name: '90天销售额', key: 'fact90天销售额', type: 'calc' },
  { name: '90天ROI', key: 'fact90天ROI', type: 'calc' },
  { name: '60天ACOS', key: 'fact60天ACOS', type: 'calc' },
  { name: '60天TACOS', key: 'fact60天TACOS', type: 'calc' },
  { name: '60天退货率', key: 'fact60天退货率', type: 'calc' },
  { name: '60天退款率', key: 'fact60天退款率', type: 'calc' },
  { name: '90天ACOS', key: 'fact90天ACOS', type: 'calc' },
  { name: '90天TACOS', key: 'fact90天TACOS', type: 'calc' },
  { name: '90天退货率', key: 'fact90天退货率', type: 'calc' },
  { name: '90天退款率', key: 'fact90天退款率', type: 'calc' },
  ...AD_ORDER_COL_NAMES.map((name) => ({ name, key: `fact${name}`, type: 'calc' })),
  { name: '月订单数', key: 'monthOrders', type: 'display-num' },
  { name: '日均销量', key: 'dailySales', type: 'display-dec' },
  { name: 'Vine赠品销量', key: 'vineGiftSales', type: 'display-num' },
  { name: '可售', key: 'sellable', type: 'display-num' },
  { name: '入库中', key: 'inbound', type: 'display-num' },
  { name: '不可售', key: 'unsellable', type: 'display-num' },
  { name: '预留', key: 'reserved', type: 'display-num' },
  { name: 'FBA总量', key: 'fbaTotal', type: 'display-num' },
  { name: '本地仓库', key: 'localWarehouse', type: 'edit-num' },
  { name: '已下单', key: 'orderedQty', type: 'edit-num' },
  { name: '补货用时', key: 'restockCycle', type: 'edit-num' },
  { name: '补货档位', key: 'roiTier', type: 'calc' },
  { name: '静态补货', key: 'restockQty', type: 'calc' },
  { name: '建议补货', key: 'suggestedQty', type: 'calc' },
  { name: '批次进度', key: 'batchProgress', type: 'calc' },
  { name: '节前补货', key: 'restockSplit', type: 'calc' },
  { name: '采购金额', key: 'purchaseAmount', type: 'calc' },
  { name: '占款', key: 'capital', type: 'calc' },
]

/** 顶部视图：按产品分类的四个 Tab（正常 / 观望 / 新品 / 放弃）。重点关注 / 有补货计划 / 区间利润三个视图 2026-12-09 去掉 */
const CATEGORY_VIEWS = [
  { id: 'cat-normal', label: '正常', category: '正常' },
  { id: 'cat-watch', label: '观望', category: '观望' },
  { id: 'cat-new', label: '新品', category: '新品' },
  { id: 'cat-abandoned', label: '放弃', category: '放弃' },
]
const VIEWS = CATEGORY_VIEWS

/** 展开行的 Tab */
const DETAIL_TABS = [
  { id: 'inventory', label: '库存详情' },
  { id: 'profit', label: '周利润' },
  { id: 'trend', label: '8 周趋势' },
  { id: 'plan', label: '建议补货' },
  { id: 'invoice', label: '发票获取' },
]
const EXTRA_COL_NAMES = EXTRA_COLS.map((c) => c.name)
const EXTRA_COL_BY_NAME = Object.fromEntries(EXTRA_COLS.map((c) => [c.name, c]))

/** \u5217\u540d \u2192 \u53ef\u7f16\u8f91\u5b57\u6bb5\u7684 key\uff08\u975e\u53ef\u7f16\u8f91\u8fd4\u56de ''\uff09 */
function editColKey(name) {
  if (name === '品名') return 'name'
  if (name === '商品标题' || name === '标题') return 'productTitle'
  const c = EXTRA_COL_BY_NAME[name]
  if (!c) return ''
  if (c.type === 'edit-select' || c.type === 'edit-num' || c.type === 'edit-week-text') return c.key
  return ''
}
function isEditableCol(name) {
  return !!editColKey(name)
}
function isCalcCol(name) {
  return EXTRA_COL_BY_NAME[name]?.type === 'calc'
}

/** 主表表头写清时间窗口，叫法跟 ERP 一致：截至昨天的 N 天叫「前N天」（ERP 的「近N天」含今天） */
const DAILY_COL_LABELS = {
  ...Object.fromEntries(PROFIT_NAMES.map((name) => [name, name.startsWith('昨日') ? name : '前' + name])),
  销量: '前7天销量',
  销售额: '前7天销售额',
  月销量: '前30天销量',
  月销售额: '前30天销售额',
  '7天ROI': '前7天ROI',
  '30天ROI': '前30天ROI',
  月订单数: '前30天订单数',
  ...Object.fromEntries(AD_ORDER_COL_NAMES.filter((n) => !n.startsWith('昨日')).map((n) => [n, `前${n}`])),
  日均销量: '前30天日均销量',
  广告费率: '前7天TACOS',
  退货率: '前7天退货率',
  退款率: '前7天退款率',
  '7天ACOS': '前7天ACOS',
  '30天退货率': '前30天退货率',
  '30天退款率': '前30天退款率',
  '30天ACOS': '前30天ACOS',
  '30天TACOS': '前30天TACOS',
  '60天销量': '前60天销量',
  '60天销售额': '前60天销售额',
  '60天ROI': '前60天ROI',
  '60天ACOS': '前60天ACOS',
  '60天TACOS': '前60天TACOS',
  '60天退货率': '前60天退货率',
  '60天退款率': '前60天退款率',
  '90天销量': '前90天销量',
  '90天销售额': '前90天销售额',
  '90天ROI': '前90天ROI',
  '90天ACOS': '前90天ACOS',
  '90天TACOS': '前90天TACOS',
  '90天退货率': '前90天退货率',
  '90天退款率': '前90天退款率',
}
/** 有时间窗口、但存在库存里的每日 MCP 列（表头说明用） */
const INVENTORY_DAILY_COLS = new Set(['可售', '入库中', '不可售', '预留', 'FBA总量'])
/** 主表前 7 天三个率取每日 MCP（单位 %），不再取上一周订单利润表 */
const DAILY_RATE_KEYS = { 广告费率: 'adRate7', 退货率: 'returnRate7', 退款率: 'refundRate7' }
const ACOS_TEXT = 'ACOS = 广告花费 / 广告销售额'
const TACOS_TEXT = 'TACOS = 广告花费 / 销售额'
const RETURN_TEXT = '退货件数 / 销量；退货按退回 FBA 仓的日期算'
const REFUND_TEXT = '退款件数 / 销量；退款按亚马逊放款给买家的日期算'
const ROI_TEXT = 'ROI = 毛利润 / 采购成本，毛利润按「区间利润」页的估算口径（逐日 MCP + 成本表）'
const COL_FORMULAS = {
  '60天ROI': ROI_TEXT,
  '60天ACOS': ACOS_TEXT,
  '60天TACOS': TACOS_TEXT,
  '60天退货率': RETURN_TEXT,
  '60天退款率': REFUND_TEXT,
  '90天ROI': ROI_TEXT,
  '90天ACOS': ACOS_TEXT,
  '90天TACOS': TACOS_TEXT,
  '90天退货率': RETURN_TEXT,
  '90天退款率': REFUND_TEXT,
  昨日ROI: ROI_TEXT,
  昨日TACOS: TACOS_TEXT,
  昨日退货率: RETURN_TEXT,
  昨日退款率: REFUND_TEXT,
  昨日销售额: 'Pending 订单按 listing 最新售价估算（同「区间利润」页），每天重拉会换成实际金额',
  '7天ROI': ROI_TEXT,
  '30天ROI': ROI_TEXT,
  昨日ACOS: `${ACOS_TEXT}（广告销售额按点击记，当天就准）`,
  '7天ACOS': ACOS_TEXT,
  '30天ACOS': ACOS_TEXT,
  广告费率: TACOS_TEXT,
  '30天TACOS': TACOS_TEXT,
  退货率: RETURN_TEXT,
  '30天退货率': RETURN_TEXT,
  退款率: REFUND_TEXT,
  '30天退款率': REFUND_TEXT,
}
/** 30 天的率沿用 7 天同名指标的告警阈值 */
const ALERT_NAME_OF_COL = {
  '30天TACOS': '广告费率',
  '30天退货率': '退货率',
  '30天退款率': '退款率',
  昨日TACOS: '广告费率',
  昨日退货率: '退货率',
  昨日退款率: '退款率',
  '60天TACOS': '广告费率',
  '60天退货率': '退货率',
  '60天退款率': '退款率',
  '90天TACOS': '广告费率',
  '90天退货率': '退货率',
  '90天退款率': '退款率',
}

function displayColName(name) {
  return DAILY_COL_LABELS[name] || name
}

/** 表头拆成两半，中间放 <wbr>：空间够时一行，屏幕窄时折成两行，不会逐字断开 */
/** 表头悬停说明：两列补货口径不同，要说清楚 */
const HEADER_TITLES = {
  补货档位: '看近 90 天利润率（采购价按含票 ×1.05、扣货代费）：\n正常补 = 90 天 >18% 且 30 天 >10%\n补不加量 = 90 天 10%~18%\n不补 = 90 天 ≤10%：不再采购，已有存货照发\n下面一行是这个产品的 90 天利润率；父体合计行按全部变体加总；新品不定档',
  节前补货: '从本周到春节前末班（没有停发就取 5 班）一共要发多少：先用本地仓 + 已下单，不够的才是新采购；档位是「不补」的不新采购，会缺多少标红',
  采购金额: '节前补货里「新采购」件数 × 采购单价 × 1.05（含票），人民币；父体合计行是全部变体之和',
  占款: '（FBA总量 + 本地仓 + 已下单）×（采购单价 × 1.05 + 单件货代费），人民币；父体合计超过 2.33 万标红',
  静态补货: '库存位置（FBA总量+本地仓+已下单）覆盖不到 3 个月 → 补 1 个月，否则显示「够用」；只做预警，实际发货以「建议补货」为准',
  建议补货: '本周要发多少：前 21 天日均 × 季节系数（每周按 ABA 产品词 + 主体词更新），逐周模拟到下一班落地 + 15 天；含春节停发，按它发货',
}

function fmtMd(date) {
  return date ? String(date).slice(5).replace('-', '/') : ''
}

function windowRangeText(win) {
  const m = dailyMeta.value
  if (!m) return ''
  if (win === '昨日') return `PT ${fmtMd(m.windows?.yesterday?.[0])} 一整天`
  const longN = { 前60天: 60, 前90天: 90 }[win]
  if (longN) {
    if (!m.salesThrough) return ''
    const missing = windowProfit.value[`d${longN}:missing`] || []
    const base = `${fmtMd(addDays(m.salesThrough, -(longN - 1)))}–${fmtMd(m.salesThrough)}（PT，不含今天）`
    return missing.length ? `${base}；逐日数据缺 ${missing.length} 天（${fmtMd(missing[0])} 起），补齐前不出数` : base
  }
  const [from, to] = win === '前7天' ? m.windows?.sales7 || [] : m.windows?.sales30 || []
  return `${fmtMd(from)}–${fmtMd(to)}（PT，不含今天）`
}

function headerTitle(name) {
  if (HEADER_TITLES[name]) return HEADER_TITLES[name]
  const m = dailyMeta.value
  if (!m) return ''
  if (INVENTORY_DAILY_COLS.has(name)) return `每日 MCP：FBA 库存，${m.pulledOn} 拉取`
  const win = WINDOW_OF_COL[name]
  if (!win) return ''
  const lines = [`每日 MCP ${win}：${windowRangeText(win)}`]
  if (PROFIT_WINDOWS[name]) {
    lines.push(
      '预估商品利润 = 订单估算毛利润 − 销量 × ASIN 单件货代费 ÷ 6.6（美元）',
      '利润率 = 商品利润 ÷ 销售额，绿色 ✓ 表示严格大于 18%。父体按合计金额计算。',
      '含 Pending 估价，未分摊公司费用和所得税，仓储、促销等以结算为准。',
    )
    return lines.join('\n')
  }
  if (COL_FORMULAS[name]) lines.push(COL_FORMULAS[name])
  if (GROUP_OF_COL[name] === '销售' && FACT_COLS[name]?.field !== 'roi') lines.push('已扣 Vine')
  if (name === '销售额' || name === '月销售额') lines.push(`${fmtMd(m.unsettledFrom)} 之后几天的 Pending 订单按 listing 最新售价估算，每天重拉会换成实际金额`)
  if (DAILY_RATE_KEYS[name]) lines.push('周口径在展开行「周利润」里')
  return lines.join('\n')
}

function compactHeaderTitle(col) {
  if (col.kind === 'window-axis') {
    if (!dailyMeta.value) return ''
    return activeWindows.value.map((w) => `${w}：${windowRangeText(w)}`).join('\n')
  }
  if (col.kind === 'plan-combo' || col.kind === 'tier-combo') return (col.sourceCols || []).map((n) => `${n}：${HEADER_TITLES[n] || ''}`).join('\n')
  if (col.kind === 'single') return headerTitle(col.name)
  const seen = new Set()
  const lines = []
  for (const name of col.sourceCols || []) {
    for (const line of headerTitle(name).split('\n')) {
      if (line && !seen.has(line)) {
        seen.add(line)
        lines.push(line)
      }
    }
  }
  return lines.join('\n')
}

function winLineClass(w) {
  return { 'win-yesterday': w === '昨日', 'win-7d': w === '前7天', 'win-30d': w !== '昨日' && w !== '前7天' }
}

function windowSlotTitle(col, win) {
  if (col.slots[win]) return headerTitle(col.slots[win])
  return ''
}

function windowExtraTitle(col, win) {
  const items = col.slots[win] || []
  const seen = new Set()
  const lines = []
  for (const it of items) {
    for (const line of headerTitle(it.col).split('\n')) {
      if (line && !seen.has(line)) {
        seen.add(line)
        lines.push(line)
      }
    }
  }
  return lines.join('\n')
}

/** 销售额列 → 同一窗口的销量列；这两类列为 0 时显示淡灰的 0，和「没数据」（留空）区分开 */
const REVENUE_TO_SALES_COL = { 昨日销售额: '昨日销量', 销售额: '销量', 月销售额: '月销量', '60天销售额': '60天销量', '90天销售额': '90天销量' }
const SALES_ZERO_COLS = new Set(Object.values(REVENUE_TO_SALES_COL))
function isZeroCell(row, colName) {
  const raw = String(getCell(row, colName) ?? '').trim()
  return raw !== '' && toNum(raw) === 0
}
function windowCell(row, colName) {
  if (!colName) return null
  const v = cellView(row, colName)
  if (v.cls !== 'v-dim') return v
  // 其余指标（ROI / ACOS / 退货率…）为 0 或没数据仍留空，让真正的数字更显眼
  if (SALES_ZERO_COLS.has(colName)) return isZeroCell(row, colName) ? { text: '0', cls: 'v-dim' } : null
  const salesCol = REVENUE_TO_SALES_COL[colName]
  // 销量是 0 时销售额可能根本没有记录（当天没有这个 ASIN 的行），一样显示 $0.00
  if (salesCol) return isZeroCell(row, colName) || isZeroCell(row, salesCol) ? { text: '$0.00', cls: 'v-dim' } : null
  return null
}

/** 广告 · 订单列每行行首的窗口标签，让人不用对照左边的「周期」列就知道是哪段时间 */
const WINDOW_EXTRA_TAGS = { 昨日: '昨日', 前7天: '7天', 前30天: '30天', 前60天: '60天', 前90天: '90天' }
/** 某个窗口这一行有没有广告 · 订单数据列（没有就整行留白，不显示标签） */
function windowExtraHasSlot(col, win) {
  return !!(col.slots[win] || []).length
}

/** 一行三格（花费 / 广告单 / 自然单），按 col.parts 对齐；没数据显示「—」，0 照常显示但变淡 */
function windowExtraCells(row, col, win) {
  const items = col.slots[win] || []
  return col.parts.map((p) => {
    const it = items.find((x) => x.part === p.id)
    if (!it) return { part: p.id, text: '', cls: '' }
    const text = String(getCell(row, it.col) ?? '').trim()
    if (!text) return { part: p.id, text: '—', cls: 'v-dim' }
    return { part: p.id, text, cls: toNum(text) === 0 ? 'v-dim' : '' }
  })
}

/** 列头文字：字段设置面板仍显示完整名 */
function headerLabel(name) {
  if (name === '品名') return '产品'
  const label = displayColName(name)
  return WINDOW_OF_COL[name] ? label.replace(/^(昨日|前\d+天)/, '') : label
}

function headerParts(name) {
  const label = headerLabel(name)
  if (label.length <= 4 || /^[A-Za-z]+$/.test(label)) return [label, '']
  const mid = Math.ceil(label.length / 2)
  return [label.slice(0, mid), label.slice(mid)]
}

function compactHeaderParts(col) {
  if (col.kind === 'single') return headerParts(col.name)
  return [col.label, '']
}

/** 默认可见列（不含固定列），遵守需求顺序 */
const DEFAULT_VISIBLE_ORDER = [
  '产品分类',
  '昨日销量',
  '销量',
  '销售额',
  '月销量',
  '月销售额',
  '7天ROI',
  '30天ROI',
  ...PROFIT_NAMES,
  '昨日广告花费',
  '昨日广告订单',
  ...AD_ORDER_COL_NAMES,
  '昨日销售额',
  '昨日ROI',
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
  '60天销量',
  '60天销售额',
  '60天ROI',
  '90天销量',
  '90天销售额',
  '90天ROI',
  '60天ACOS',
  '60天TACOS',
  '60天退货率',
  '60天退款率',
  '90天ACOS',
  '90天TACOS',
  '90天退货率',
  '90天退款率',
  '补货档位',
  '建议补货',
  '节前补货',
  '采购金额',
  '占款',
  '备注',
]

function weightTypeText(row) {
  return productWeightTypeText(rowProduct(row))
}

function pairedInventoryText(row, firstKey, secondKey) {
  return pairedText(rowProduct(row), firstKey, secondKey)
}

/* ================= 状态 ================= */
const shops = ref([])
const products = ref([])
const weeks = ref([]) // [{ id, filename, startDate, endDate, rowCount, importedAt }]
const currentWeekId = ref('') // 始终是最新一周（weeks[0]）
const currentWeek = ref(null) // { columns, rows: [{ asin, values }] }
/** 最新一份每日 MCP 快照的元信息：{ pulledOn, salesThrough, windows, unsettledFrom, count } */
const dailyMeta = ref(null)
/** 逐日 MCP 数据 + 成本表（/api/daily-facts），主表前 7 / 30 天 ROI 用 */
const dailyFacts = ref(null)
/**
 * 从逐日数据现算的列：列名 → { win: dailyMeta.windows 里的窗口, field: estimateProfit 行字段, fmt }
 * 昨日销售额里的 Pending 按参考单价补，所以昨日的销售额 / ROI / TACOS 也能看
 */
const FACT_COLS = {
  昨日销售额: { win: 'yesterday', field: 'revenue', fmt: 'money' },
  昨日ROI: { win: 'yesterday', field: 'roi', fmt: 'roi' },
  昨日TACOS: { win: 'yesterday', field: 'adRate', fmt: 'pct' },
  昨日退货率: { win: 'yesterday', field: 'returnRate', fmt: 'pct' },
  昨日退款率: { win: 'yesterday', field: 'refundRate', fmt: 'pct' },
  '7天ROI': { win: 'sales7', field: 'roi', fmt: 'roi' },
  '30天ROI': { win: 'sales30', field: 'roi', fmt: 'roi' },
  '60天销量': { win: 'd60', field: 'units', fmt: 'int' },
  '60天销售额': { win: 'd60', field: 'revenue', fmt: 'money' },
  '60天ROI': { win: 'd60', field: 'roi', fmt: 'roi' },
  '60天ACOS': { win: 'd60', field: 'acos', fmt: 'pct' },
  '60天TACOS': { win: 'd60', field: 'adRate', fmt: 'pct' },
  '60天退货率': { win: 'd60', field: 'returnRate', fmt: 'pct' },
  '60天退款率': { win: 'd60', field: 'refundRate', fmt: 'pct' },
  '90天销量': { win: 'd90', field: 'units', fmt: 'int' },
  '90天销售额': { win: 'd90', field: 'revenue', fmt: 'money' },
  '90天ROI': { win: 'd90', field: 'roi', fmt: 'roi' },
  '90天ACOS': { win: 'd90', field: 'acos', fmt: 'pct' },
  '90天TACOS': { win: 'd90', field: 'adRate', fmt: 'pct' },
  '90天退货率': { win: 'd90', field: 'returnRate', fmt: 'pct' },
  '90天退款率': { win: 'd90', field: 'refundRate', fmt: 'pct' },
  ...AD_ORDER_FACT_COLS,
}
/** 逐日数据算的长窗口：截至 salesThrough 往前 N 天 */
const LONG_WINDOW_DAYS = { d60: 60, d90: 90 }
/** 各窗口的估算利润（和「区间利润」页同一套 estimateProfit），key = 店铺简码::ASIN */
const windowProfit = computed(() => {
  const facts = dailyFacts.value
  const windows = dailyMeta.value?.windows
  const out = {}
  if (!facts?.days?.length || !windows) return out
  const refs = referencePrices(facts.days)
  const T = dailyMeta.value?.salesThrough
  for (const win of new Set(Object.values(FACT_COLS).map((c) => c.win))) {
    const n = LONG_WINDOW_DAYS[win]
    const [from, to] = n ? (T ? [addDays(T, -(n - 1)), T] : []) : windows[win] || []
    if (!from || !to) continue
    const est = estimateProfit({ days: facts.days, from, to, costs: facts.costs?.items || {}, refPrices: refs })
    // 长窗口缺天就不出数：残缺的区间加出来的销量 / ROI 会误导
    out[win] = est.missingDays.length ? null : est.rows
    if (n) out[`${win}:missing`] = est.missingDays
  }
  return out
})
function rowProductProfit(row, name) {
  const rows = windowProfit.value[PROFIT_WINDOWS[name]]
  if (!rows) return null
  const parts = row._parent
    ? row._parent.members.map((m) => rows.get(m.factKey))
    : [rows.get(`${shopCodeOf(rowShopName(row))}::${String(row.asin || '').trim()}`)]
  return productProfit(parts, dailyFacts.value.costs?.items || {})
}
function productProfitLines(row, col) {
  return activeWindows.value.map((win) => {
    const name = col.slots[win]
    const value = name ? rowProductProfit(row, name) : null
    const title = name ? [value?.reason || value?.detail, headerTitle(name)].filter(Boolean).join('\n') : ''
    return { win, value, title, tone: winLineClass(win) }
  })
}
function rowFactValue(row, colName) {
  if (row?._parent) return parentValue(row, colName)
  const spec = FACT_COLS[colName]
  const rows = spec && windowProfit.value[spec.win]
  const asin = String(row?.asin || '').trim()
  const r = rows?.get(`${shopCodeOf(rowShopName(row))}::${asin}`)
  if (!r) return NaN
  if (spec.field === 'acos') return r.adSales > 0 ? Math.round((r.adCost / r.adSales) * 10000) / 100 : NaN
  const v = r[spec.field]
  return v == null ? NaN : Number(v)
}
function factCellText(row, colName) {
  return fmtFactValue(rowFactValue(row, colName), FACT_COLS[colName].fmt)
}
function fmtFactValue(v, fmt) {
  if (!Number.isFinite(v)) return ''
  if (fmt === 'money') return `${v < 0 ? '-' : ''}$${fmtNum(Math.abs(v), 2)}`
  if (fmt === 'pct') return `${v.toFixed(2)}%`
  if (fmt === 'int') return String(Math.round(v))
  if (fmt === 'dec') return v.toFixed(2)
  return formatRoi(v)
}

/* ---------- 父体合计行：同父 ASIN 的变体先把分子 / 分母加起来，再用子行同一个公式算率 ---------- */
const shopCodeById = computed(() => new Map(shops.value.map((s) => [s.id, shopCodeOf(s.name)])))
/** 父 ASIN → 主数据里的全部变体（不分分类：标「放弃」但还在卖的也算进合计） */
const familyByParent = computed(() => {
  const map = new Map()
  for (const p of products.value) {
    const key = normalizeAsinKey(p.parentAsin || p.asin)
    if (!key) continue
    if (!map.has(key)) map.set(key, [])
    map.get(key).push({ product: p, factKey: `${shopCodeById.value.get(p.shopId) || ''}::${p.asin}` })
  }
  return map
})
/**
 * 父体合计的列：win + field 从逐日估算利润按窗口加总；sum 直接加主数据字段（逐日数据里没有订单数）。
 * 销售额 / TACOS 用含 Pending 的预估销售额（revenue），和子行的前 7 / 30 天字段一致。
 */
const PARENT_COLS = {
  ...FACT_COLS,
  昨日销量: { win: 'yesterday', field: 'units', fmt: 'int' },
  昨日广告花费: { win: 'yesterday', field: 'adCost', fmt: 'money' },
  昨日广告订单: { sum: 'adOrders1', fmt: 'int' },
  昨日ACOS: { win: 'yesterday', field: 'acos', fmt: 'pct' },
  销量: { win: 'sales7', field: 'units', fmt: 'int' },
  销售额: { win: 'sales7', field: 'revenue', fmt: 'money' },
  '7天ACOS': { win: 'sales7', field: 'acos', fmt: 'pct' },
  广告费率: { win: 'sales7', field: 'tacos', fmt: 'pct' },
  退货率: { win: 'sales7', field: 'returnRate', fmt: 'pct' },
  退款率: { win: 'sales7', field: 'refundRate', fmt: 'pct' },
  月销量: { win: 'sales30', field: 'units', fmt: 'int' },
  月销售额: { win: 'sales30', field: 'revenue', fmt: 'money' },
  月订单数: { sum: 'monthOrders', fmt: 'int' },
  日均销量: { win: 'sales30', field: 'daily', fmt: 'dec' },
  Vine赠品销量: { win: 'sales30', field: 'vine', fmt: 'int' },
  '30天ACOS': { win: 'sales30', field: 'acos', fmt: 'pct' },
  '30天TACOS': { win: 'sales30', field: 'tacos', fmt: 'pct' },
  '30天退货率': { win: 'sales30', field: 'returnRate', fmt: 'pct' },
  '30天退款率': { win: 'sales30', field: 'refundRate', fmt: 'pct' },
}
const FAMILY_SUM_FIELDS = ['units', 'vine', 'amount', 'revenue', 'adCost', 'adSales', 'returnUnits', 'refundUnits', 'profit', 'purchase', 'orders', 'adOrders', 'organicOrders']
function familyWindowSum(row, win) {
  const rows = windowProfit.value[win]
  if (!rows) return null
  const t = Object.fromEntries(FAMILY_SUM_FIELDS.map((f) => [f, 0]))
  let hit = false
  for (const m of row._parent.members) {
    const r = rows.get(m.factKey)
    if (!r) continue
    hit = true
    for (const f of FAMILY_SUM_FIELDS) t[f] += Number(r[f]) || 0
  }
  return hit ? t : null
}
const ratio2 = (a, b, mul = 1) => (b > 0 ? Math.round((a / b) * mul * 100) / 100 : NaN)
function familyMetric(t, field) {
  if (!t) return NaN
  if (field === 'roi') return ratio2(t.profit, t.purchase)
  if (field === 'adRate') return ratio2(t.adCost, t.revenue, 100)
  if (field === 'tacos') return ratio2(t.adCost, t.revenue, 100)
  if (field === 'acos') return ratio2(t.adCost, t.adSales, 100)
  if (field === 'returnRate') return ratio2(t.returnUnits, t.units, 100)
  if (field === 'refundRate') return ratio2(t.refundUnits, t.units, 100)
  if (field === 'daily') return Math.round((t.units / 30) * 100) / 100
  return Math.round((Number(t[field]) || 0) * 100) / 100
}
function parentValue(row, colName) {
  const spec = PARENT_COLS[colName]
  if (!spec) return NaN
  if (spec.sum) return row._parent.members.reduce((a, m) => a + (Number(m.product[spec.sum]) || 0), 0)
  return familyMetric(familyWindowSum(row, spec.win), spec.field)
}
function parentCell(row, colName) {
  const spec = PARENT_COLS[colName]
  return spec ? fmtFactValue(parentValue(row, colName), spec.fmt) : ''
}
function parentSummaryTitle(row) {
  return row._parent.variants.map((m) => `${m.product.asin}（${m.product.name || ''}${m.product.category === '放弃' ? '，放弃' : ''}）`).join('\n')
}
/** 北京时间 16:00 后能拉前一天；过了这个点今天还没拉，或者更早以前的数据，标黄提醒 */
const dailyStale = computed(() => {
  const m = dailyMeta.value
  if (!m?.pulledOn) return true
  const bj = new Date(Date.now() + 8 * 3600e3)
  const todayBj = bj.toISOString().slice(0, 10)
  const yesterdayBj = new Date(bj.getTime() - 86400e3).toISOString().slice(0, 10)
  if (m.pulledOn >= todayBj) return false
  return bj.getUTCHours() >= 16 || m.pulledOn < yesterdayBj
})
const listingAdRange = computed(() => {
  const [from, to] = dailyMeta.value?.windows?.ads || []
  if (from && to) return `${fmtMd(from)}–${fmtMd(to)}`
  const files = currentWeek.value?.listingFiles || []
  for (const name of files) {
    const m = String(name || '').match(/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})/)
    if (m) return `${m[1].slice(5).replace('-', '/')}–${m[2].slice(5).replace('-', '/')}`
  }
  return ''
})
const restockConfig = ref({}) // { coverMonths, shipMonths, eventWeeks, ... }，见 src/data/restockConfig.js
const restockBasis = ref({}) // 'shopId::ASIN' → 月销量和提示（中间件按全部周快照算好）

const customCols = ref([]) // [{ name, visible }]
const shopFilter = ref('__all__')
/** 首次加载中 / 加载失败的原因（空表时显示，不要误显示成「没有数据」） */
const loading = ref(false)
const loadError = ref('')
const supplyFilter = ref('__all__')
/** 补货档位筛选：'__all__' 或 roiTier 的档位 id（按父组筛） */
const tierFilter = ref('__all__')
const asinSearch = ref('')
const status = ref('正在加载...')

const showFieldPanel = ref(false)
const showShopPanel = ref(false)
const showProductPanel = ref(false)
const exportPdfBusy = ref(false)
const imagePreview = ref({ show: false, urls: [], index: 0, title: '' })
const toast = ref({ show: false, text: '', type: 'success' })
const copiedAsinMap = ref({})
const noteOverflowMap = ref({})
const expandedInventoryRows = ref(new Set())
/** 正在播放收起动画的行：动画结束前详情行还留在 DOM 里 */
const closingInventoryRows = ref(new Set())
const selectedAsins = ref(new Set())
const batchCategoryValue = ref('')
const batchCategoryBusy = ref(false)
const compact13Mode = ref(false)

function readStored(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}
function writeStored(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* ignore */
  }
}

const storedView = readStored(VIEW_KEY, 'cat-normal')
const viewMode = ref(VIEWS.some((v) => v.id === storedView) ? storedView : 'cat-normal')
/** 当前是分类 Tab 时的分类名，否则空串 */
const viewCategory = computed(() => CATEGORY_VIEWS.find((v) => v.id === viewMode.value)?.category || '')
const detailTab = ref('inventory')

// 补货批次 CSV 已退役（2026-12-09），只用它的 today；CSV 和标记发货的接口保留，要回滚把 loadReplenishment 接回来
const { today } = useReplenishment(shops, { onError: (text) => showToast(text, 'error') })

const { trendWeeks, trendLoading, ensureTrendWeeks, resetTrendWeeks, seedTrendWeek } = useTrendWeeks(weeks)

const hasActiveFilters = computed(
  () =>
    shopFilter.value !== '__all__' ||
    supplyFilter.value !== '__all__' ||
    tierFilter.value !== '__all__' ||
    !!asinSearch.value.trim(),
)

function resetFilters() {
  shopFilter.value = '__all__'
  supplyFilter.value = '__all__'
  tierFilter.value = '__all__'
  asinSearch.value = ''
}
let toastTimer = null
const copyResetTimers = new Map()

function updateCompact13Mode() {
  if (typeof window === 'undefined') return
  // 14 寸 MacBook 的各档缩放（≤1800 宽）都用紧凑表格，避免出现横向滚动条
  compact13Mode.value = window.innerWidth <= 1800
}

/* ================= 派生数据 ================= */
const productMap = computed(() => new Map(products.value.map((p) => [p.asin, p])))
const shopIdByName = computed(() => new Map(shops.value.map((s) => [s.name, s.id])))
const productByShopAsin = computed(() => {
  const map = new Map()
  for (const p of products.value) {
    const asin = String(p?.asin || '').trim()
    const shopId = String(p?.shopId || '').trim()
    if (!asin || !shopId) continue
    map.set(`${shopId}::${asin}`, p)
  }
  return map
})

const colIndex = computed(() => {
  const idx = {}
  const cols = currentWeek.value?.columns ?? []
  cols.forEach((name, i) => (idx[name] = i))
  return idx
})

function rowShopName(row) {
  const idx = colIndex.value['店铺']
  if (idx == null) return ''
  return String(row?.values?.[idx] ?? '').trim()
}

function rowShopId(row) {
  const name = rowShopName(row)
  return name ? String(shopIdByName.value.get(name) || '').trim() : ''
}

function rowProduct(row) {
  const asin = String(row?.asin || '').trim()
  if (!asin) return null
  const shopId = rowShopId(row)
  if (shopId) {
    const exact = productByShopAsin.value.get(`${shopId}::${asin}`)
    return exact || null
  }
  return productMap.value.get(asin) || null
}

/** 补货状态的输入：库存 / 月销来自主数据，需不需要补来自静态补货，够不够这次的量再看建议补货 */
function rowSupplyInput(row) {
  const product = rowProduct(row)
  const suggested = rowSuggested(row)
  return {
    sellable: product?.sellable,
    reserved: product?.reserved,
    inbound: product?.inbound,
    monthSales: product?.monthSales,
    localWarehouse: product?.localWarehouse,
    orderedQty: product?.orderedQty,
    needRestock: hasRestockNeed(row),
    restockQty: getCell(row, '静态补货'),
    suggestedQty: suggested.state === 'ship' ? suggested.qty : null,
  }
}
function rowSupplyStatus(row) {
  return supplyStatus(rowSupplyInput(row))
}
function supplyStatusLabel(row) {
  return SUPPLY_STATUSES.find((s) => s.id === rowSupplyStatus(row))?.label || ''
}
/** 这一行要处理的事：ATTENTION_KINDS 的 id 列表（空 = 不用管） */
function rowAttentionKinds(row) {
  const kinds = []
  const status = rowSupplyStatus(row)
  if (status === 'stockout-risk' || status === 'need-unordered') kinds.push(status)
  if (suggestedConflictTone(row)) kinds.push('tier-conflict')
  return kinds
}

/* ---------- 重点关注 / 补货计划：都按「店铺 + ASIN」关联 ---------- */
/** shopId → 重点关注 ASIN → 在配置里的顺序 */
const focusOrder = computed(() => {
  const out = new Map()
  for (const [shopId, list] of Object.entries(focusConfig)) {
    const order = new Map()
    ;(Array.isArray(list) ? list : []).forEach((a, i) => {
      const asin = String(a).trim()
      if (asin && !order.has(asin)) order.set(asin, i)
    })
    out.set(shopId, order)
  }
  return out
})

function isFocus(row) {
  return !!focusOrder.value.get(rowShopId(row))?.has(String(row?.asin || '').trim())
}

/* ---------- 建议补货：逐日日均 × 季节系数，逐班模拟（lib/dynamicRestock.js） ---------- */
const factDaysByDate = computed(() => new Map((dailyFacts.value?.days || []).map((d) => [d.date, d])))
const factsThrough = computed(() => dailyFacts.value?.days?.at(-1)?.date || '')
const seasonality = computed(() => dailyFacts.value?.seasonality || null)
const suggestedConfig = computed(() => restockConfig.value?.suggested || {})

function rowSeason(row) {
  return seasonality.value?.items?.[rowFactKey(row)] || null
}

function computeRowSim(row) {
  if (!row || row._parent || !factsThrough.value) return { state: 'none' }
  const config = suggestedConfig.value
  const base = baselineDaily({ daysByDate: factDaysByDate.value, key: rowFactKey(row), salesThrough: factsThrough.value, config })
  return simulateRestock({ today: today.value, product: rowProduct(row), base, season: rowSeason(row), config, moq: rowMoq(row) })
}

/**
 * 起订量（2026-12-18 定）：「正常」分类里档位是 正常补 / 补不加量 的 ASIN，每班至少整箱 5 箱 / 混装 200 套；
 * 整箱还是混装认「装箱方式」。其它（不补、缺成本、观望、新品）不管起订量，返回 null。
 */
function rowMoq(row) {
  const product = rowProduct(row)
  if (product?.category !== '正常') return null
  const tier = rowTier(row).id
  if (tier !== 'a' && tier !== 'b') return null
  return product.packingMode === 'full' ? 'full' : 'mixed'
}

const simByRow = computed(() => new Map(allRows.value.map((row) => [row, computeRowSim(row)])))

/** 这一行的建议补货模拟：state 'ship'（本周发 qty 件）/ 'hold' / 'no-sales' / 'none' */
function rowSuggested(row) {
  return simByRow.value.get(row) || computeRowSim(row)
}

function supplyStatusClass(row) {
  const status = rowSupplyStatus(row)
  return status === 'ok' ? 'inventory-health-good' : status === 'overstock' ? 'inventory-health-over' : 'inventory-health-low'
}

const allRows = computed(() =>
  (currentWeek.value?.rows ?? []).filter((r) => rowProduct(r)?.category !== '忽略'),
)

function rowMatchesSupplyFilter(row) {
  if (supplyFilter.value === ATTENTION_FILTER) return rowAttentionKinds(row).length > 0
  return matchesSupplyFilter(supplyFilter.value, rowSupplyInput(row))
}

/** 补货 / 搜索：单行是否命中（店铺不在这里，店铺仍按行筛） */
function rowMatchesRowFilters(row) {
  if (!rowMatchesSupplyFilter(row)) return false
  const terms = searchTerms.value
  if (!terms.length) return true
  const fields = [getCell(row, 'ASIN'), getCell(row, 'FNSKU'), getCell(row, '品名')].map((v) => String(v || '').toLowerCase())
  return terms.some((q) => fields.some((v) => v.includes(q)))
}
/** 搜索词：空格 / 逗号 / 分号分开可以一次搜多个 ASIN，命中任意一个就显示 */
const searchTerms = computed(() =>
  asinSearch.value
    .toLowerCase()
    .split(/[\s,，;；、]+/)
    .filter(Boolean),
)

const rowFiltersActive = computed(
  () => supplyFilter.value !== '__all__' || !!asinSearch.value.trim(),
)

/** 开了补货 / 搜索筛选时，没命中的变体行（因同组有变体命中而整组显示，行变淡） */
const filterMissRows = computed(() => {
  const set = new Set()
  if (!rowFiltersActive.value) return set
  for (const row of shopRows.value) if (!rowMatchesRowFilters(row)) set.add(row)
  return set
})

const shopRows = computed(() => {
  const rows = allRows.value
  if (shopFilter.value === '__all__') return rows
  return rows.filter((r) => getCell(r, '店铺') === shopFilter.value)
})

/**
 * 筛选按父体整组生效：组里只要有一个变体命中补货 / 搜索，整组都显示（没命中的行变淡）。
 * 分类 Tab 也不在这里按行筛，在 groups 里按组筛。
 */
const filteredRows = computed(() => {
  const rows = shopRows.value
  if (!rowFiltersActive.value) return rows
  const miss = filterMissRows.value
  const hitParents = new Set(rows.filter((r) => !miss.has(r)).map(groupParentKey))
  return rows.filter((r) => hitParents.has(groupParentKey(r)))
})

function getWeekNote(asin) {
  if (!asin) return ''
  const notes = currentWeek.value?.notes
  if (!notes || typeof notes !== 'object') return ''
  const v = notes[asin]
  return v == null ? '' : String(v)
}

async function patchWeekNote(asin, note) {
  if (!currentWeekId.value || !asin) return
  const text = (note || '').trim()
  if (!currentWeek.value || typeof currentWeek.value !== 'object') return

  // 值未变则跳过，避免 @change + @blur 双重触发时重复请求
  if (text === getWeekNote(asin)) return

  const beforeNotes = { ...(currentWeek.value.notes || {}) }
  const nextNotes = { ...beforeNotes }
  if (text) nextNotes[asin] = text
  else delete nextNotes[asin]
  currentWeek.value = { ...currentWeek.value, notes: nextNotes }

  try {
    const r = await fetch(
      `/api/weeks/${encodeURIComponent(currentWeekId.value)}/notes/${encodeURIComponent(asin)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: text }),
      },
    )
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      throw new Error(err.error || '保存失败')
    }
  } catch (e) {
    // 只回滚这一条：期间别的 ASIN 保存成功的备注不能一起抹掉；这一条又被改过也不动
    const notes = { ...(currentWeek.value?.notes || {}) }
    if ((notes[asin] || '') === text) {
      if (beforeNotes[asin]) notes[asin] = beforeNotes[asin]
      else delete notes[asin]
      currentWeek.value = { ...currentWeek.value, notes }
    }
    showToast('备注保存失败：' + (e.message || e), 'error')
  }
}

/** 单元格取值：
 *  1. 主字段（品名/ASIN/父ASIN）优先取 products.json，其次 xlsx
 *  2. 扩展字段（产品分类/库存明细/补货用时）取 products.json
 *  3. ROI = 毛利润 / 采购成本（不取整，展示两位小数）
 *  4. 静态补货：库存位置覆盖不到 3 个月 → 发 1 个月（见 lib/restockRules.js）
 *  5. 建议补货 页面实时模拟（lib/dynamicRestock.js）；批次进度随 CSV 退役为空
 *  6. 其余取 xlsx 快照
 */
function getCell(row, colName) {
  if (!row) return ''
  if (colName === '补货档位') return rowTier(row).label
  if (colName === '节前补货') {
    const v = splitView(row)
    return v ? [v.head, ...v.lines].join(' · ') : ''
  }
  if (colName === '采购金额') return splitAmountText(row)
  if (colName === '占款') return capitalText(row)
  if (PROFIT_WINDOWS[colName]) {
    const v = rowProductProfit(row, colName)
    return v?.reason || (v ? `${v.amount} / ${v.percent}` : '')
  }
  if (row._parent) return parentCell(row, colName)
  const product = rowProduct(row)

  if (colName === 'FNSKU') {
    const fromProduct = String(product?.fnsku || '').trim()
    if (fromProduct) return fromProduct
    const i = colIndex.value[colName]
    return i != null ? row.values[i] ?? '' : ''
  }

  const masterKey = MASTER_COL_TO_KEY[colName]
  if (masterKey) {
    const v = product?.[masterKey]
    if (v != null && v !== '') return String(v)
    const i = colIndex.value[colName]
    return i != null ? row.values[i] ?? '' : ''
  }

  if (colName === '商品标题' || colName === '标题') {
    const fromProduct = String(product?.productTitle || '').trim()
    if (fromProduct) return fromProduct
    const i = colIndex.value[colName]
    return i != null ? row.values[i] ?? '' : ''
  }

  const extra = EXTRA_COL_BY_NAME[colName]
  if (extra) {
    if (extra.type === 'edit-week-text') {
      return getWeekNote(row.asin)
    }
    if (extra.type === 'calc') {
      if (extra.key === 'roi') return formatRoi(rowRoi(row))
      if (FACT_COLS[colName]) return factCellText(row, colName)
      if (extra.key === 'suggestedQty') {
        const v = suggestedView(row)
        if (!v) return ''
        return `${v.head}${v.qty ? ` ${v.qty}` : ''} · ${v.sub}`
      }
      if (extra.key === 'batchProgress') return ''
      if (extra.key === 'restockQty') return rowRestock(row).text
      return ''
    }
    if (extra.type === 'display-pct') {
      const v = product?.[extra.key]
      return v === '' || v == null || !Number.isFinite(Number(v)) ? '' : `${Number(v).toFixed(2)}%`
    }
    if (extra.type === 'display-money') {
      const v = product?.[extra.key]
      if (v === '' || v == null) return ''
      const n = Number(v)
      return Number.isFinite(n) ? `${n < 0 ? '-' : ''}$${fmtNum(Math.abs(n), 2)}` : String(v)
    }
    if (extra.type === 'display-dec') {
      const v = product?.[extra.key]
      if (v === '' || v == null) return ''
      const n = Number(v)
      return Number.isFinite(n) ? n.toFixed(2) : String(v)
    }
    // edit-* / display-num: 从 products.json 读
    const v = product?.[extra.key]
    return v == null ? '' : String(v)
  }

  // 销量 / 销售额：每日 MCP 的近 7 天（产品主数据里的 sales7 / revenue7）
  if (colName === '销量') {
    const v = product?.sales7
    return v == null ? '' : String(v)
  }
  if (colName === '销售额') {
    const v = product?.revenue7
    if (v === '' || v == null) return ''
    const n = Number(v)
    return Number.isFinite(n) ? `${n < 0 ? '-' : ''}$${fmtNum(Math.abs(n), 2)}` : String(v)
  }

  // 广告费率 / 退货率 / 退款率：每日 MCP 近 7 天
  if (DAILY_RATE_KEYS[colName]) {
    const v = product?.[DAILY_RATE_KEYS[colName]]
    return v === '' || v == null || !Number.isFinite(Number(v)) ? '' : `${Number(v).toFixed(2)}%`
  }

  const i = colIndex.value[colName]
  if (i == null) return ''
  const raw = row.values[i] ?? ''
  // 采购成本在 xlsx 里是负数，按正数展示
  if (colName === '采购成本') {
    const n = toNum(raw)
    if (Number.isFinite(n)) return String(Math.abs(n))
  }
  return raw
}

function rowRoi(row) {
  return weekRoi(row, colIndex.value)
}

function asinValue(row) {
  return String(getCell(row, 'ASIN') || '').trim()
}

function asinUrl(row) {
  const asin = asinValue(row)
  return asin ? `https://www.amazon.com/dp/${encodeURIComponent(asin)}` : ''
}

/** 后台 listing 规格页（listingUuid 存在 src/data/products/{shopId}.json） */
function orderUrl(row) {
  const id = String(rowProduct(row)?.listingUuid || '').trim()
  return id ? `https://web.shuidongtech.com/main/amazon/listing/${encodeURIComponent(id)}?tab=specs` : ''
}

function productImageUrl(row) {
  const first = productImageUrls(row)[0] || ''
  return String(first).trim()
}

function amazonMainImageUrl(row) {
  const product = rowProduct(row) || {}
  const fromMain = String(product.amazonMainImage || '').trim()
  if (fromMain) return fromMain
  return ''
}

function displayProductName(row) {
  return String(getCell(row, '品名') || '').trim()
}

function displayProductTitle(row) {
  const fromProduct = String(rowProduct(row)?.productTitle || '').trim()
  if (fromProduct) return fromProduct
  const title = String(getCell(row, '商品标题') || getCell(row, '标题') || '').trim()
  return title
}

function productImageUrls(row) {
  const product = rowProduct(row) || {}
  const urls = []

  const main = String(product.amazonMainImage || '').trim()
  if (main) urls.push(main)

  if (Array.isArray(product.productImages)) {
    for (const u of product.productImages) {
      const s = String(u || '').trim()
      if (s) urls.push(s)
    }
  }

  const fromProduct = String(product.productImage || '').trim()
  if (fromProduct) urls.push(fromProduct)

  const fromCell = String(getCell(row, '产品图片') || '').trim()
  if (fromCell) urls.push(fromCell)

  return Array.from(new Set(urls))
}

function inventoryDetailImageUrls(row) {
  const product = rowProduct(row) || {}
  const urls = []

  if (Array.isArray(product.listingDetailImages)) {
    for (const u of product.listingDetailImages) {
      const s = String(u || '').trim()
      if (s) urls.push(s)
    }
  }

  if (!urls.length && Array.isArray(product.productImages)) {
    const main = String(product.amazonMainImage || '').trim()
    for (const u of product.productImages) {
      const s = String(u || '').trim()
      if (!s || s === main) continue
      urls.push(s)
    }
  }

  return Array.from(new Set(urls))
}

function openImagePreview(row, index = 0) {
  const urls = productImageUrls(row)
  if (!urls.length) return
  const safeIndex = Math.min(Math.max(Number(index) || 0, 0), urls.length - 1)
  imagePreview.value = {
    show: true,
    urls,
    index: safeIndex,
    title: `${asinValue(row)} 产品图片`,
  }
}

function openInventoryDetailImagePreview(row, index = 0) {
  const urls = inventoryDetailImageUrls(row)
  if (!urls.length) return
  const safeIndex = Math.min(Math.max(Number(index) || 0, 0), urls.length - 1)
  imagePreview.value = {
    show: true,
    urls,
    index: safeIndex,
    title: `${asinValue(row)} 库存详情图片`,
  }
}

function closeImagePreview() {
  imagePreview.value = { show: false, urls: [], index: 0, title: '' }
}

const currentPreviewImageUrl = computed(() => {
  if (!imagePreview.value.urls.length) return ''
  return imagePreview.value.urls[imagePreview.value.index] || ''
})

function prevPreviewImage() {
  if (imagePreview.value.urls.length <= 1) return
  imagePreview.value = {
    ...imagePreview.value,
    index:
      (imagePreview.value.index - 1 + imagePreview.value.urls.length) %
      imagePreview.value.urls.length,
  }
}

function nextPreviewImage() {
  if (imagePreview.value.urls.length <= 1) return
  imagePreview.value = {
    ...imagePreview.value,
    index: (imagePreview.value.index + 1) % imagePreview.value.urls.length,
  }
}

async function copyAsin(row) {
  const asin = asinValue(row)
  if (!asin) return
  try {
    await writeClipboard(asin)
    copiedAsinMap.value = { ...copiedAsinMap.value, [asin]: true }
    if (copyResetTimers.has(asin)) clearTimeout(copyResetTimers.get(asin))
    const timer = setTimeout(() => {
      const next = { ...copiedAsinMap.value }
      delete next[asin]
      copiedAsinMap.value = next
      copyResetTimers.delete(asin)
    }, 1300)
    copyResetTimers.set(asin, timer)
    showToast(`已复制 ASIN: ${asin}`)
  } catch {
    showToast('复制失败，请手动复制', 'error')
  }
}

function isAsinCopied(row) {
  const asin = asinValue(row)
  return !!(asin && copiedAsinMap.value[asin])
}

function updateNoteOverflow(asin, event) {
  if (!asin) return
  const target = event?.target
  const current = event?.currentTarget
  const input = target instanceof HTMLInputElement
    ? target
    : current instanceof HTMLElement
      ? current.querySelector('input')
      : null
  if (!(input instanceof HTMLInputElement)) return
  const text = String(input.value || '').trim()
  const overflow = !!text && input.scrollWidth > input.clientWidth + 1
  noteOverflowMap.value = { ...noteOverflowMap.value, [asin]: overflow }
}

/**
 * 备注溢出气泡：用 fixed 定位挂在输入框右上方，不会被表头 / 表格滚动容器裁掉；
 * 上方空间不够（靠近表头的行）就翻到输入框下方。
 */
const noteTip = ref(null)
const noteTipEl = ref(null)
const NOTE_TIP_GAP = 6
async function showNoteTip(asin, event) {
  updateNoteOverflow(asin, event)
  const wrap = event?.currentTarget
  if (!shouldShowNoteTooltip(asin) || !wrap?.getBoundingClientRect) {
    noteTip.value = null
    return
  }
  const r = wrap.getBoundingClientRect()
  const right = Math.round(window.innerWidth - r.right)
  noteTip.value = { asin, text: getWeekNote(asin), right, top: r.top - NOTE_TIP_GAP, above: true, ready: false }
  await nextTick()
  const el = noteTipEl.value
  if (!noteTip.value || noteTip.value.asin !== asin) return
  const h = el?.offsetHeight || 0
  // 上方放不下（会盖到吸顶表头或超出窗口）就翻到下面
  // 吸顶的是 th（thead 本身会滚走），取所有表头格里最靠下的底边
  const ths = wrap.closest('table')?.querySelectorAll('thead th') || []
  let topLimit = 8
  for (const th of ths) topLimit = Math.max(topLimit, th.getBoundingClientRect().bottom)
  const above = r.top - NOTE_TIP_GAP - h >= topLimit
  noteTip.value = { ...noteTip.value, above, top: Math.round(above ? r.top - NOTE_TIP_GAP : r.bottom + NOTE_TIP_GAP), ready: true }
}
function hideNoteTip(asin) {
  if (!asin || noteTip.value?.asin === asin) noteTip.value = null
}

function shouldShowNoteTooltip(asin) {
  if (!asin) return false
  const note = getWeekNote(asin)
  return !!note && !!noteOverflowMap.value[asin]
}

const DETAIL_CLOSE_MS = 200

/** 系统开了“减弱动态效果”或环境不支持（测试）时直接收起，不等动画 */
function prefersInstantMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 把当前展开的行收起：先标记 closing 播放动画，动画结束再从 DOM 里移掉 */
function closeExpandedRows() {
  const closing = [...expandedInventoryRows.value]
  expandedInventoryRows.value = new Set()
  if (!closing.length || prefersInstantMotion()) return
  closingInventoryRows.value = new Set([...closingInventoryRows.value, ...closing])
  setTimeout(() => {
    const next = new Set(closingInventoryRows.value)
    closing.forEach((a) => next.delete(a))
    closingInventoryRows.value = next
  }, DETAIL_CLOSE_MS)
}

/** 同时只展开一行；tab 指定时直接打开该 Tab（再次点同一 Tab 收起） */
function toggleInventoryRow(asin, tab) {
  if (!asin) return
  const current = expandedInventoryRows.value
  if (current.has(asin) && (!tab || tab === detailTab.value)) {
    closeExpandedRows()
    return
  }
  if (tab) detailTab.value = tab
  if (!current.has(asin)) closeExpandedRows()
  if (closingInventoryRows.value.has(asin)) {
    const next = new Set(closingInventoryRows.value)
    next.delete(asin)
    closingInventoryRows.value = next
  }
  expandedInventoryRows.value = new Set([asin])
}

function isInventoryRowClosing(asin) {
  return !!(asin && closingInventoryRows.value.has(asin))
}

/** 点行里的空白处展开 / 收起详情；点到输入框、按钮、下拉等控件或正在选中文字时不触发 */
const ROW_CLICK_IGNORE = 'input, textarea, select, button, a, label, [role="button"], .n-select, .n-base-selection, .n-input, .n-radio-group, .n-checkbox'
/** 点父体合计行的空白处也能折叠 / 展开（点链接、勾选框不算） */
function onSummaryRowClick(key, event) {
  if (event.target instanceof Element && event.target.closest(ROW_CLICK_IGNORE)) return
  if (window.getSelection?.()?.toString()) return
  toggleGroup(key)
}

function onRowClick(asin, event) {
  if (event.target instanceof Element && event.target.closest(ROW_CLICK_IGNORE)) return
  if (window.getSelection?.()?.toString()) return
  toggleInventoryRow(asin)
}

function isInventoryRowExpanded(asin) {
  return !!(asin && expandedInventoryRows.value.has(asin))
}

/** 同时写入 HTML 表格和纯文本表格：Word/Excel 等识别 HTML，纯文本聊天框使用全角对齐文本 */
async function writeClipboardTable(header, rows) {
  const text = buildClipboardTableText(header, rows)
  const html = buildClipboardTableHtml(header, rows)

  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      }),
    ])
    return
  }

  const container = document.createElement('div')
  container.innerHTML = html
  container.style.position = 'absolute'
  container.style.left = '-9999px'
  document.body.appendChild(container)
  const range = document.createRange()
  range.selectNodeContents(container)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  const ok = document.execCommand('copy')
  selection.removeAllRanges()
  document.body.removeChild(container)
  if (!ok) await writeClipboard(text)
}

/** 判断某行是否被标记为「放弃」 */
function isAbandoned(row) {
  if (!row) return false
  return rowProduct(row)?.category === '放弃'
}

/** 单元格告警高亮：
 *  - 广告费率 > 15、退款率 / 退货率 > 10、毛利润 / ROI 为负 → 红（规则见 isWeekFieldAlert）
 *  - 静态补货 是数字（库存位置覆盖不到 3 个月） → 黄
 *  - 建议补货：落地前就会断货 → 红；本周要发 → 黄
 */
function cellAlertClass(row, colName) {
  if (!row) return ''
  if (colName === 'ROI') return isWeekFieldAlert('ROI', rowRoi(row)) ? 'alert-red' : ''
  if (FACT_COLS[colName]?.field === 'roi') return isWeekFieldAlert('ROI', rowFactValue(row, colName)) ? 'alert-red' : ''
  const alertName = ALERT_NAME_OF_COL[colName] || colName
  if (alertName === '广告费率' || alertName === '退款率' || alertName === '退货率' || alertName === '毛利润') {
    return isWeekFieldAlert(alertName, getCell(row, colName)) ? 'alert-red' : ''
  }
  if (colName === '静态补货') return hasRestockNeed(row) ? 'alert-yellow' : ''
  if (colName === '占款') return capitalAlert(row) ? 'alert-red' : ''
  if (colName === '建议补货') {
    const s = rowSuggested(row)
    if (s.gapFrom) return 'alert-red'
    if (s.state === 'ship') return 'alert-yellow'
  }
  return ''
}

/** 建议补货的悬停提示 */
function suggestedTitle(row) {
  const s = rowSuggested(row)
  const tip = dynamicSuggestedTitle(s, {
    season: rowSeason(row),
    seasonUpdatedAt: seasonality.value?.updatedAt,
    today: today.value,
    config: suggestedConfig.value,
  })
  const tone = suggestedConflictTone(row)
  const conflict = tone ? `\n利润率太低（档位「不补」），不新采购：发完存货后会缺 ${rowSplit(row)?.blocked} 件` : ''
  return tip + conflict + (s.batches ? '\n点开看之后几班' : '')
}

/** 普通单元格：告警值加红色小底；0 / 0.00% / 空值显示为淡灰 —，让真正的数字更显眼 */
function cellView(row, colName) {
  const text = String(getCell(row, colName) ?? '')
  if (cellAlertClass(row, colName) === 'alert-red') return { text, cls: 'v-bad' }
  if (text === '' || (numericColumns.value[colName] && toNum(text) === 0)) return { text: '—', cls: 'v-dim' }
  return { text, cls: '' }
}

function suggestedView(row) {
  return dynamicSuggestedView(rowSuggested(row))
}

/** 批次进度跟着 CSV 退役，不再显示 */
function progressView() {
  return null
}

function decideRowRestock(row) {
  const product = rowProduct(row)
  return decideRestock({
    basis: restockBasis.value[`${rowShopId(row)}::${String(row?.asin || '').trim()}`],
    category: product?.category,
    fbaTotal: product?.fbaTotal,
    localWarehouse: product?.localWarehouse,
    orderedQty: product?.orderedQty,
    cycle: product?.restockCycle,
    cartonQty: product?.maxCartonQty1,
    packingMode: product?.packingMode,
    config: restockConfig.value,
  })
}

/** 最新周每行的静态补货结论；本地仓 / 已下单 / 补货用时改了会跟着重算 */
const restockByRow = computed(() => {
  const map = new Map()
  for (const row of allRows.value) {
    const decision = decideRowRestock(row)
    map.set(row, { decision, view: buildRestockView(decision), title: buildRestockTitle(decision, restockConfig.value) })
  }
  return map
})

function rowRestock(row) {
  return restockByRow.value.get(row)?.decision || decideRowRestock(row)
}

function restockCell(row) {
  return restockByRow.value.get(row) || { view: null, title: '' }
}

function hasRestockNeed(row) {
  return !!row && isRestockQty(getCell(row, '静态补货'))
}

function groupParentKey(row) {
  if (!row) return ''
  const rawParent = colIndex.value['父ASIN'] != null ? row.values[colIndex.value['父ASIN']] : ''
  const parent = normalizeAsinKey(rawParent)
  if (parent) return parent
  const fromProduct = normalizeAsinKey(rowProduct(row)?.parentAsin)
  if (fromProduct) return fromProduct
  return normalizeAsinKey(row.asin) || normalizeAsinKey(getCell(row, 'ASIN'))
}

function rowPackingMode(row) {
  return rowProduct(row)?.packingMode === 'full' ? 'full' : 'mixed'
}

function rowCategory(row) {
  return rowProduct(row)?.category || '正常'
}

/** 一个父体只归一个分类 Tab：按主数据里全部子体（含本周没数据的）取优先级最高的分类 */
const CATEGORY_PRIORITY = ['正常', '新品', '观望', '放弃']
function groupCategory(g) {
  const cats = new Set([g.header, ...g.children].map(rowCategory))
  for (const m of familyByParent.value.get(g.key) || []) cats.add(m.product.category || '正常')
  return CATEGORY_PRIORITY.find((c) => cats.has(c)) || (cats.has('忽略') ? '忽略' : '正常')
}

/**
 * 按父 ASIN 分组、按近 7 天销售额排序。分类 Tab 按组筛（groupCategory）：只要有一个子体是正常，整组就在
 * 「正常」Tab，其次新品、观望，全部子体都放弃才进「放弃」Tab。整组一起显示，放弃的变体行变暗。
 */
function groupRows(rows) {
  return groupByParent(rows, {
    parentKey: groupParentKey,
    sortValue: (row) => toNum(rowProduct(row)?.revenue7),
    packingMode: rowPackingMode,
  })
}
const categoryGroups = computed(() => {
  const sorted = groupRows(filteredRows.value)
  const category = viewCategory.value
  if (!category) return sorted
  return sorted.filter((g) => groupCategory(g) === category)
})

/** 当前店铺下全部父组（不看补货 / 档位 / 搜索 / 分类 Tab）：下拉计数和「筛选外待处理」提示用 */
const shopGroups = computed(() => groupRows(shopRows.value))
const groupMembers = (g) => [g.header, ...g.children].filter(Boolean)

/** 补货下拉：每项后面带当前店铺 + 当前分类 Tab 里的 ASIN 数（不受补货 / 档位 / 搜索本身影响） */
const supplyOptions = computed(() => {
  const category = viewCategory.value
  const rows = shopGroups.value.filter((g) => !category || groupCategory(g) === category).flatMap(groupMembers)
  const count = (fn) => rows.filter(fn).length
  const withCount = (label, n) => `${label} ${n}`
  const supplyInputs = new Map(rows.map((r) => [r, rowSupplyInput(r)]))
  return [
    { value: '__all__', label: '全部' },
    { value: ATTENTION_FILTER, label: withCount('待处理', count((r) => rowAttentionKinds(r).length > 0)) },
    ...SUPPLY_STATUSES.map((s) => ({ value: s.id, label: withCount(s.label, count((r) => supplyStatus(supplyInputs.get(r)) === s.id)) })),
    ...SUPPLY_EXTRA_OPTIONS.map((o) => ({ ...o, label: withCount(o.label, count((r) => matchesSupplyFilter(o.value, supplyInputs.get(r)))) })),
  ]
})

/* ---------- 补货档位：补货利润率定档（规则见 lib/marginTier.js） ---------- */
function rowFactKey(row) {
  return `${shopCodeOf(rowShopName(row))}::${String(row?.asin || '').trim()}`
}
const costItems = computed(() => dailyFacts.value?.costs?.items || {})
const costRate = computed(() => Number(dailyFacts.value?.costs?.rateCny) || undefined)
function tierFor(keys, category) {
  const r90 = windowProfit.value.d90
  const r30 = windowProfit.value.sales30
  return decideMarginTier({
    members90: r90 ? keys.map((k) => r90.get(k)) : [],
    members30: r30 ? keys.map((k) => r30.get(k)) : [],
    costs: costItems.value,
    category,
    windowReady: !!r90,
    rate: costRate.value,
  })
}
/** 每行自己的档位：变体行看这个变体（子体 >10% 才新采购），单品行就是它本身 */
const tierByRow = computed(() => new Map(allRows.value.map((row) => [row, tierFor([rowFactKey(row)], rowProduct(row)?.category)])))
/** 父组的档位：主数据里全部变体（含「放弃」、含本周表里没有的）的金额加总后再算；筛选和父体合计行用它 */
const tierByGroup = computed(() => {
  const map = new Map()
  for (const g of categoryGroups.value) map.set(g.key, tierFor(groupFactKeys(g), groupCategory(g)))
  return map
})
function groupFactKeys(g) {
  const family = familyByParent.value.get(g.key)
  return family?.length ? family.map((m) => m.factKey) : [g.header, ...g.children].filter(Boolean).map(rowFactKey)
}
const NO_TIER = decideMarginTier({ members90: [] })
function rowTier(row) {
  if (!row) return NO_TIER
  if (row._parent) return tierByGroup.value.get(row._parent.key) || NO_TIER
  return tierByRow.value.get(row) || NO_TIER
}

/* ---------- 顶栏经营指标（2026-12-18，2027 方针的月度信号；悬停气泡解释口径） ---------- */
/** 商品经营利润达标线：人民币 / 月 */
const MONTH_PROFIT_LINE_CNY = 246100
const healthSignals = computed(() => {
  const days = dailyFacts.value?.days
  const T = dailyMeta.value?.salesThrough || days?.at(-1)?.date
  if (!days?.length || !T) return null
  const costs = costItems.value
  const rate = costRate.value || RATE_CNY
  const refs = referencePrices(days)
  const total = (from, to) => {
    const est = estimateProfit({ days, from, to, costs, refPrices: refs })
    let profit = 0
    let revenue = 0
    for (const r of est.rows.values()) {
      profit += adjustedProfit(r, costs, rate).profit
      revenue += Number(r.revenue) || 0
    }
    return { profit, revenue, missing: est.missingDays.length }
  }
  const monthStart = `${T.slice(0, 8)}01`
  const dayOfMonth = Number(T.slice(8, 10))
  const [y, mo] = T.slice(0, 7).split('-').map(Number)
  const monthDays = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  const month = total(monthStart, T)
  const monthCny = month.profit * rate
  const pace = (MONTH_PROFIT_LINE_CNY * dayOfMonth) / monthDays
  const last7 = total(addDays(T, -6), T)
  const prev7 = total(addDays(T, -13), addDays(T, -7))
  const d30 = total(addDays(T, -29), T)
  const live = allRows.value.filter((r) => rowProduct(r)?.category !== '放弃')
  const risk = live.filter((r) => rowSupplyStatus(r) === 'stockout-risk')
  const out = risk.filter((r) => !(Number(rowProduct(r)?.sellable) > 0))
  return {
    through: T,
    rate,
    month: { cny: monthCny, pace, projected: (monthCny / dayOfMonth) * monthDays, ratio: pace > 0 ? monthCny / pace : null, day: dayOfMonth, days: monthDays, missing: month.missing },
    daily: { usd: last7.revenue / 7, prevUsd: prev7.revenue / 7, change: prev7.revenue > 0 ? last7.revenue / prev7.revenue - 1 : null },
    margin30: d30.revenue > 0 ? d30.profit / d30.revenue : null,
    stockout: { risk: risk.length, out: out.length, rows: risk },
  }
})
const fmtWanCny = (n) => `¥${(n / 10000).toFixed(2)} 万`
const healthItems = computed(() => {
  const h = healthSignals.value
  if (!h) return []
  const m = h.month
  const mon = Number(h.through.slice(5, 7))
  const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
  const signedPct = (v) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(0)}%`
  const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`
  return [
    {
      id: 'profit',
      label: `${mon} 月利润`,
      value: fmtWanCny(m.cny),
      sub: m.ratio == null ? '' : `进度 ${(m.ratio * 100).toFixed(0)}%`,
      tone: m.ratio == null ? '' : m.ratio >= 1 ? 'good' : m.ratio >= 0.85 ? 'warn' : 'bad',
      tip: [
        `${mon} 月利润（人民币）：${mon}/1 ~ ${md(h.through)} 三店订单估算的商品利润`,
        `口径：销售额（含 Pending 按价补）减平台费、广告、采购（含票 ×1.05）、头程、货代；未扣工资房租等固定开支；美元按 ${h.rate} 换算`,
        `月达标线 ${fmtWanCny(MONTH_PROFIT_LINE_CNY)}，按 ${m.day}/${m.days} 天应到 ${fmtWanCny(m.pace)}，现在 ${fmtWanCny(m.cny)}${m.ratio == null ? '' : `，进度 ${(m.ratio * 100).toFixed(0)}%`}`,
        `照现在的速度，全月约 ${fmtWanCny(m.projected)}`,
        m.missing ? `本月缺 ${m.missing} 天逐日数据，数字偏低` : '',
        '颜色：进度 ≥100% 绿、85%~100% 黄、<85% 红。订单估算和结算有差，以月底结算为准；不随店铺筛选变化',
      ].filter(Boolean),
    },
    {
      id: 'daily',
      label: '日销',
      value: usd(h.daily.usd),
      sub: h.daily.change == null ? '' : signedPct(h.daily.change),
      tone: h.daily.change == null ? '' : h.daily.change >= 0 ? 'good' : h.daily.change > -0.15 ? 'warn' : 'bad',
      tip: [
        `日销（美元）：三店 ${md(addDays(h.through, -6))} ~ ${md(h.through)} 近 7 天销售额 ÷ 7，含 Pending 按价补`,
        h.daily.change == null ? '' : `前 7 天日均 ${usd(h.daily.prevUsd)}，变化 ${signedPct(h.daily.change)}`,
        '颜色：不降为绿、降不到 15% 黄、降 15% 以上红；不随店铺筛选变化',
      ].filter(Boolean),
    },
    {
      id: 'margin',
      label: '30 天利润率',
      value: h.margin30 == null ? '—' : `${(h.margin30 * 100).toFixed(1)}%`,
      sub: '',
      tone: h.margin30 == null ? '' : h.margin30 > 0.18 ? 'good' : h.margin30 > 0.1 ? 'warn' : 'bad',
      tip: [
        `30 天利润率：三店 ${md(addDays(h.through, -29))} ~ ${md(h.through)} 利润合计 ÷ 销售额合计（按金额加权，不是各品平均）`,
        '利润口径同补货档位：采购含票 ×1.05、扣货代',
        '颜色：>18%（2027 方针线）绿、10%~18% 黄、≤10% 红；不随店铺筛选变化',
      ],
    },
    {
      id: 'stockout',
      label: '断货风险',
      value: `${h.stockout.risk} 款`,
      sub: h.stockout.out ? `已断 ${h.stockout.out}` : '',
      tone: h.stockout.out ? 'bad' : h.stockout.risk ? 'warn' : 'good',
      tip: [
        '断货风险：三店（不含放弃）补货状态是「断货风险」（库存撑不到 15 天）的 ASIN 数',
        `已断：其中 FBA 可售已经是 0 的${h.stockout.out ? `，${h.stockout.out} 款` : '，现在没有'}`,
        h.stockout.risk ? '点一下：把这几款的 ASIN 填进搜索框（店铺、补货、档位筛选清空，切到它们所在的 Tab）' : '',
      ].filter(Boolean),
      action: h.stockout.risk ? 'stockout' : '',
    },
  ]
})

/** 点顶栏「断货风险」：把这几款 ASIN 填进搜索框，清掉别的筛选，切到它们所在的分类 Tab */
function onKpiClick(h) {
  if (h.action !== 'stockout') return
  const rows = healthSignals.value?.stockout.rows || []
  if (!rows.length) return
  hideTierTip()
  const asins = [...new Set(rows.map((r) => getCell(r, 'ASIN')).filter(Boolean))]
  const viewCount = new Map()
  for (const r of rows) {
    const v = CATEGORY_VIEWS.find((x) => x.category === rowProduct(r)?.category)
    if (v) viewCount.set(v.id, (viewCount.get(v.id) || 0) + 1)
  }
  if (viewCount.size && !viewCount.has(viewMode.value)) viewMode.value = [...viewCount].sort((a, b) => b[1] - a[1])[0][0]
  shopFilter.value = '__all__'
  supplyFilter.value = '__all__'
  tierFilter.value = '__all__'
  asinSearch.value = asins.join(' ')
  if (viewCount.size > 1) showToast(`这 ${asins.length} 款分在 ${viewCount.size} 个 Tab，切 Tab 能看到其余的`, 'success')
}

/* ---------- 节前补货 / 采购金额 / 占款（2026-12-18） ---------- */
const fmtCny = (n) => (Number.isFinite(n) ? `¥${Math.round(n).toLocaleString('en-US')}` : '')
/** 父体占款超过这个数标红（人民币） */
const CAPITAL_ALERT_CNY = 23300
const splitByRow = computed(
  () =>
    new Map(
      allRows.value.map((row) => [
        row,
        restockSplit(rowSuggested(row), {
          unitCostCny: costItems.value[rowFactKey(row)]?.unitCostCny,
          invoiceUp: INVOICE_UP,
          blockBuy: rowTier(row).id === 'c',
        }),
      ]),
    ),
)
function rowSplit(row) {
  if (!row || row._parent) return null
  return splitByRow.value.get(row) ?? null
}
/** 父体合计行：把本表里各变体的节前补货加起来 */
function parentSplit(row) {
  const parts = (row?._parent?.rows || []).map(rowSplit).filter(Boolean)
  if (!parts.length) return null
  const sum = (k) => parts.reduce((a, p) => a + (Number(p[k]) || 0), 0)
  return {
    total: sum('total'),
    fromStock: sum('fromStock'),
    newBuy: sum('newBuy'),
    blocked: sum('blocked'),
    amount: sum('amount'),
    missingPrice: parts.some((p) => p.newBuy > 0 && p.amount == null),
    lastDate: parts[0].lastDate,
    beforeBlackout: parts[0].beforeBlackout,
    batches: parts[0].batches,
  }
}
function splitOf(row) {
  return row?._parent ? parentSplit(row) : rowSplit(row)
}
function splitView(row) {
  return restockSplitView(splitOf(row))
}
/** 「补货结论」格：子体 = 建议补货 + 节前补货；父体合计行只有节前采购那一行 */
function conclusionView(row, col) {
  const sim = row?._parent || !col?.hasSuggested ? null : rowSuggested(row)
  return restockConclusion(sim, col?.hasSplit ? splitOf(row) : null)
}
/** 补货结论的气泡：建议补货的算法 + 节前补货的算式 */
function conclusionTip(row, col) {
  const parts = []
  if (!row?._parent && col?.hasSuggested) parts.push(suggestedTitle(row))
  if (col?.hasSplit || col?.hasAmount) parts.push(splitTitle(row))
  return parts.join('\n').split('\n').filter(Boolean)
}
function splitTitle(row) {
  const s = splitOf(row)
  if (!s) return '没有建议补货模拟，算不出'
  const lines = [`到 ${fmtMd(s.lastDate)} 一共要发 ${s.total} 件`, `本地仓 + 已下单可发 ${s.fromStock} 件`]
  if (s.newBuy > 0) lines.push(`需新采购 ${s.newBuy} 件${s.amount ? `，约 ${fmtCny(s.amount)}（含票）` : '，缺采购单价'}`)
  if (s.blocked > 0) lines.push(`利润率太低（档位「不补」），不新采购：发完存货后会缺 ${s.blocked} 件`)
  if (s.missingPrice) lines.push('有变体缺采购单价，金额偏低')
  return lines.join('\n')
}
function splitAmountText(row) {
  const s = splitOf(row)
  if (!s || !(s.newBuy > 0)) return ''
  return s.amount ? fmtCny(s.amount) : '缺单价'
}
/** 单个 ASIN 的占款（人民币）：(FBA总量 + 本地仓 + 已下单) × (采购单价 × 1.05 + 货代费)；缺单价返回 null */
function productCapital(product, factKey) {
  const c = costItems.value[factKey]
  if (!product || !(Number(c?.unitCostCny) > 0)) return null
  const unit = Number(c.unitCostCny) * INVOICE_UP + (Number(c.forwarderUnitCny) || Number(c.firstLegCny) || 0)
  const qty = (Number(product.fbaTotal) || 0) + (Number(product.localWarehouse) || 0) + (Number(product.orderedQty) || 0)
  return qty * unit
}
/** 父 ASIN → 全部变体的占款合计（含放弃变体）、缺单价的变体数 */
const capitalByParent = computed(() => {
  const map = new Map()
  for (const [key, members] of familyByParent.value) {
    let sum = 0
    let missing = 0
    for (const m of members) {
      const v = productCapital(m.product, m.factKey)
      if (v == null) {
        const p = m.product
        if ((Number(p.fbaTotal) || 0) + (Number(p.localWarehouse) || 0) + (Number(p.orderedQty) || 0) > 0) missing += 1
      } else sum += v
    }
    map.set(key, { sum, missing, size: members.length })
  }
  return map
})
function rowCapitalInfo(row) {
  if (!row) return null
  if (row._parent) return capitalByParent.value.get(row._parent.key) || null
  const own = productCapital(rowProduct(row), rowFactKey(row))
  const family = capitalByParent.value.get(groupParentKey(row))
  // 单品（家族只有自己）就是父体口径，按父体线标红
  const standalone = !family || family.size <= 1
  return { sum: own, missing: own == null ? 1 : 0, size: 1, standalone }
}
function capitalText(row) {
  const info = rowCapitalInfo(row)
  if (!info || info.sum == null) return ''
  return info.sum > 0 ? fmtCny(info.sum) : ''
}
/** 档位格下面那行：近 90 天补货利润率（含票、扣货代），截断到一位小数，和档位门槛对得上 */
function tierRateText(row) {
  const r = rowTier(row).rate90
  return r == null ? '' : `${(Math.trunc(r * 1000) / 10 || 0).toFixed(1)}%`
}
function tierRateTone(row) {
  const r = rowTier(row).rate90
  return r == null ? '' : r - 0.18 > 1e-9 ? 'tier-line-good' : r - 0.1 > 1e-9 ? 'tier-line-mid' : 'tier-line-bad'
}
function capitalShort(row) {
  const info = rowCapitalInfo(row)
  if (!info || !(info.sum > 0)) return ''
  return info.sum >= 10000 ? `¥${(info.sum / 10000).toFixed(2)}万` : fmtCny(info.sum)
}
function capitalAlert(row) {
  const info = rowCapitalInfo(row)
  if (!info || info.sum == null) return false
  return (row?._parent || info.standalone) && info.sum > CAPITAL_ALERT_CNY
}
function capitalTitle(row) {
  const info = rowCapitalInfo(row)
  if (!info) return ''
  const lines = [HEADER_TITLES.占款]
  if (row?._parent) lines.push(`父体 ${info.size} 个变体合计 ${fmtCny(info.sum)}`)
  if (info.missing) lines.push(`${info.missing} 个有库存的变体缺采购单价，没算进去`)
  return lines.join('\n')
}
/**
 * 档位气泡：鼠标移上 / 键盘聚焦色标时立刻出现在它正上方（位置用 fixed，不会被表格滚动容器裁掉）。
 * lines 第一行是档位说明（「≥ 60%：放心补，可加量」），后面是这个产品自己的 ROI。
 */
const tierTip = ref(null)
let tierTipSeq = 0
function showTierTip(event, lines) {
  const list = (lines || []).filter(Boolean)
  const el = event?.currentTarget
  if (!list.length || !el?.getBoundingClientRect) return
  const r = el.getBoundingClientRect()
  const center = Math.round(r.left + r.width / 2)
  // 先隐身渲染量出宽高，再决定放上面还是下面（2026-12-18：内容长时顶部被窗口切掉）
  const seq = ++tierTipSeq
  tierTip.value = { seq, lines: list, x: center, anchorX: center, top: 0, below: false, arrow: true, measuring: true }
  nextTick(() => {
    const tip = tierTipEl.value
    const t = tierTip.value
    if (!tip || !t || t.seq !== seq) return
    const margin = 12
    const gap = 8
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    const vh = window.innerHeight
    const x = Math.min(Math.max(t.anchorX, w / 2 + margin), window.innerWidth - w / 2 - margin)
    const roomAbove = r.top - gap - margin
    const roomBelow = vh - r.bottom - gap - margin
    let top
    let below
    let arrow = true
    if (h <= roomAbove) {
      top = r.top - gap - h
      below = false
    } else if (h <= roomBelow) {
      top = r.bottom + gap
      below = true
    } else {
      // 上下都放不下：贴着窗口放在空间大的一边，箭头对不上就不画
      below = roomBelow > roomAbove
      top = Math.min(Math.max(below ? r.bottom + gap : r.top - gap - h, margin), Math.max(margin, vh - h - margin))
      arrow = false
    }
    tierTip.value = { ...t, x: Math.round(x), top: Math.round(top), below, arrow, measuring: false }
  })
}
const tierTipEl = ref(null)
function hideTierTip() {
  tierTip.value = null
}
function rowTierTip(row) {
  return buildTierTip(rowTier(row), { isParent: !!row?._parent })
}
/** 档位「不补」、但存货不够发 → 'red'（存货照发不算冲突） */
function suggestedConflictTone(row) {
  const s = rowSplit(row)
  return restockConflictTone(rowTier(row).id, s?.blocked || 0)
}
/** 当前分类 Tab 里各档位的父组数（不受档位筛选本身影响） */
const tierCounts = computed(() => countTiers(categoryGroups.value.map((g) => tierByGroup.value.get(g.key)?.id)))
/** 档位按钮：选中的档位被搜索 / 补货筛选筛到 0 个时也留着（显示 0），免得筛选还在生效却看不到、点不掉 */
const tierButtons = computed(() => {
  const list = tierCounts.value
  const on = tierFilter.value
  if (on === '__all__' || list.some((t) => t.id === on)) return list
  const state = TIER_STATES.find((s) => s.id === on)
  if (!state) return list
  const order = TIER_STATES.map((s) => s.id)
  return [...list, { id: state.id, label: state.label, count: 0 }].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
})
const groups = computed(() => {
  const tier = tierFilter.value
  if (tier === '__all__') return categoryGroups.value
  return categoryGroups.value.filter((g) => tierByGroup.value.get(g.key)?.id === tier)
})

/**
 * 「筛选外还有要处理的」提示：当前店铺里，正常 / 观望 / 新品三个 Tab 中有待处理变体、但现在没显示出来的父组
 * （被补货 / 档位 / 搜索筛掉，或在别的 Tab）。放弃 Tab 不提示。整组显示但变淡的不算没显示。
 */
const hiddenAttention = computed(() => {
  const shown = new Set(groups.value.map((g) => g.key))
  const kindCounts = new Map()
  const byView = new Map()
  let total = 0
  for (const g of shopGroups.value) {
    if (shown.has(g.key)) continue
    const view = CATEGORY_VIEWS.find((v) => v.category === groupCategory(g))
    if (!view || view.category === '放弃') continue
    const kinds = new Set(groupMembers(g).flatMap(rowAttentionKinds))
    if (!kinds.size) continue
    total += 1
    for (const k of kinds) kindCounts.set(k, (kindCounts.get(k) || 0) + 1)
    byView.set(view.id, (byView.get(view.id) || 0) + 1)
  }
  return {
    total,
    kinds: ATTENTION_KINDS.filter((k) => kindCounts.has(k.id)).map((k) => ({ ...k, count: kindCounts.get(k.id) })),
    views: CATEGORY_VIEWS.filter((v) => byView.has(v.id)).map((v) => ({
      id: v.id,
      label: v.id === viewMode.value ? '本 Tab' : v.label,
      count: byView.get(v.id),
    })),
  }
})
/** 点提示条：切到那个 Tab，清掉档位 / 搜索，补货切「待处理」；店铺不动 */
function showAttention(viewId) {
  viewMode.value = viewId
  tierFilter.value = '__all__'
  asinSearch.value = ''
  supplyFilter.value = ATTENTION_FILTER
}
// 换分类 Tab / 店铺后原来选的档位可能一个都没有，退回全部（搜索、补货筛选临时筛到 0 个不退）
watch([viewMode, shopFilter], () => {
  if (tierFilter.value !== '__all__' && !tierCounts.value.some((t) => t.id === tierFilter.value)) tierFilter.value = '__all__'
})

/* 父组折叠：记住折叠了哪些父 ASIN（按浏览器保存） */
const COLLAPSE_KEY = 'opa:collapsed-groups:v1'
function readCollapsed() {
  try {
    const list = JSON.parse(readStored(COLLAPSE_KEY, '[]'))
    return new Set(Array.isArray(list) ? list : [])
  } catch {
    return new Set()
  }
}
const collapsedGroups = ref(readCollapsed())
function setCollapsed(next) {
  collapsedGroups.value = next
  writeStored(COLLAPSE_KEY, JSON.stringify([...next]))
}
/**
 * 折叠动画（Web Animations API，按行量高度）：
 * - 收起：子体行的每个单元格从原高度压到 0 并淡出，播完才把行从表里移除
 * - 展开：先插回子体行，量出自然高度，再从 0 长到原高度并淡入，逐行错开 30ms
 * 表格单元格的 padding / 边框在样式表里是 !important，动画期间用行内 !important 清零，高度里已含这部分，
 * 播完去掉行内样式，行高不跳。系统开了「减少动态效果」、浏览器不支持或测试环境（jsdom）时直接切换。
 */
const GROUP_LEAVE_MS = 220
const GROUP_ENTER_MS = 260
const GROUP_STAGGER_MS = 30
const groupMotion = ref(new Map()) // 父 ASIN → 'leave'（正在收起，行还留在表里）
const groupMotionTimers = new Map()
function motionEnabled() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return false
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
function setGroupMotion(keys, state) {
  const next = new Map(groupMotion.value)
  for (const k of keys) state ? next.set(k, state) : next.delete(k)
  groupMotion.value = next
}
/** 看起来是不是折叠的（箭头、文案用）：已折叠，或正在收起 */
function isGroupCollapsed(key) {
  return collapsedGroups.value.has(key) || groupMotion.value.get(key) === 'leave'
}
const MOTION_PROPS = ['padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width', 'min-height', 'overflow']
function variantRowEls(keys) {
  const set = new Set(keys)
  return [...document.querySelectorAll('tbody tr[data-variant-of]')].filter((tr) => set.has(tr.dataset.variantOf))
}
function clearRowMotion(tr) {
  for (const td of tr.cells) {
    td.getAnimations().forEach((a) => a.cancel())
    for (const p of MOTION_PROPS) td.style.removeProperty(p)
    for (const el of td.children) {
      el.getAnimations().forEach((a) => a.cancel())
      el.style.removeProperty('min-height')
      el.style.removeProperty('overflow')
    }
  }
}
/** 给一行的单元格和格内内容做同一段高度动画；返回所有动画 */
function animateRowHeight(tr, fromH, toH, { duration, delay = 0, easing, fadeIn }) {
  const anims = []
  for (const td of tr.cells) {
    for (const p of ['padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width']) td.style.setProperty(p, '0', 'important')
    td.style.setProperty('overflow', 'hidden', 'important')
    const opacity = fadeIn ? [0, 1] : [1, 0]
    anims.push(
      td.animate(
        [
          { height: `${fromH}px`, maxHeight: `${fromH}px`, opacity: opacity[0] },
          { height: `${toH}px`, maxHeight: `${toH}px`, opacity: opacity[1] },
        ],
        { duration, delay, easing, fill: 'both' },
      ),
    )
    for (const el of td.children) {
      el.style.setProperty('min-height', '0', 'important')
      el.style.setProperty('overflow', 'hidden', 'important')
      anims.push(el.animate([{ maxHeight: `${fromH}px` }, { maxHeight: `${toH}px` }], { duration, delay, easing, fill: 'both' }))
    }
  }
  return anims
}
function finishAfter(anims, ms, done) {
  let called = false
  const once = () => {
    if (called) return
    called = true
    done()
  }
  Promise.all(anims.map((a) => a.finished)).then(once, () => {})
  // 后台标签页不出帧时 finished 不会来，到点强制收尾
  return setTimeout(once, ms + 80)
}
function animateGroups(keys, collapse) {
  if (!keys.length) return
  for (const k of keys) {
    clearTimeout(groupMotionTimers.get(k))
    groupMotionTimers.delete(k)
  }
  const apply = () => {
    const next = new Set(collapsedGroups.value)
    for (const k of keys) collapse ? next.add(k) : next.delete(k)
    setGroupMotion(keys, null)
    setCollapsed(next)
  }
  if (!motionEnabled()) {
    apply()
    return
  }
  if (collapse) {
    const rows = variantRowEls(keys)
    setGroupMotion(keys, 'leave')
    const anims = rows.flatMap((tr) =>
      animateRowHeight(tr, tr.getBoundingClientRect().height, 0, { duration: GROUP_LEAVE_MS, easing: 'cubic-bezier(0.4, 0, 1, 1)' }),
    )
    const timer = finishAfter(anims, GROUP_LEAVE_MS, apply)
    for (const k of keys) groupMotionTimers.set(k, timer)
  } else {
    // 正在收起又点展开：取消收起动画，行还在表里
    variantRowEls(keys).forEach(clearRowMotion)
    apply()
    nextTick(() => {
      const rows = variantRowEls(keys)
      const index = new Map()
      const anims = rows.flatMap((tr) => {
        const i = index.get(tr.dataset.variantOf) || 0
        index.set(tr.dataset.variantOf, i + 1)
        const h = tr.getBoundingClientRect().height
        return animateRowHeight(tr, 0, h, {
          duration: GROUP_ENTER_MS,
          delay: Math.min(i, 6) * GROUP_STAGGER_MS,
          easing: 'cubic-bezier(0.2, 0, 0, 1)',
          fadeIn: true,
        })
      })
      const timer = finishAfter(anims, GROUP_ENTER_MS + 6 * GROUP_STAGGER_MS, () => rows.forEach(clearRowMotion))
      for (const k of keys) groupMotionTimers.set(k, timer)
    })
  }
}
function toggleGroup(key) {
  animateGroups([key], !isGroupCollapsed(key))
}
const multiGroupKeys = computed(() => groups.value.filter((g) => groupHasSummary(g) || g.children.length > 0).map((g) => g.key))
const allGroupsCollapsed = computed(
  () => multiGroupKeys.value.length > 0 && multiGroupKeys.value.every((k) => isGroupCollapsed(k)),
)
function toggleAllGroups() {
  const collapse = !allGroupsCollapsed.value
  animateGroups(
    multiGroupKeys.value.filter((k) => isGroupCollapsed(k) !== collapse),
    collapse,
  )
}

/** 命中筛选的行（导出 PDF、复制 ASIN 用）：整组显示时跟着出来、变淡的变体不算 */
const visibleRows = computed(() => {
  const rows = []
  for (const g of groups.value) {
    rows.push(g.header)
    rows.push(...g.children)
  }
  return rows.filter((r) => !filterMissRows.value.has(r))
})

/** 全部行（含折叠起来的子体），计数、勾选、复制都按它 */
const allTableRows = computed(() => flattenGroups(groups.value))
/** 可折叠的组：有父体合计行，或者表里不止一行 */
function groupHasSummary(g) {
  const members = familyByParent.value.get(g.key) || []
  return members.filter((m) => normalizeAsinKey(m.product.asin) !== g.key).length >= 2
}
/**
 * 主表实际渲染的行：多变体（按主数据数，含「放弃」）的组前面插一行父体合计，折叠按钮在合计行上，
 * 折叠后只留合计行；没有合计行的多行组，折叠按钮在组头行上，折叠后只留组头行。
 */
const displayRows = computed(() => {
  const out = []
  for (const g of groups.value) {
    const items = flattenGroups([g])
    // 正在收起的组子体行还留在表里播动画，播完才移除
    const collapsed = collapsedGroups.value.has(g.key)
    if (groupHasSummary(g)) {
      const members = familyByParent.value.get(g.key) || []
      const variants = members.filter((m) => normalizeAsinKey(m.product.asin) !== g.key)
      out.push({
        row: { asin: `__parent__${g.key}`, values: [], _parent: { key: g.key, members, variants, rows: items.map((it) => it.row) } },
        isSummary: true,
        groupKey: g.key,
        groupSize: items.length,
        memberRows: items.map((it) => it.row),
      })
      if (!collapsed) {
        out.push(...items.map((it, i) => ({ ...it, underSummary: true, isLastVariant: i === items.length - 1 })))
      }
    } else {
      out.push(...(collapsed ? items.filter((it) => it.isGroupHead) : items.map((it) => (it.isGroupHead ? it : { ...it, foldable: true }))))
    }
  }
  return out
})

const visibleAsinList = computed(() => {
  const list = []
  const seen = new Set()
  for (const item of allTableRows.value) {
    const asin = String(item?.row?.asin || '').trim()
    if (!asin || seen.has(asin)) continue
    seen.add(asin)
    list.push(asin)
  }
  return list
})

const selectedAsinCount = computed(() => selectedAsins.value.size)

/** 复制包装信息只导出该包装类型的产品 */
const PACKAGE_COPY_TYPE = '飞机盒'

const selectedPackageAndOrderedRows = computed(() => {
  const rows = []
  for (const asin of selectedAsins.value) {
    const product = productMap.value.get(asin)
    if (!product) continue
    const packageType = String(
      product.packageType || product.packageType1 || product.packageType2 || '',
    ).trim()
    if (packageType !== PACKAGE_COPY_TYPE) continue
    const packageSize = String(
      product.packageSize || product.packageSize1 || product.packageSize2 || '',
    ).trim()
    const orderedQtyRaw = product.orderedQty
    const orderedQty = orderedQtyRaw == null || orderedQtyRaw === '' ? 0 : Number(orderedQtyRaw)
    const packageCost = [product.packageCost1, product.packageCost2]
      .filter((value) => value != null && value !== '')
      .join(' / ')
    rows.push({
      asin,
      packageSize: packageSize || '—',
      orderedQty: Number.isFinite(orderedQty) ? orderedQty : 0,
      packageCost: packageCost || '—',
    })
  }
  return rows.sort((a, b) => a.asin.localeCompare(b.asin))
})

const isAllVisibleAsinsSelected = computed(() => {
  const list = visibleAsinList.value
  if (!list.length) return false
  for (const asin of list) {
    if (!selectedAsins.value.has(asin)) return false
  }
  return true
})

function isAsinSelected(asin) {
  return selectedAsins.value.has(String(asin || '').trim())
}

function toggleAsinSelected(asin, checked) {
  const key = String(asin || '').trim()
  if (!key) return
  const next = new Set(selectedAsins.value)
  if (checked) next.add(key)
  else next.delete(key)
  selectedAsins.value = next
}

/** 父体合计行的勾选框：选中 / 取消整组变体 */
function groupSelectState(rows) {
  const n = rows.filter((r) => isAsinSelected(r.asin)).length
  return n === 0 ? 'none' : n === rows.length ? 'all' : 'some'
}
function toggleGroupSelected(rows, checked) {
  const next = new Set(selectedAsins.value)
  for (const r of rows) {
    const key = String(r.asin || '').trim()
    if (!key) continue
    if (checked) next.add(key)
    else next.delete(key)
  }
  selectedAsins.value = next
}

function toggleSelectAllVisible(checked) {
  const next = new Set(selectedAsins.value)
  for (const asin of visibleAsinList.value) {
    if (checked) next.add(asin)
    else next.delete(asin)
  }
  selectedAsins.value = next
}

function clearSelectedAsins() {
  selectedAsins.value = new Set()
}

const nonAbandonedVisibleAsins = computed(() => {
  const set = new Set()
  for (const row of visibleRows.value) {
    const category = rowProduct(row)?.category || '正常'
    if (category === '放弃') continue
    const asin = asinValue(row)
    if (asin) set.add(asin)
  }
  return Array.from(set)
})

const canExportLocalWarehousePdf = computed(
  () => shopFilter.value !== '__all__' && supplyFilter.value === 'local-warehouse' && visibleRows.value.length > 0,
)

const exportLocalWarehouseDisabledReason = computed(() => {
  if (canExportLocalWarehousePdf.value) return ''
  if (shopFilter.value === '__all__') return '请先选择单个店铺'
  if (supplyFilter.value !== 'local-warehouse') return '请切换到“本地仓库有的”筛选'
  if (!visibleRows.value.length) return '当前筛选结果为空，无法导出'
  return '当前条件不满足导出'
})

function productField(row, key, fallback = '') {
  const value = rowProduct(row)?.[key]
  return value == null || value === '' ? fallback : value
}

function buildLocalWarehousePdfPayload() {
  const rows = visibleRows.value.slice()
  const exportShopName = shopMdNameByName.value.get(shopFilter.value) || shopFilter.value
  const payloadRows = rows.map((row) => ({
    asin: asinValue(row),
    fnsku: String(getCell(row, 'FNSKU') || '').trim(),
    name: String(getCell(row, '品名') || '').trim(),
    localWarehouse: Number(productField(row, 'localWarehouse', 0) || 0),
    packageSize: String(productField(row, 'packageSize') || productField(row, 'packageSize1') || productField(row, 'packageSize2') || '').trim(),
    packageType: String(productField(row, 'packageType') || productField(row, 'packageType1') || productField(row, 'packageType2') || '').trim(),
    itemWeight: String(productField(row, 'itemWeight') || '').trim(),
    weightType: weightTypeText(row),
    note: String(getWeekNote(asinValue(row)) || productField(row, 'note') || getCell(row, '备注') || '').trim(),
    images: productImageUrls(row),
  }))
  return {
    weekId: String(currentWeekId.value || '').trim(),
    shopName: exportShopName,
    rows: payloadRows,
  }
}

function downloadBlobFile(filename, blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

async function exportLocalWarehousePdf() {
  if (!canExportLocalWarehousePdf.value) {
    showToast('请先选择单个店铺，并切换到“本地仓库有的”筛选', 'warn')
    return
  }
  if (exportPdfBusy.value) return

  exportPdfBusy.value = true
  const exportShopName = shopMdNameByName.value.get(shopFilter.value) || shopFilter.value
  const safeShopName = exportShopName.replace(/[\\/:*?"<>|]/g, '-').trim() || '店铺'
  const safeWeek = (currentWeekId.value || '周次').replace(/[\\/:*?"<>|]/g, '-')
  const filename = `${safeWeek}-${safeShopName}-本地仓库.pdf`

  try {
    const response = await fetch('/api/export/local-warehouse-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildLocalWarehousePdfPayload()),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(text || '导出失败')
    }
    const blob = await response.blob()
    downloadBlobFile(filename, blob)
    showToast(`已导出 ${visibleRows.value.length} 行本地仓库 PDF`, 'success')
  } catch (e) {
    showToast(`导出 PDF 失败：${String(e?.message || e)}`, 'error')
  } finally {
    exportPdfBusy.value = false
  }
}

async function copyNonAbandonedAsins() {
  const asins = nonAbandonedVisibleAsins.value
  if (!asins.length) {
    showToast('当前没有可复制的 ASIN（放弃除外）', 'warn')
    return
  }
  try {
    await writeClipboard(asins.join('\n'))
    showToast(`已复制 ${asins.length} 个 ASIN（放弃除外）`)
  } catch {
    showToast('批量复制失败，请手动复制', 'error')
  }
}

async function copySelectedPackageAndOrdered() {
  const rows = selectedPackageAndOrderedRows.value
  if (!rows.length) {
    showToast(`勾选的产品中没有包装类型为「${PACKAGE_COPY_TYPE}」的`, 'warn')
    return
  }
  const header = ['包装尺寸', '包装数量', '包装价格']
  const lines = rows.map((x) => [x.packageSize, x.orderedQty, x.packageCost])
  try {
    await writeClipboardTable(header, lines)
    const skipped = selectedAsinCount.value - rows.length
    showToast(
      skipped > 0
        ? `已复制 ${rows.length} 条${PACKAGE_COPY_TYPE}包装信息，跳过 ${skipped} 条其他包装类型`
        : `已复制 ${rows.length} 条${PACKAGE_COPY_TYPE}包装信息`,
      'success',
    )
  } catch {
    showToast('复制失败，请重试', 'error')
  }
}

const displayCols = computed(() => {
  const cols = currentWeek.value?.columns ?? []
  const list = []
  for (const name of FIXED_COLS) list.push({ name, fixed: true })
  for (const col of customCols.value) {
    if (!col.visible) continue
    // 只渲染 xlsx 有的列 或 EXTRA_COL_NAMES 中的列
    if (cols.includes(col.name) || EXTRA_COL_NAMES.includes(col.name)) {
      list.push({ name: col.name, fixed: false })
    }
  }
  return list
})

const numericColumns = computed(() => {
  const result = {}
  for (const col of displayCols.value) {
    if (FIXED_COLS.includes(col.name)) {
      result[col.name] = false
      continue
    }
    let hasNumber = false
    let allNumeric = true
    outer: for (const g of groups.value) {
      for (const row of [g.header, ...g.children]) {
        const v = String(getCell(row, col.name) ?? '').trim()
        if (v === '') continue
        const normalized = v.replace(/[$,]/g, '').replace(/%$/, '')
        if (Number.isFinite(Number(normalized))) hasNumber = true
        else {
          allNumeric = false
          break outer
        }
      }
    }
    result[col.name] = hasNumber && allNumeric
  }
  return result
})

const compactLayout = computed(() =>
  buildCompactTableColumns(
    displayCols.value.filter((c) => !c.fixed).map((c) => c.name),
    GROUP_OF_COL,
  ),
)
const compactCols = computed(() => compactLayout.value.columns)
const activeWindows = computed(() => compactLayout.value.activeWindows)
const showCategoryInProduct = computed(() => compactLayout.value.showCategory)
const hasExtraCols = computed(() => compactLayout.value.hasExtraCols)

function isCompactNumeric(col) {
  if (col.numeric) return true
  if (col.kind === 'single') return !!(numericColumns.value[col.name] || GROUP_OF_COL[col.name] === '补货')
  return false
}

/** 表头第一行：勾选列 + 产品列合成一格，其余按 销售 / 运营 / 补货 / 库存 合并相邻同组列 */
const headerGroups = computed(() => buildHeaderGroups(compactCols.value))
const groupStartCols = computed(() => new Set(headerGroups.value.map((g) => g.first)))
const totalColSpan = computed(() => compactCols.value.length + 2)

const groupCount = computed(() => groups.value.length)
const asinCount = computed(() => allTableRows.value.length)
const shopNames = computed(() => shops.value.map((s) => s.name))
const shopSelectOptions = computed(() => shops.value.map((s) => ({ label: s.name, value: s.id })))
const shopOptions = computed(() => [{ value: '__all__', label: '全部' }, ...shopNames.value.map((n) => ({ value: n, label: n }))])
const moreMenuOptions = computed(() => [
  { key: 'shops', label: '店铺管理' },
  { key: 'products', label: 'ASIN 主数据' },
  { key: 'fields', label: '字段设置' },
  { type: 'divider', key: 'd1' },
  {
    key: 'copy-non-abandoned',
    label: `复制非放弃 ASIN（${nonAbandonedVisibleAsins.value.length}）`,
    disabled: !nonAbandonedVisibleAsins.value.length,
  },
  {
    key: 'export-pdf',
    label: exportPdfBusy.value
      ? '导出 PDF 中...'
      : canExportLocalWarehousePdf.value
        ? '导出本地仓库 PDF'
        : `导出本地仓库 PDF（${exportLocalWarehouseDisabledReason.value}）`,
    disabled: !canExportLocalWarehousePdf.value || exportPdfBusy.value,
  },
])
const shopMdNameByName = computed(() => {
  const map = new Map()
  for (const shop of shops.value) {
    const mdName = String(shop?.mdExportName || '').trim()
    map.set(shop.name, mdName || shop.name)
  }
  return map
})

/* ================= 展开行 ================= */
function rowTrendSeries(row) {
  return buildSeries(trendWeeks.value, rowShopName(row), String(row?.asin || '').trim())
}

function isDetailTabDisabled(row, tab) {
  return tab === 'plan' && !rowSuggested(row)?.batches
}

/** 当前 Tab 在这一行不可用时（没有补货计划）退回库存详情 */
function rowDetailTab(row) {
  return isDetailTabDisabled(row, detailTab.value) ? 'inventory' : detailTab.value
}

/* ================= 加载 ================= */
async function loadShops() {
  const r = await fetch('/api/shops', { cache: 'no-store' })
  shops.value = r.ok ? await r.json() : []
  // 记住的店铺已被删除 / 改名：退回全部，不然表是空的、胶囊还显示「全部」
  if (r.ok && shopFilter.value !== '__all__' && !shops.value.some((s) => s.name === shopFilter.value)) {
    shopFilter.value = '__all__'
  }
}

async function loadProducts() {
  const r = await fetch('/api/products', { cache: 'no-store' })
  products.value = r.ok ? await r.json() : []
}

async function loadWeeks() {
  const r = await fetch('/api/weeks', { cache: 'no-store' })
  weeks.value = r.ok ? await r.json() : []
}

/** 拿不到每日快照不影响其它数据，顶栏显示「没有每日数据」即可 */
async function loadDailyMeta() {
  try {
    const r = await fetch('/api/daily-meta', { cache: 'no-store' })
    dailyMeta.value = r.ok ? await r.json() : null
  } catch {
    dailyMeta.value = null
  }
}

/** 逐日数据只给 ROI 列用，拿不到时 ROI 显示 — */
async function loadDailyFacts() {
  try {
    const r = await fetch('/api/daily-facts', { cache: 'no-store' })
    dailyFacts.value = r.ok ? await r.json() : null
  } catch {
    dailyFacts.value = null
  }
}

async function loadRestockConfig() {
  const [r, basis] = await Promise.all([
    fetch('/api/restock-config', { cache: 'no-store' }),
    fetch('/api/restock-basis', { cache: 'no-store' }),
  ])
  restockConfig.value = r.ok ? await r.json() : {}
  restockBasis.value = basis.ok ? (await basis.json())?.basis || {} : {}
}


async function loadCurrentWeek() {
  if (!currentWeekId.value) {
    currentWeek.value = null
    return
  }
  const r = await fetch(`/api/weeks/${encodeURIComponent(currentWeekId.value)}`, {
    cache: 'no-store',
  })
  if (r.ok) {
    currentWeek.value = await r.json()
    if (!currentWeek.value.notes || typeof currentWeek.value.notes !== 'object') {
      currentWeek.value.notes = {}
    }
    mergeCustomCols(currentWeek.value.columns)
    seedTrendWeek(currentWeekId.value, currentWeek.value)
  } else {
    currentWeek.value = null
  }
}

/** 整页只看最新一周（weeks.json 按时间倒序，第一条即最新） */
async function loadLatestWeek() {
  currentWeekId.value = weeks.value[0]?.id || ''
  await loadCurrentWeek()
}

async function bootstrap() {
  loading.value = true
  loadError.value = ''
  try {
    status.value = '正在加载...'
    await Promise.all([loadShops(), loadProducts(), loadWeeks(), loadRestockConfig(), loadDailyMeta(), loadDailyFacts()])
    await loadLatestWeek()
    loading.value = false
    updateStatus()
  } catch (e) {
    loading.value = false
    loadError.value = e.message || '加载失败'
    status.value = loadError.value
  }
}

function updateStatus() {
  // 加载中别被筛选变化的 watcher 改成「还没有周数据」；加载失败保留错误
  if (loading.value || loadError.value) return
  if (!weeks.value.length) {
    status.value = '还没有周数据（每日 MCP 拉取后自动生成）'
  } else {
    const supplyFilterText =
      supplyFilter.value === '__all__'
        ? '全部'
        : supplyFilter.value === ATTENTION_FILTER
          ? '待处理'
          : [...SUPPLY_STATUSES.map((s) => ({ value: s.id, label: s.label })), ...SUPPLY_EXTRA_OPTIONS].find((o) => o.value === supplyFilter.value)?.label || ''
    const viewText = VIEWS.find((v) => v.id === viewMode.value)?.label || ''
    status.value = `订单 ${allRows.value.length} 行 · 当前 ${filteredRows.value.length} 行 · 店铺 ${shops.value.length} · ASIN ${products.value.length} · 视图 ${viewText} · 补货筛选 ${supplyFilterText}`
  }
}

function showToast(text, type = 'success') {
  toast.value = { show: true, text, type }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.value.show = false
  }, 2400)
}

async function clearCacheOnDevServerRestart() {
  if (!import.meta.env.DEV) return
  try {
    const r = await fetch('/api/dev-session', { cache: 'no-store' })
    if (!r.ok) return
    const data = await r.json()
    const sessionId = String(data?.sessionId || '')
    if (!sessionId) return
    const prev = localStorage.getItem(DEV_SESSION_KEY) || ''
    if (prev === sessionId) return

    const keys = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith('opa:')) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
    localStorage.setItem(DEV_SESSION_KEY, sessionId)
  } catch {
    // ignore cache clear failures in dev
  }
}

/* ================= 列配置持久化 ================= */
function loadStoredConfig() {
  try {
    let raw = localStorage.getItem(COL_CONFIG_KEY)
    let legacy = null
    for (const l of raw ? [] : LEGACY_COL_CONFIGS) {
      raw = localStorage.getItem(l.key)
      if (raw) {
        legacy = l
        break
      }
    }
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    const list = insertRestockSplitCols(arr.filter((x) => x && typeof x.name === 'string'))
    if (!legacy) return list
    const migrated = list.map((c) =>
      legacy.show.includes(c.name) ? { ...c, visible: true } : legacy.hide.includes(c.name) ? { ...c, visible: false } : c,
    )
    if (!migrated.some((c) => c.name === '补货档位')) {
      const at = migrated.findIndex((c) => c.name === '静态补货')
      migrated.splice(at < 0 ? migrated.length : at, 0, { name: '补货档位', visible: true })
    }
    return migrated
  } catch {
    return []
  }
}

/** 2026-12-18 加的节前补货 / 采购金额 / 占款：旧配置里没有就插在「建议补货」后面，默认打开 */
const RESTOCK_SPLIT_COLS = ['节前补货', '采购金额', '占款']
function insertRestockSplitCols(list) {
  const missing = RESTOCK_SPLIT_COLS.filter((name) => !list.some((c) => c.name === name))
  if (!missing.length || !list.length) return list
  const out = list.slice()
  const anchor = out.findIndex((c) => c.name === '建议补货')
  out.splice(anchor < 0 ? out.length : anchor + 1, 0, ...missing.map((name) => ({ name, visible: true })))
  return out
}

function saveCustomCols() {
  try {
    localStorage.setItem(COL_CONFIG_KEY, JSON.stringify(customCols.value))
  } catch {
    /* ignore */
  }
}

/** 当前周可配置的列：周表的列（去掉固定列）+ 扩展列 */
function availableCols(xlsxCols) {
  return [...(xlsxCols || []).filter((h) => h && !FIXED_COLS.includes(h) && !PROFIT_ONLY_COLS.has(h)), ...EXTRA_COL_NAMES]
}

function mergeCustomCols(xlsxCols) {
  customCols.value = mergeColumnConfig(availableCols(xlsxCols), loadStoredConfig(), DEFAULT_VISIBLE_ORDER)
}

/* ================= 交互 ================= */

function moveCol(idx, delta) {
  customCols.value = moveItem(customCols.value, idx, delta)
}
function toggleColVisible(idx) {
  const arr = customCols.value.slice()
  arr[idx] = { ...arr[idx], visible: !arr[idx].visible }
  customCols.value = arr
}
function setAllColsVisible(visible) {
  customCols.value = customCols.value.map((c) => ({ ...c, visible }))
}
function resetColConfig() {
  customCols.value = mergeColumnConfig(availableCols(currentWeek.value?.columns), [], DEFAULT_VISIBLE_ORDER)
}

/* ================= 店铺 CRUD ================= */
const shopForm = ref({ id: '', name: '', country: '', note: '' })
const shopEditingId = ref('')
const shopMessage = ref('')
function resetShopForm() {
  shopForm.value = { id: '', name: '', country: '', note: '' }
  shopEditingId.value = ''
}
function pickShop(shop) {
  shopEditingId.value = shop.id
  shopForm.value = {
    id: shop.id,
    name: shop.name ?? '',
    country: shop.country ?? '',
    note: shop.note ?? '',
  }
}
async function saveShop() {
  const name = shopForm.value.name.trim()
  if (!name) return (shopMessage.value = '店铺名称不能为空')
  const body = {
    name,
    country: shopForm.value.country.trim(),
    note: shopForm.value.note.trim(),
  }
  const oldName = shopEditingId.value ? shops.value.find((s) => s.id === shopEditingId.value)?.name : ''
  try {
    const url = shopEditingId.value
      ? `/api/shops/${encodeURIComponent(shopEditingId.value)}`
      : '/api/shops'
    const r = await fetch(url, {
      method: shopEditingId.value ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      throw new Error(err.error || '保存失败')
    }
    // 改的是正在筛选的店铺：筛选跟着改名
    if (oldName && oldName !== name && shopFilter.value === oldName) shopFilter.value = name
    await loadShops()
    resetShopForm()
    shopMessage.value = '已保存'
  } catch (e) {
    shopMessage.value = e.message
  }
}
async function deleteShop(shop) {
  if (!confirm(`确定删除店铺「${shop.name}」？`)) return
  const r = await fetch(`/api/shops/${encodeURIComponent(shop.id)}`, { method: 'DELETE' })
  if (r.ok) {
    await loadShops()
    if (shopFilter.value === shop.name) shopFilter.value = '__all__'
  }
}

/* ================= 产品(ASIN) CRUD ================= */
const productSearch = ref('')
const productForm = ref({
  asin: '',
  parentAsin: '',
  name: '',
  productTitle: '',
  shopId: '',
})
const productEditing = ref(false)
const productMessage = ref('')

const shopNameById = computed(() => new Map(shops.value.map((s) => [s.id, s.name])))

const filteredProducts = computed(() => {
  const q = productSearch.value.trim().toLowerCase()
  if (!q) return products.value
  return products.value.filter((p) =>
    [p.asin, p.name, p.parentAsin, shopNameById.value.get(p.shopId)].some((v) =>
      (v || '').toString().toLowerCase().includes(q),
    ),
  )
})

function resetProductForm() {
  productForm.value = {
    asin: '',
    parentAsin: '',
    name: '',
    productTitle: '',
    shopId: shops.value[0]?.id || '',
  }
  productEditing.value = false
}
function pickProduct(p) {
  productForm.value = {
    asin: p.asin,
    parentAsin: p.parentAsin || '',
    name: p.name || '',
    productTitle: p.productTitle || '',
    shopId: p.shopId || '',
  }
  productEditing.value = true
}
async function saveProduct() {
  const asin = productForm.value.asin.trim()
  if (!asin) return (productMessage.value = 'ASIN 不能为空')
  if (!productForm.value.shopId) return (productMessage.value = '请选择店铺')
  try {
    const url = productEditing.value
      ? `/api/products/${encodeURIComponent(asin)}`
      : '/api/products'
    const r = await fetch(url, {
      method: productEditing.value ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        asin,
        parentAsin: productForm.value.parentAsin.trim(),
        name: productForm.value.name.trim(),
        productTitle: productForm.value.productTitle.trim(),
        shopId: productForm.value.shopId,
      }),
    })
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      throw new Error(err.error || '保存失败')
    }
    await loadProducts()
    productMessage.value = '已保存'
  } catch (e) {
    productMessage.value = e.message
  }
}
async function deleteProduct(p) {
  if (!confirm(`确定删除 ASIN「${p.asin}」的主数据？`)) return
  const r = await fetch(`/api/products/${encodeURIComponent(p.asin)}`, { method: 'DELETE' })
  if (r.ok) {
    await loadProducts()
    if (productForm.value.asin === p.asin) resetProductForm()
  }
}

/** 内联编辑：直接改 products.json 的指定 ASIN 的某个字段 */
async function patchProduct(asin, patch, options = {}) {
  if (!asin) return
  const preferredShopId = String(options?.shopId || '').trim()
  const targets = buildProductPatchTargets(products.value, asin, patch, preferredShopId)

  // 乐观更新：先改本地
  const findIdx = (t, shopId) =>
    products.value.findIndex((p) => p.asin === t.asin && (!shopId || String(p.shopId || '').trim() === shopId))
  const backups = []
  for (const t of targets) {
    const idx = findIdx(t, t.shopId)
    if (idx < 0) continue
    const p = products.value[idx]
    const before = Object.fromEntries(Object.keys(t.patch).map((k) => [k, p[k]]))
    backups.push({ t, shopId: String(p.shopId || '').trim(), before })
    products.value[idx] = { ...p, ...t.patch }
  }
  if (!backups.length) return false

  try {
    await Promise.all(
      targets.map((t) =>
        fetch(`/api/products/${encodeURIComponent(t.asin)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(t.shopId ? { ...t.patch, shopId: t.shopId } : t.patch),
        }).then((r) => {
          if (!r.ok) throw new Error(`save failed: ${t.asin}`)
        }),
      ),
    )
    return true
  } catch (e) {
    // 回滚：重新按店铺 + ASIN 找（期间可能重新加载过列表），只还原这次改的字段，且只还原还是这次值的字段
    for (const b of backups) {
      const idx = findIdx(b.t, b.shopId)
      if (idx < 0) continue
      const cur = products.value[idx]
      const restore = Object.fromEntries(Object.entries(b.before).filter(([k]) => cur[k] === b.t.patch[k]))
      products.value[idx] = { ...cur, ...restore }
    }
    if (!options.quiet) alert('保存失败：' + (e.message || e))
    return false
  }
}

function commitEditableNumber(row, key, value) {
  if (!row || !key) return
  const raw = value && typeof value === 'object' && 'target' in value
    ? value.target?.value
    : value
  const text = raw == null ? '' : String(raw).trim()
  const emptyValue = key === 'restockCycle' ? '' : 0
  const nextValue = text === '' ? emptyValue : Number(text)
  if (text !== '' && !Number.isFinite(nextValue)) return
  patchProduct(row.asin, { [key]: nextValue }, { shopId: rowShopId(row) })
}

function commitEditableText(row, key, value) {
  if (!row || !key) return
  const raw = value && typeof value === 'object' && 'target' in value
    ? value.target?.value
    : value
  const nextValue = raw == null ? '' : String(raw).trim()
  const currentValue = String(rowProduct(row)?.[key] ?? '').trim()
  if (nextValue === currentValue) return
  patchProduct(row.asin, { [key]: nextValue }, { shopId: rowShopId(row) })
}

function setPackingMode(row, value) {
  if (!row) return
  const nextValue = value === 'full' ? 'full' : 'mixed'
  if (rowPackingMode(row) === nextValue) return
  patchProduct(row.asin, { packingMode: nextValue }, { shopId: rowShopId(row) })
}

async function applyBatchCategoryChange() {
  const targetCategory = String(batchCategoryValue.value || '').trim()
  if (!targetCategory) {
    showToast('请先选择目标分类', 'warn')
    return
  }
  const selected = Array.from(selectedAsins.value)
  if (!selected.length) {
    showToast('请先勾选要批量修改的 ASIN', 'warn')
    return
  }

  const targets = selected.filter((asin) => {
    const current = String(productMap.value.get(asin)?.category || '正常').trim()
    return current !== targetCategory
  })
  if (!targets.length) {
    showToast('勾选项分类已是目标值，无需修改', 'warn')
    return
  }

  batchCategoryBusy.value = true
  try {
    const failed = []
    for (const asin of targets) {
      if (!(await patchProduct(asin, { category: targetCategory }, { quiet: true }))) failed.push(asin)
    }
    if (failed.length) {
      // 失败的留着勾选，方便重试
      showToast(`成功 ${targets.length - failed.length} 个，失败 ${failed.length} 个：${failed.join('、')}`, 'error')
      selectedAsins.value = new Set(failed)
    } else {
      showToast(`已批量修改 ${targets.length} 个 ASIN 的分类`, 'success')
      selectedAsins.value = new Set()
    }
  } finally {
    batchCategoryBusy.value = false
  }
}

/** 浮动操作条：选一个分类直接批量修改（会联动子体，先确认） */
async function applyBatchCategory(category) {
  if (!confirm(`把勾选的 ${selectedAsinCount.value} 个 ASIN 改为「${category}」？`)) return
  batchCategoryValue.value = category
  await applyBatchCategoryChange()
  batchCategoryValue.value = ''
}

async function copySelectedAsins() {
  const asins = Array.from(selectedAsins.value)
  try {
    await writeClipboard(asins.join('\n'))
    showToast(`已复制 ${asins.length} 个 ASIN`)
  } catch {
    showToast('复制失败，请手动复制', 'error')
  }
}

/** 顶部「更多」菜单 */
function onMoreCommand(command) {
  if (command === 'shops') showShopPanel.value = true
  else if (command === 'products') showProductPanel.value = true
  else if (command === 'fields') showFieldPanel.value = true
  else if (command === 'copy-non-abandoned') copyNonAbandonedAsins()
  else if (command === 'export-pdf') exportLocalWarehousePdf()
}

async function markOrderedArrived(row) {
  const asin = String(row?.asin || '').trim()
  if (!asin) return
  const product = rowProduct(row)
  const localWarehouse = toNum(product?.localWarehouse)
  const orderedQty = toNum(product?.orderedQty)
  if (!Number.isFinite(orderedQty) || orderedQty <= 0) return

  await patchProduct(asin, {
    localWarehouse: (Number.isFinite(localWarehouse) ? localWarehouse : 0) + orderedQty,
    orderedQty: 0,
  }, { shopId: rowShopId(row) })
}

async function markLocalShipped(row) {
  const asin = String(row?.asin || '').trim()
  if (!asin) return
  const product = rowProduct(row)
  const localWarehouse = toNum(product?.localWarehouse)
  if (!Number.isFinite(localWarehouse) || localWarehouse <= 0) return

  await patchProduct(asin, {
    localWarehouse: 0,
  }, { shopId: rowShopId(row) })
}

/* ================= 副作用 ================= */
watch(customCols, saveCustomCols, { deep: true })
watch(shopFilter, (v) => {
  try {
    localStorage.setItem(SHOP_FILTER_KEY, v)
  } catch {
    /* ignore */
  }
  updateStatus()
})
// 补货筛选只是临时看一眼，不跨次记忆（店铺是工作上下文，仍然记住）
watch(supplyFilter, () => updateStatus())
watch(viewMode, (v) => {
  writeStored(VIEW_KEY, v)
  updateStatus()
})
watch(detailTab, (tab) => {
  if (tab === 'trend' || tab === 'profit') ensureTrendWeeks()
})

watch(visibleAsinList, (list) => {
  const allowed = new Set(list)
  const next = new Set()
  for (const asin of selectedAsins.value) {
    if (allowed.has(asin)) next.add(asin)
  }
  if (next.size !== selectedAsins.value.size) {
    selectedAsins.value = next
  }
})

onMounted(async () => {
  updateCompact13Mode()
  window.addEventListener('resize', updateCompact13Mode)
  await clearCacheOnDevServerRestart()
  try {
    const v = localStorage.getItem(SHOP_FILTER_KEY)
    if (v) shopFilter.value = v
    localStorage.removeItem(LEGACY_SUPPLY_FILTER_KEY)
  } catch {
    /* ignore */
  }
  bootstrap()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateCompact13Mode)
  for (const t of copyResetTimers.values()) clearTimeout(t)
  copyResetTimers.clear()
})
</script>

<template>
  <NConfigProvider :theme="darkTheme" :theme-overrides="naiveThemeOverrides" :locale="zhCN" :date-locale="dateZhCN">
  <div class="app" :class="{ 'compact-13': compact13Mode }">
    <div
      v-if="tierTip"
      class="tier-tip"
      :class="{ below: tierTip.below, 'no-arrow': !tierTip.arrow, measuring: tierTip.measuring }"
      role="tooltip"
      ref="tierTipEl"
      :style="{ left: `${tierTip.x}px`, top: `${tierTip.top}px`, '--arrow-x': `calc(50% + ${tierTip.anchorX - tierTip.x}px)` }"
    >
      <div v-for="(line, i) in tierTip.lines" :key="i" class="tier-tip-line">{{ line }}</div>
    </div>
    <div
      v-if="noteTip"
      ref="noteTipEl"
      class="note-tooltip-bubble"
      :class="{ below: !noteTip.above }"
      role="tooltip"
      :style="{ right: `${noteTip.right}px`, top: `${noteTip.top}px`, visibility: noteTip.ready ? 'visible' : 'hidden' }"
    >{{ noteTip.text }}</div>
    <div v-if="toast.show" class="toast" :class="`toast-${toast.type}`">
      <span class="toast-icon" aria-hidden="true">{{ toast.type === 'success' ? '✓' : '!' }}</span>
      <span>{{ toast.text }}</span>
    </div>
    <header class="topbar">
      <div class="brand">
        <span class="title-badge">OPA</span>
        <strong>ASIN 工作台</strong>
      </div>
      <NTag
        round
        :bordered="false"
        :type="dailyStale ? 'warning' : 'info'"
        size="medium"
        class="latest-week-tag daily-tag"
        :class="{ stale: dailyStale }"
        :title="dailyMeta ? `${dailyMeta.pulledOn} 从 MCP 拉取，${dailyMeta.count} 个 ASIN；规则见 README「每日 MCP 数据」` : '还没有每日 MCP 数据，见 README「每日 MCP 数据」'"
      >
        {{ dailyMeta ? `销量/库存截止至 ${fmtMd(addDays(dailyMeta.salesThrough, 1))} 00:00` : '没有每日数据' }}
      </NTag>
      <NRadioGroup v-model:value="viewMode" class="view-switch" size="medium">
        <NRadioButton v-for="v in VIEWS" :key="v.id" :value="v.id">{{ v.label }}</NRadioButton>
      </NRadioGroup>
      <div v-if="healthItems.length" class="topbar-kpis" role="status" aria-label="经营指标">
        <span
          v-for="h in healthItems"
          :key="h.id"
          class="topbar-kpi"
          :class="[h.tone ? `kpi-${h.tone}` : '', { 'kpi-action': h.action }]"
          tabindex="0"
          :role="h.action ? 'button' : undefined"
          :aria-label="h.tip.join('；')"
          @mouseenter="showTierTip($event, h.tip)"
          @mouseleave="hideTierTip"
          @focus="showTierTip($event, h.tip)"
          @blur="hideTierTip"
          @click="onKpiClick(h)"
          @keydown.enter="onKpiClick(h)"
        >
          <span class="topbar-kpi-label">{{ h.label }}</span>
          <strong class="topbar-kpi-value">{{ h.value }}</strong>
          <small v-if="h.sub" class="topbar-kpi-sub">{{ h.sub }}</small>
        </span>
      </div>
      <NInput v-model:value="asinSearch" class="top-search" placeholder="搜索 ASIN / FNSKU / 品名，多个用空格分开" clearable />
      <NDropdown trigger="click" :options="moreMenuOptions" @select="onMoreCommand">
        <NButton secondary>⋯ 更多</NButton>
      </NDropdown>
    </header>

    <div class="filter-row">
      <span class="result-count"><strong>{{ groupCount }}</strong> 个父组 · <strong>{{ asinCount }}</strong> 个 ASIN</span>
      <NButton size="small" secondary @click="showFieldPanel = true">字段设置</NButton>
      <NButton v-if="multiGroupKeys.length" size="small" secondary class="toggle-all-groups" @click="toggleAllGroups">
        <span class="toggle-all-icon" :class="{ open: !allGroupsCollapsed }" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="12" height="12"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </span>
        {{ allGroupsCollapsed ? '展开全部变体' : '折叠全部变体' }}
      </NButton>
      <div v-if="tierButtons.length" class="tier-filter" role="group" aria-label="按补货档位筛选">
        <button
          v-for="t in tierButtons"
          :key="t.id"
          type="button"
          class="tier-filter-btn"
          :class="{ on: tierFilter === t.id }"
          :aria-pressed="tierFilter === t.id"
          @mouseenter="showTierTip($event, [tierSummary(t.id)])"
          @mouseleave="hideTierTip"
          @focus="showTierTip($event, [tierSummary(t.id)])"
          @blur="hideTierTip"
          @click="tierFilter = tierFilter === t.id ? '__all__' : t.id"
        >
          <span class="tier-chip" :class="`tier-${t.id}`">{{ t.label }}</span>
          <strong>{{ t.count }}</strong>
        </button>
      </div>
      <span class="topbar-spacer" />
      <button v-if="hasActiveFilters" type="button" class="filter-reset" @click="resetFilters">重置</button>
      <FilterChip v-model="shopFilter" label="店铺" :options="shopOptions" />
      <FilterChip v-model="supplyFilter" label="补货" :options="supplyOptions" />
    </div>

    <div v-if="hiddenAttention.total" class="attention-bar" role="status">
      <span class="attention-bar-icon" aria-hidden="true">!</span>
      <span class="attention-bar-text">
        筛选外还有 <strong>{{ hiddenAttention.total }}</strong> 个父体要处理{{ shopFilter !== '__all__' ? `（${shopFilter}）` : '' }}：
        <template v-for="(k, i) in hiddenAttention.kinds" :key="k.id">{{ i ? ' · ' : '' }}{{ k.label }} {{ k.count }}</template>
      </span>
      <span class="attention-bar-actions">
        <button v-for="v in hiddenAttention.views" :key="v.id" type="button" class="attention-bar-btn" @click="showAttention(v.id)">
          查看{{ v.label }} {{ v.count }} →
        </button>
      </span>
    </div>

    <div class="table-wrap">
      <div v-if="!currentWeek || !allTableRows.length" class="empty">
        {{
          loading
            ? '正在加载…'
            : loadError
              ? `加载失败：${loadError}，请刷新重试`
              : !weeks.length
                ? '还没有周数据（每日 MCP 拉取后自动生成）'
                : !currentWeek
                  ? '最新一周数据读取失败，请刷新重试'
                  : '当前筛选条件下没有数据'
        }}
      </div>
      <NTable v-else :bordered="false" :single-line="false" class="main-table" :class="{ 'fit-table': !hasExtraCols, 'has-extra-cols': hasExtraCols }">
        <colgroup>
          <col class="cg-select" />
          <col class="cg-product" />
          <col v-for="col in compactCols" :key="'cg-' + col.id" :class="col.colClass" />
        </colgroup>
        <thead>
          <tr class="group-row">
            <th colspan="2" class="group-head-fixed"></th>
            <th
              v-for="g in headerGroups"
              :key="g.first"
              :colspan="g.span"
              class="group-head"
              :class="{ 'group-start': g.name }"
            >
              {{ g.name }}
            </th>
          </tr>
          <tr class="col-row">
            <th class="select-col">
              <input
                type="checkbox"
                :checked="isAllVisibleAsinsSelected"
                :disabled="!visibleAsinList.length"
                @change="toggleSelectAllVisible($event.target.checked)"
              />
            </th>
            <th
              class="fix-left fix-last col-product-cell"
              data-label="产品"
              :data-cols="showCategoryInProduct ? '产品,ASIN,产品分类' : '产品,ASIN'"
            >
              产品
            </th>
            <th
              v-for="col in compactCols"
              :key="col.id"
              :class="[
                col.colClass,
                {
                  num: isCompactNumeric(col),
                  'group-start': groupStartCols.has(col.id),
                  'win-yesterday': col.window === '昨日',
                },
              ]"
              :title="compactHeaderTitle(col)"
              :data-label="col.dataLabel"
              :data-cols="col.sourceCols.map(displayColName).join(',') || null"
            >
              <template v-if="col.id === 'metric-profit'">
                <span class="profit-head">预估商品利润 <span>利润率</span></span>
                <span class="th-sub profit-legend">✓ 大于 18%</span>
              </template>
              <template v-else-if="col.kind === 'window-extra'">
                <span class="th-sub">{{ col.headerLines[0] }}</span>
                <span class="win-extra-head">
                  <span class="win-extra-win-pad" />
                  <span v-for="p in col.parts" :key="p.id" class="win-extra-cell">{{ p.label }}</span>
                </span>
              </template>
              <template v-else-if="col.headerLines && col.headerLines[1]">
                <span class="th-sub">{{ col.headerLines[0] }}</span>
                <span class="th-main">{{ col.headerLines[1] }}</span>
              </template>
              <template v-else>
                {{ compactHeaderParts(col)[0] }}<wbr />{{ compactHeaderParts(col)[1] }}
              </template>
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="item in displayRows" :key="item.row.asin || item.row._rowIndex">
            <tr
              v-if="item.isSummary"
              class="parent-summary-row"
              :class="{ 'is-collapsed': isGroupCollapsed(item.groupKey) }"
              @click="onSummaryRowClick(item.groupKey, $event)"
            >
              <td class="select-col">
                <div class="select-cell">
                  <input
                    type="checkbox"
                    :title="`勾选这个父体下的 ${item.groupSize} 个变体`"
                    :checked="groupSelectState(item.memberRows) === 'all'"
                    :indeterminate.prop="groupSelectState(item.memberRows) === 'some'"
                    @change="toggleGroupSelected(item.memberRows, $event.target.checked)"
                  />
                </div>
              </td>
              <td class="fix-left fix-last cell-name col-product-cell">
                <div class="parent-summary-head">
                  <button
                    type="button"
                    class="group-chevron"
                    :class="{ open: !isGroupCollapsed(item.groupKey) }"
                    :aria-expanded="!isGroupCollapsed(item.groupKey)"
                    :title="isGroupCollapsed(item.groupKey) ? `展开 ${item.groupSize} 个变体` : `折叠 ${item.groupSize} 个变体`"
                    @click.stop="toggleGroup(item.groupKey)"
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
                  </button>
                  <div class="parent-summary-label" :title="parentSummaryTitle(item.row)">
                    <div class="parent-summary-line">
                      <span class="parent-summary-tag">父体合计</span>
                      <a class="parent-summary-asin" :href="`https://www.amazon.com/dp/${item.row._parent.key}`" target="_blank" rel="noopener">{{ item.row._parent.key }}</a>
                    </div>
                    <span class="parent-summary-sub">
                      {{ item.row._parent.variants.length }} 个变体<template v-if="item.row._parent.variants.some((m) => m.product.category === '放弃')"> · 含放弃 {{ item.row._parent.variants.filter((m) => m.product.category === '放弃').length }} 个</template><template v-if="isGroupCollapsed(item.groupKey)"> · 已折叠</template>
                    </span>
                    <div v-if="isGroupCollapsed(item.groupKey)" class="parent-summary-thumbs">
                      <template v-for="r in item.memberRows.slice(0, 5)" :key="r.asin">
                        <img v-if="amazonMainImageUrl(r)" :src="amazonMainImageUrl(r)" :alt="r.asin" :title="`${displayProductName(r) || ''} ${r.asin}`" loading="lazy" />
                        <span v-else class="thumb-empty" :title="r.asin">—</span>
                      </template>
                      <span v-if="item.memberRows.length > 5" class="thumb-more">+{{ item.memberRows.length - 5 }}</span>
                    </div>
                  </div>
                </div>
              </td>
              <td
                v-for="col in compactCols"
                :key="col.id + '-sum-' + item.row._parent.key"
                :class="[
                  col.colClass,
                  {
                    num: isCompactNumeric(col),
                    'cell-stacked': col.kind === 'window-axis' || col.kind === 'windowed' || col.kind === 'window-extra',
                    'group-start': groupStartCols.has(col.id),
                  },
                ]"
              >
                <div v-if="col.kind === 'window-axis'" class="win-stack win-axis" :style="{ '--win-rows': activeWindows.length }">
                  <div v-for="w in activeWindows" :key="w" class="win-line win-axis-label" :class="winLineClass(w)">{{ w }}</div>
                </div>
                <ProductProfitStack v-else-if="col.id === 'metric-profit'" :lines="productProfitLines(item.row, col)" />
                <div v-else-if="col.kind === 'windowed'" class="win-stack" :style="{ '--win-rows': activeWindows.length }">
                  <div v-for="w in activeWindows" :key="w" class="win-line" :class="winLineClass(w)" :title="windowSlotTitle(col, w)">
                    <span v-if="windowCell(item.row, col.slots[w])" :class="windowCell(item.row, col.slots[w]).cls">{{ windowCell(item.row, col.slots[w]).text }}</span>
                  </div>
                </div>
                <div v-else-if="col.kind === 'window-extra'" class="win-stack win-extra-stack" :style="{ '--win-rows': activeWindows.length }">
                  <div v-for="w in activeWindows" :key="w" class="win-line win-extra-line" :class="winLineClass(w)">
                    <template v-if="windowExtraHasSlot(col, w)">
                      <span class="win-extra-win">{{ WINDOW_EXTRA_TAGS[w] }}</span>
                      <span v-for="cell in windowExtraCells(item.row, col, w)" :key="cell.part" class="win-extra-cell" :class="cell.cls">{{ cell.text }}</span>
                    </template>
                  </div>
                </div>
                <template v-else-if="col.kind === 'tier-combo'">
                  <div class="tier-combo-cell">
                  <span
                    v-if="col.hasTier && rowTier(item.row).id"
                    class="tier-cell"
                    tabindex="0"
                    @mouseenter="showTierTip($event, rowTierTip(item.row))"
                    @mouseleave="hideTierTip"
                    @focus="showTierTip($event, rowTierTip(item.row))"
                    @blur="hideTierTip"
                  >
                    <span class="tier-chip" :class="`tier-${rowTier(item.row).id}`">{{ rowTier(item.row).label }}</span>
                  </span>
                  <span v-else-if="col.hasTier" class="v-dim" :title="rowTierTip(item.row)[0] || ''">—</span>
                  <small v-if="col.hasTier && tierRateText(item.row)" class="tier-line" :class="tierRateTone(item.row)">利润率 {{ tierRateText(item.row) }}</small>
                  <small v-if="col.hasTier && rowTier(item.row).partial" class="tier-line tier-line-warn">缺成本，偏高</small>
                  <small v-if="col.hasCapital && capitalText(item.row)" class="tier-line" :class="{ 'v-bad': capitalAlert(item.row) }" :title="capitalTitle(item.row)">占款 {{ capitalShort(item.row) }}</small>
                </div>
                </template>
                <template v-else-if="col.kind === 'plan-combo'">
                  <div class="plan-combo-cell">
                    <div
                      v-if="conclusionView(item.row, col) || (col.hasAmount && splitAmountText(item.row))"
                      class="conclusion-cell"
                      tabindex="0"
                      @mouseenter="showTierTip($event, conclusionTip(item.row, col))"
                      @mouseleave="hideTierTip"
                      @focus="showTierTip($event, conclusionTip(item.row, col))"
                      @blur="hideTierTip"
                    >
                      <span v-for="(line, i) in conclusionView(item.row, col)?.lines || []" :key="i" class="conclusion-line" :class="`c-${line.tone}`">{{ line.text }}</span>
                      <span v-if="col.hasAmount && splitAmountText(item.row)" class="conclusion-line c-muted">约 {{ splitAmountText(item.row) }}</span>
                    </div>
                  </div>
                </template>
              </td>
            </tr>
            <tr
              v-else
              :class="[
                item.isGroupHead ? 'parent-row' : 'child-row',
                item.underSummary ? 'variant-row' : '',
                item.isLastVariant ? 'variant-last' : '',
                isInventoryRowExpanded(item.row.asin) ? 'row-inventory-open' : '',
                isAbandoned(item.row) ? 'row-abandoned' : '',
                filterMissRows.has(item.row) ? 'row-filter-miss' : '',
                hasRestockNeed(item.row) ? 'row-need-restock' : '',
                isAsinSelected(item.row.asin) ? 'row-selected' : '',
              ]"
              :data-variant-of="item.underSummary || item.foldable ? item.groupKey : null"
              @click="onRowClick(item.row.asin, $event)"
            >
              <td class="select-col">
                <div class="select-cell">
                  <input
                    type="checkbox"
                    :checked="isAsinSelected(item.row.asin)"
                    @change="toggleAsinSelected(item.row.asin, $event.target.checked)"
                  />
                  <span
                    class="row-expand-caret"
                    :class="{ open: isInventoryRowExpanded(item.row.asin) }"
                    aria-hidden="true"
                  >▸</span>
                </div>
                <button
                  v-if="item.isGroupHead && item.groupSize > 1 && !item.underSummary"
                  type="button"
                  class="group-chevron group-chevron-sm"
                  :class="{ open: !isGroupCollapsed(item.groupKey) }"
                  :aria-expanded="!isGroupCollapsed(item.groupKey)"
                  :title="isGroupCollapsed(item.groupKey) ? `展开 ${item.groupSize} 个变体` : `折叠 ${item.groupSize} 个变体`"
                  @click.stop="toggleGroup(item.groupKey)"
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
                </button>
              </td>
              <td class="fix-left fix-last cell-name cell-edit col-product-cell">
                <div class="product-cell">
                  <button
                    v-if="amazonMainImageUrl(item.row)"
                    class="name-image-btn"
                    type="button"
                    @click="openImagePreview(item.row, 0)"
                  >
                    <img
                      :src="amazonMainImageUrl(item.row)"
                      :alt="displayProductName(item.row) || asinValue(item.row)"
                      class="name-image-thumb"
                      loading="lazy"
                    />
                  </button>
                  <div v-else class="name-image-placeholder">—</div>
                  <div class="name-cell-stack">
                    <div class="name-head-row">
                      <input
                        class="cell-input cell-input-name"
                        type="text"
                        :value="rowProduct(item.row)?.name ?? ''"
                        :title="rowProduct(item.row)?.name ?? ''"
                        @change="commitEditableText(item.row, 'name', $event)"
                        @blur="commitEditableText(item.row, 'name', $event)"
                      />
                      <NSelect
                        v-if="showCategoryInProduct"
                        :class="['cell-cat-select', 'cat-' + (rowProduct(item.row)?.category || '正常')]"
                        size="tiny"
                        :consistent-menu-width="false"
                        :options="categorySelectOptions"
                        :value="rowProduct(item.row)?.category || '正常'"
                        @update:value="patchProduct(item.row.asin, { category: $event }, { shopId: rowShopId(item.row) })"
                      />
                    </div>
                    <div class="title-tooltip-wrap name-title-subrow">
                      <input
                        class="cell-input cell-input-title"
                        type="text"
                        :value="displayProductTitle(item.row)"
                        :title="displayProductTitle(item.row)"
                        placeholder="产品标题"
                        @change="commitEditableText(item.row, 'productTitle', $event)"
                        @blur="commitEditableText(item.row, 'productTitle', $event)"
                      />
                    </div>
                    <div v-if="asinValue(item.row)" class="asin-inline-row">
                      <span v-if="isFocus(item.row)" class="focus-star" title="重点关注（src/data/focusProducts.json）">★</span>
                      <a
                        v-if="asinUrl(item.row)"
                        class="asin-link"
                        :href="asinUrl(item.row)"
                        target="_blank"
                        rel="noopener noreferrer"
                      >{{ asinValue(item.row) }}</a>
                      <span class="shop-code">{{ shopCodeOf(rowShopName(item.row)) }}</span>
                      <span class="asin-actions">
                        <button
                          class="asin-action-btn"
                          :class="{ copied: isAsinCopied(item.row) }"
                          type="button"
                          @click="copyAsin(item.row)"
                        >{{ isAsinCopied(item.row) ? '✓ 已复制' : '复制' }}</button>
                        <a
                          v-if="orderUrl(item.row)"
                          class="asin-action-btn order"
                          :href="orderUrl(item.row)"
                          target="_blank"
                          rel="noopener noreferrer"
                        >去下单</a>
                        <span v-else class="asin-action-btn disabled" title="产品数据里没有后台 listingUuid">去下单</span>
                      </span>
                    </div>
                  </div>
                </div>
              </td>
              <td
                v-for="col in compactCols"
                :key="col.id + '-' + (item.row.asin || item.row._rowIndex)"
                :class="[
                  col.colClass,
                  {
                    num: isCompactNumeric(col),
                    'cell-stacked': col.kind === 'window-axis' || col.kind === 'windowed' || col.kind === 'window-extra',
                    'cell-edit': col.kind === 'single' && isEditableCol(col.name),
                    'group-start': groupStartCols.has(col.id),
                  },
                ]"
              >
                <template v-if="col.kind === 'window-axis'">
                  <div class="win-stack win-axis" :style="{ '--win-rows': activeWindows.length }">
                    <div
                      v-for="w in activeWindows"
                      :key="w"
                      class="win-line win-axis-label"
                      :class="winLineClass(w)"
                      :title="windowRangeText(w)"
                    >{{ w }}</div>
                  </div>
                </template>
                <ProductProfitStack v-else-if="col.id === 'metric-profit'" :lines="productProfitLines(item.row, col)" />
                <template v-else-if="col.kind === 'windowed'">
                  <div class="win-stack" :style="{ '--win-rows': activeWindows.length }">
                    <div
                      v-for="w in activeWindows"
                      :key="w"
                      class="win-line"
                      :class="winLineClass(w)"
                      :title="windowSlotTitle(col, w)"
                    >
                      <span v-if="windowCell(item.row, col.slots[w])" :class="windowCell(item.row, col.slots[w]).cls">{{ windowCell(item.row, col.slots[w]).text }}</span>
                    </div>
                  </div>
                </template>
                <template v-else-if="col.kind === 'window-extra'">
                  <div class="win-stack win-extra-stack" :style="{ '--win-rows': activeWindows.length }">
                    <div
                      v-for="w in activeWindows"
                      :key="w"
                      class="win-line win-extra-line"
                      :class="winLineClass(w)"
                      :title="windowExtraTitle(col, w)"
                    >
                      <template v-if="windowExtraHasSlot(col, w)">
                        <span class="win-extra-win">{{ WINDOW_EXTRA_TAGS[w] }}</span>
                        <span v-for="cell in windowExtraCells(item.row, col, w)" :key="cell.part" class="win-extra-cell" :class="cell.cls">{{ cell.text }}</span>
                      </template>
                    </div>
                  </div>
                </template>
                <template v-else-if="col.kind === 'plan-combo'">
                  <div class="plan-combo-cell">
                    <button
                      v-if="(col.hasSuggested || col.hasSplit) && conclusionView(item.row, col)"
                      type="button"
                      class="suggest-cell conclusion-cell"
                      :class="[`tone-${conclusionView(item.row, col).tone}`, suggestedConflictTone(item.row) ? `tier-conflict-${suggestedConflictTone(item.row)}` : '']"
                      @mouseenter="showTierTip($event, conclusionTip(item.row, col))"
                      @mouseleave="hideTierTip"
                      @focus="showTierTip($event, conclusionTip(item.row, col))"
                      @blur="hideTierTip"
                      @click="hideTierTip(); toggleInventoryRow(item.row.asin, 'plan')"
                    >
                      <span v-if="conclusionView(item.row, col).head" class="suggest-head">
                        <i v-if="conclusionView(item.row, col).blackout" class="restock-flag">春节前末班</i>
                        <span class="suggest-label">{{ conclusionView(item.row, col).head.label }}</span>
                        <strong v-if="conclusionView(item.row, col).head.qty">{{ conclusionView(item.row, col).head.qty }}</strong>
                      </span>
                      <small v-if="conclusionView(item.row, col).head?.boxes" class="conclusion-boxes">{{ conclusionView(item.row, col).head.boxes }}</small>
                      <span v-for="(line, i) in conclusionView(item.row, col).lines" :key="i" class="conclusion-line" :class="`c-${line.tone}`">{{ line.text }}</span>
                      <span v-if="col.hasAmount && splitAmountText(item.row)" class="conclusion-line c-muted">约 {{ splitAmountText(item.row) }}</span>
                    </button>
                    <template v-if="col.hasProgress">
                      <div v-if="progressView(item.row)" class="progress-cell" :class="{ overdue: cellAlertClass(item.row, '批次进度') }">
                        <small>{{ progressView(item.row).text }}</small>
                        <span class="progress-bar"><i :style="{ width: `${progressView(item.row).pct}%` }" /></span>
                      </div>
                    </template>
                  </div>
                </template>
                <template v-else-if="col.kind === 'tier-combo'">
                  <div class="tier-combo-cell">
                  <span
                    v-if="col.hasTier && rowTier(item.row).id"
                    class="tier-cell"
                    tabindex="0"
                    @mouseenter="showTierTip($event, rowTierTip(item.row))"
                    @mouseleave="hideTierTip"
                    @focus="showTierTip($event, rowTierTip(item.row))"
                    @blur="hideTierTip"
                  >
                    <span class="tier-chip" :class="[`tier-${rowTier(item.row).id}`, { 'tier-chip-sm': item.underSummary }]">{{ rowTier(item.row).label }}</span>
                  </span>
                  <span v-else-if="col.hasTier" class="v-dim" :title="rowTierTip(item.row)[0] || ''">—</span>
                  <small v-if="col.hasTier && tierRateText(item.row)" class="tier-line" :class="tierRateTone(item.row)">利润率 {{ tierRateText(item.row) }}</small>
                  <small v-if="col.hasTier && rowTier(item.row).partial" class="tier-line tier-line-warn">缺成本，偏高</small>
                  <small v-if="col.hasCapital && capitalText(item.row)" class="tier-line" :class="{ 'v-bad': capitalAlert(item.row) }" :title="capitalTitle(item.row)">占款 {{ capitalShort(item.row) }}</small>
                </div>
                </template>
                <template v-else-if="col.name === '静态补货'">
                  <div v-if="restockCell(item.row).view" class="restock-cell" :title="restockCell(item.row).title">
                    <span v-if="restockCell(item.row).view.qty || restockCell(item.row).view.status || restockCell(item.row).view.flags.length" class="restock-head">
                      <i v-for="f in restockCell(item.row).view.flags" :key="f" class="restock-flag">{{ f }}</i>
                      <strong v-if="restockCell(item.row).view.qty" class="v-amber">补 {{ restockCell(item.row).view.qty }} 件</strong>
                      <span v-else-if="restockCell(item.row).view.ok" class="restock-ok">够用</span>
                      <strong v-else-if="restockCell(item.row).view.status" class="v-amber">{{ restockCell(item.row).view.status }}</strong>
                    </span>
                    <small class="restock-sub">
                      <span v-if="restockCell(item.row).view.boxes" class="restock-boxes">{{ restockCell(item.row).view.boxes }}</span>
                      <template v-for="(part, i) in restockCell(item.row).view.subParts" :key="i">
                        <span v-if="i" class="restock-sep"> · </span><span>{{ part }}</span>
                      </template>
                    </small>
                  </div>
                </template>
                <template v-else-if="editColKey(col.name) === 'note'">
                  <div
                    class="note-tooltip-wrap"
                    @mouseenter="showNoteTip(item.row.asin, $event)"
                    @mouseleave="hideNoteTip(item.row.asin)"
                    @focusin="showNoteTip(item.row.asin, $event)"
                    @focusout="hideNoteTip(item.row.asin)"
                  >
                    <input
                      class="cell-input cell-input-note"
                      type="text"
                      :value="getWeekNote(item.row.asin)"
                      placeholder="本周备注"
                      @change="patchWeekNote(item.row.asin, $event.target.value)"
                      @blur="patchWeekNote(item.row.asin, $event.target.value)"
                    />
                  </div>
                </template>
                <template v-else-if="editColKey(col.name) === 'productTitle'">
                  <input
                    class="cell-input"
                    type="text"
                    :value="displayProductTitle(item.row)"
                    @change="commitEditableText(item.row, 'productTitle', $event)"
                    @blur="commitEditableText(item.row, 'productTitle', $event)"
                  />
                </template>
                <template
                  v-else-if="editColKey(col.name) === 'restockCycle' || editColKey(col.name) === 'localWarehouse' || editColKey(col.name) === 'orderedQty'"
                >
                  <input
                    class="cell-input cell-input-num"
                    type="number"
                    :value="rowProduct(item.row)?.[editColKey(col.name)] ?? ''"
                    @change="commitEditableNumber(item.row, editColKey(col.name), $event)"
                    @blur="commitEditableNumber(item.row, editColKey(col.name), $event)"
                  />
                </template>
                <template v-else-if="col.name === '产品图片'">
                  <div v-if="productImageUrls(item.row).length" class="product-image-list">
                    <button
                      v-for="(imgUrl, imgIndex) in productImageUrls(item.row)"
                      :key="`${item.row.asin}-${imgIndex}-${imgUrl}`"
                      class="product-image-link"
                      type="button"
                      @click="openImagePreview(item.row, imgIndex)"
                    >
                      <img :src="imgUrl" :alt="`${asinValue(item.row)} 产品图片 ${imgIndex + 1}`" class="product-image-thumb" loading="lazy" />
                    </button>
                  </div>
                  <span v-else>—</span>
                </template>
                <template v-else>
                  <span :class="cellView(item.row, col.name).cls">{{ cellView(item.row, col.name).text }}</span>
                </template>
              </td>
            </tr>
            <tr
              v-if="isInventoryRowExpanded(item.row.asin) || isInventoryRowClosing(item.row.asin)"
              class="inventory-row"
            >
              <td :colspan="totalColSpan" class="inventory-detail-cell">
                <div class="detail-collapse" :class="{ closing: isInventoryRowClosing(item.row.asin) }">
                <div class="detail-collapse-inner">
                <div class="detail-sticky">
                <div class="detail-tabs">
                  <button
                    v-for="t in DETAIL_TABS"
                    :key="t.id"
                    type="button"
                    class="detail-tab"
                    :class="{ active: rowDetailTab(item.row) === t.id }"
                    :disabled="isDetailTabDisabled(item.row, t.id)"
                    :title="isDetailTabDisabled(item.row, t.id) ? '这个 ASIN 没有补货批次计划' : ''"
                    @click="detailTab = t.id"
                  >
                    {{ t.label }}
                  </button>
                </div>

                <WeeklyProfitPanel
                  v-if="rowDetailTab(item.row) === 'profit'"
                  :series="rowTrendSeries(item.row)"
                  :loading="trendLoading"
                />

                <div v-else-if="rowDetailTab(item.row) === 'trend'" class="trend-tab-pane">
                  <AdPerformanceBoard
                    :product="rowProduct(item.row)"
                    :date-range="listingAdRange"
                  />
                  <TrendPanel
                    :series="rowTrendSeries(item.row)"
                    :loading="trendLoading"
                  />
                </div>

                <RestockSimDetail
                  v-else-if="rowDetailTab(item.row) === 'plan'"
                  :sim="rowSuggested(item.row)"
                  :title="suggestedTitle(item.row)"
                />

                <label v-else-if="rowDetailTab(item.row) === 'invoice'" class="invoice-status-field">
                  <span>发票获取</span>
                  <textarea
                    class="invoice-status-input"
                    rows="4"
                    placeholder="填写发票获取状态或说明"
                    :value="rowProduct(item.row)?.invoiceStatus ?? ''"
                    @change="commitEditableText(item.row, 'invoiceStatus', $event)"
                    @blur="commitEditableText(item.row, 'invoiceStatus', $event)"
                  ></textarea>
                  <small>离开输入框后自动保存</small>
                </label>

                <template v-else>
                <div class="inventory-detail-grid">
                  <div class="inventory-item">
                    <span>补货状态</span>
                    <strong :class="supplyStatusClass(item.row)">{{ supplyStatusLabel(item.row) }}</strong>
                  </div>
                  <div class="inventory-item"><span>FNSKU</span><strong>{{ getCell(item.row, 'FNSKU') || '—' }}</strong></div>
                  <div class="inventory-item"><span>可售</span><strong>{{ getCell(item.row, '可售') || '—' }}</strong></div>
                  <div class="inventory-item"><span>入库中</span><strong>{{ getCell(item.row, '入库中') || '—' }}</strong></div>
                  <div class="inventory-item"><span>不可售</span><strong>{{ getCell(item.row, '不可售') || '—' }}</strong></div>
                  <div class="inventory-item"><span>预留</span><strong>{{ getCell(item.row, '预留') || '—' }}</strong></div>
                  <div class="inventory-item"><span>FBA总量</span><strong>{{ getCell(item.row, 'FBA总量') || '—' }}</strong></div>
                  <div class="inventory-item"><span>包装尺寸/cm</span><strong>{{ rowProduct(item.row)?.packageSize || rowProduct(item.row)?.packageSize1 || rowProduct(item.row)?.packageSize2 || '—' }}</strong></div>
                  <div class="inventory-item"><span>包装类型</span><strong>{{ rowProduct(item.row)?.packageType || rowProduct(item.row)?.packageType1 || rowProduct(item.row)?.packageType2 || '—' }}</strong></div>
                  <div class="inventory-item"><span>包装成本/CNY</span><strong class="inventory-paired-value">{{ pairedInventoryText(item.row, 'packageCost1', 'packageCost2') }}</strong></div>
                  <div class="inventory-item"><span>外箱尺寸/cm</span><strong class="inventory-paired-value">{{ pairedInventoryText(item.row, 'outerCartonSize1', 'outerCartonSize2') }}</strong></div>
                  <div class="inventory-item"><span>最大装箱数</span><strong class="inventory-paired-value">{{ pairedInventoryText(item.row, 'maxCartonQty1', 'maxCartonQty2') }}</strong></div>
                  <div class="inventory-item"><span>单品重量/g</span><strong>{{ rowProduct(item.row)?.itemWeight || '—' }}</strong></div>
                  <div class="inventory-item"><span>重量类型</span><strong>{{ weightTypeText(item.row) }}</strong></div>
                  <div class="inventory-item inventory-packing-mode">
                    <span>装箱方式</span>
                    <NRadioGroup
                      class="packing-mode-control"
                      :value="rowPackingMode(item.row)"
                      size="small"
                      @update:value="setPackingMode(item.row, $event)"
                    >
                      <NRadioButton value="full">整箱</NRadioButton>
                      <NRadioButton value="mixed">混装</NRadioButton>
                    </NRadioGroup>
                  </div>
                  <div class="inventory-restock-row">
                    <div class="inventory-restock-inputs">
                      <label class="inventory-item inventory-input-item">
                        <span>补货用时</span>
                        <input
                          class="cell-input"
                          type="number"
                          :value="rowProduct(item.row)?.restockCycle ?? ''"
                          @change="commitEditableNumber(item.row, 'restockCycle', $event)"
                          @blur="commitEditableNumber(item.row, 'restockCycle', $event)"
                        />
                      </label>
                      <label class="inventory-item inventory-input-item">
                        <span>已下单</span>
                        <input
                          class="cell-input"
                          type="number"
                          :value="rowProduct(item.row)?.orderedQty ?? 0"
                          @change="commitEditableNumber(item.row, 'orderedQty', $event)"
                          @blur="commitEditableNumber(item.row, 'orderedQty', $event)"
                        />
                      </label>
                      <label class="inventory-item inventory-input-item">
                        <span>本地仓库</span>
                        <input
                          class="cell-input"
                          type="number"
                          :value="rowProduct(item.row)?.localWarehouse ?? 0"
                          @change="commitEditableNumber(item.row, 'localWarehouse', $event)"
                          @blur="commitEditableNumber(item.row, 'localWarehouse', $event)"
                        />
                      </label>
                    </div>
                    <div class="inventory-restock-summary">
                      <div class="inventory-item"><span>静态月销</span><strong :title="restockCell(item.row).title">{{ restockCell(item.row).view?.sub || '—' }}</strong></div>
                      <div class="inventory-item inventory-item-restock"><span>静态补货</span><strong :title="restockCell(item.row).title">{{ getCell(item.row, '静态补货') || '—' }}{{ restockCell(item.row).view?.boxes ? `（${restockCell(item.row).view.boxes}）` : '' }}</strong></div>
                      <div class="inventory-item inventory-item-restock"><span>建议补货</span><strong :title="suggestedTitle(item.row)">{{ getCell(item.row, '建议补货') || '—' }}</strong></div>
                    </div>
                  </div>
                </div>
                <div class="inventory-footer-bar">
                  <div class="inventory-item inventory-item-image inventory-item-image-footer">
                    <span>产品图片</span>
                    <div v-if="inventoryDetailImageUrls(item.row).length" class="product-image-list">
                      <button
                        v-for="(imgUrl, imgIndex) in inventoryDetailImageUrls(item.row)"
                        :key="`${item.row.asin}-detail-${imgIndex}-${imgUrl}`"
                        class="product-image-link"
                        type="button"
                        @click="openInventoryDetailImagePreview(item.row, imgIndex)"
                      >
                        <img :src="imgUrl" :alt="`${asinValue(item.row)} 产品图片 ${imgIndex + 1}`" class="product-image-thumb" loading="lazy" />
                      </button>
                    </div>
                    <strong v-else>—</strong>
                  </div>
                  <div class="inventory-btn-group">
                    <NButton
                      type="primary"
                      size="small"
                      :disabled="!(Number(rowProduct(item.row)?.orderedQty) > 0)"
                      @click="markOrderedArrived(item.row)"
                    >
                      已到库
                    </NButton>
                    <NButton
                      type="error"
                      secondary
                      size="small"
                      :disabled="!(Number(rowProduct(item.row)?.localWarehouse) > 0)"
                      @click="markLocalShipped(item.row)"
                    >
                      已发出
                    </NButton>
                  </div>
                </div>
                </template>
                </div>
                </div>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </NTable>
    </div>

    <transition name="selbar">
      <div v-if="selectedAsinCount" class="selbar">
        <strong>已选 {{ selectedAsinCount }} 个 ASIN</strong>
        <NDropdown trigger="click" :options="batchCategoryOptions" :disabled="batchCategoryBusy" @select="applyBatchCategory">
          <button type="button" class="selbar-btn">{{ batchCategoryBusy ? '修改中...' : '改分类 ▾' }}</button>
        </NDropdown>
        <button type="button" class="selbar-btn" @click="copySelectedAsins">复制 ASIN</button>
        <button
          type="button"
          class="selbar-btn"
          :disabled="!selectedPackageAndOrderedRows.length"
          :title="selectedPackageAndOrderedRows.length ? '' : '勾选里没有飞机盒包装的产品'"
          @click="copySelectedPackageAndOrdered"
        >
          复制飞机盒包装（{{ selectedPackageAndOrderedRows.length }}）
        </button>
        <button type="button" class="selbar-close" title="清空勾选" @click="clearSelectedAsins">✕</button>
      </div>
    </transition>

    <NModal
      :show="imagePreview.show"
      preset="card"
      class="opa-modal image-preview-modal"
      :closable="false"
      style="width: min(92vw, 1120px)"
      @update:show="(v) => { if (!v) closeImagePreview() }"
    >
      <template #header>
        <div class="image-preview-head">
          <span>{{ imagePreview.title || '图片预览' }}</span>
          <NButton circle size="small" secondary @click="closeImagePreview">✕</NButton>
        </div>
      </template>
      <div class="image-preview-stage">
        <NButton
          v-if="imagePreview.urls.length > 1"
          class="image-preview-nav image-preview-nav-prev"
          circle
          secondary
          @click="prevPreviewImage"
        >
          ‹
        </NButton>
        <img :src="currentPreviewImageUrl" :alt="imagePreview.title" class="image-preview-large" />
        <NButton
          v-if="imagePreview.urls.length > 1"
          class="image-preview-nav image-preview-nav-next"
          circle
          secondary
          @click="nextPreviewImage"
        >
          ›
        </NButton>
      </div>
      <div v-if="imagePreview.urls.length > 1" class="image-preview-indicator">
        {{ imagePreview.index + 1 }} / {{ imagePreview.urls.length }}
      </div>
    </NModal>

    <NModal v-model:show="showFieldPanel" preset="card" class="opa-modal" title="字段配置" style="width: min(92vw, 920px)">
      <div class="modal-stack">
        <NAlert type="info" :show-icon="false">
          固定列：产品（主图、品名、标题、ASIN）。销售与运营核心指标按「昨日 / 前7天 / 前30天」纵向堆叠，产品分类并入产品列，默认隐藏「批次进度」。其它字段可自定义显隐与顺序，配置保存在浏览器。
        </NAlert>
        <div class="drawer-actions">
          <NButton size="small" secondary @click="setAllColsVisible(true)">全选</NButton>
          <NButton size="small" secondary @click="setAllColsVisible(false)">全不选</NButton>
          <NButton size="small" secondary @click="resetColConfig">重置</NButton>
        </div>
        <div class="modal-table-wrap modal-table-tall">
          <NTable :bordered="true" :single-line="false" size="small" class="opa-table">
            <thead>
              <tr>
                <th style="width: 84px; text-align: center">显示</th>
                <th>字段</th>
                <th style="width: 150px; text-align: center">顺序</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, idx) in customCols" :key="row.name">
                <td style="text-align: center">
                  <NSwitch :value="row.visible" @update:value="toggleColVisible(idx)" />
                </td>
                <td>
                  <span>{{ displayColName(row.name) }}</span>
                  <NTag v-if="isCalcCol(row.name)" size="small" type="warning" :bordered="false" style="margin-left: 8px">公式</NTag>
                  <NTag v-else-if="isEditableCol(row.name)" size="small" :bordered="false" style="margin-left: 8px">可编辑</NTag>
                </td>
                <td style="text-align: center">
                  <div class="table-row-btns">
                    <NButton size="tiny" secondary :disabled="idx === 0" @click="moveCol(idx, -1)">上移</NButton>
                    <NButton size="tiny" secondary :disabled="idx === customCols.length - 1" @click="moveCol(idx, 1)">下移</NButton>
                  </div>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </div>
    </NModal>

    <NModal v-model:show="showShopPanel" preset="card" class="opa-modal" title="店铺管理" style="width: min(92vw, 880px)">
      <div class="modal-stack">
        <NAlert type="info" :show-icon="false">
          数据存于 <code>src/data/shops.json</code>。导入周数据时新店铺会自动追加。
        </NAlert>
        <div class="shop-form">
          <NForm label-placement="left" :label-width="88" size="small" :show-feedback="false" class="opa-form-inline">
            <div class="form-grid shop-grid">
              <NFormItem label="店铺名称 *">
                <NInput v-model:value="shopForm.name" placeholder="例如 LPH-主店三号" />
              </NFormItem>
              <NFormItem label="国家">
                <NInput v-model:value="shopForm.country" placeholder="美国 / 日本..." />
              </NFormItem>
              <NFormItem label="备注" class="form-row-wide">
                <NInput v-model:value="shopForm.note" placeholder="选填" />
              </NFormItem>
            </div>
          </NForm>
          <div class="form-actions">
            <NButton type="primary" size="small" @click="saveShop">{{ shopEditingId ? '保存修改' : '新增店铺' }}</NButton>
            <NButton v-if="shopEditingId" size="small" secondary @click="resetShopForm">取消</NButton>
            <span v-if="shopMessage" class="form-msg">{{ shopMessage }}</span>
          </div>
        </div>
        <div class="shop-list-head">已有店铺（{{ shops.length }}）</div>
        <div v-if="!shops.length" class="modal-empty-tip">还没有店铺</div>
        <div v-else class="modal-table-wrap">
          <NTable :bordered="true" :single-line="false" size="small" class="opa-table">
            <thead>
              <tr>
                <th style="min-width: 200px">店铺名称</th>
                <th style="min-width: 100px">国家</th>
                <th style="min-width: 150px">备注</th>
                <th style="width: 110px">ID</th>
                <th style="width: 140px">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in shops" :key="s.id">
                <td>{{ s.name }}</td>
                <td>{{ s.country || '—' }}</td>
                <td>{{ s.note || '—' }}</td>
                <td>{{ s.id }}</td>
                <td>
                  <div class="table-row-btns">
                    <NButton size="tiny" secondary @click="pickShop(s)">编辑</NButton>
                    <NButton size="tiny" type="error" secondary @click="deleteShop(s)">删除</NButton>
                  </div>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </div>
    </NModal>

    <NModal v-model:show="showProductPanel" preset="card" class="opa-modal" :title="`ASIN 主数据（${products.length}）`" style="width: min(94vw, 1100px)">
      <div class="modal-stack">
        <NAlert type="info" :show-icon="false">
          数据存于 <code>src/data/products/{shopId}.json</code>（每个店铺一个文件）。导入周数据时新 ASIN 会根据店铺自动归属。
        </NAlert>
        <div class="shop-form">
          <NForm label-placement="left" :label-width="88" size="small" :show-feedback="false" class="opa-form-inline">
            <div class="form-grid">
              <NFormItem label="ASIN *">
                <NInput v-model:value="productForm.asin" :disabled="productEditing" />
              </NFormItem>
              <NFormItem label="父 ASIN">
                <NInput v-model:value="productForm.parentAsin" />
              </NFormItem>
              <NFormItem label="品名" class="form-row-wide">
                <NInput v-model:value="productForm.name" />
              </NFormItem>
              <NFormItem label="产品标题" class="form-row-wide">
                <NInput v-model:value="productForm.productTitle" />
              </NFormItem>
              <NFormItem label="店铺 *">
                <NSelect v-model:value="productForm.shopId" :options="shopSelectOptions" placeholder="请选择店铺" filterable />
              </NFormItem>
            </div>
          </NForm>
          <div class="form-actions">
            <NButton type="primary" size="small" @click="saveProduct">{{ productEditing ? '保存修改' : '新增 ASIN' }}</NButton>
            <NButton v-if="productEditing" size="small" secondary @click="resetProductForm">取消编辑</NButton>
            <span v-if="productMessage" class="form-msg">{{ productMessage }}</span>
          </div>
        </div>

        <div class="shop-list-head search-head">
          <span>已有 ASIN ({{ filteredProducts.length }} / {{ products.length }})</span>
          <NInput v-model:value="productSearch" size="small" clearable placeholder="搜索 ASIN / 品名 / 店铺" style="max-width: 340px" />
        </div>
        <div v-if="!filteredProducts.length" class="modal-empty-tip">还没有 ASIN，请先导入周数据</div>
        <div v-else class="modal-table-wrap">
          <NTable :bordered="true" :single-line="false" size="small" class="opa-table">
            <thead>
              <tr>
                <th style="width: 140px">ASIN</th>
                <th style="min-width: 200px">品名</th>
                <th style="min-width: 260px">产品标题</th>
                <th style="min-width: 150px">店铺</th>
                <th style="width: 140px">父 ASIN</th>
                <th style="width: 140px">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in filteredProducts" :key="`${p.shopId}-${p.asin}`">
                <td><span class="shop-id">{{ p.asin }}</span></td>
                <td>{{ p.name || '(未命名)' }}</td>
                <td>{{ p.productTitle || '—' }}</td>
                <td>{{ shopNameById.get(p.shopId) || '—' }}</td>
                <td>{{ p.parentAsin || '—' }}</td>
                <td>
                  <div class="table-row-btns">
                    <NButton size="tiny" secondary @click="pickProduct(p)">编辑</NButton>
                    <NButton size="tiny" type="error" secondary @click="deleteProduct(p)">删除</NButton>
                  </div>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </div>
    </NModal>

  </div>
  </NConfigProvider>
</template>
