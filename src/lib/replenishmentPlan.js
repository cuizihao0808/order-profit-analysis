/**
 * 补货批次计划（周批次版补货清单 CSV）
 *
 * 一个 CSV 对应一个店铺：每行一个 SKU，“MM/DD” 形式的列是每周批次的发货件数；
 * SKU 以“每周”开头的行是每周合计（件数 / 采购金额 / 净重 / SKU 数）。
 * 已发货状态单独保存：{ [shop]: { [ASIN]: { [YYYY-MM-DD 批次日期]: ISO 时间 } } }
 * 按 ASIN + 完整日期记录，换新版清单时 SKU 改名或跨年都不会串号。
 */

/** 最小 CSV 解析：支持 BOM、引号字段、"" 转义、CRLF；丢弃全空行 */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '')
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch !== '"') field += ch
      else if (src[i + 1] === '"') {
        field += '"'
        i++
      } else inQuotes = false
    } else if (ch === '"') inQuotes = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

function toNumber(value) {
  const text = String(value ?? '').replace(/,/g, '').trim()
  if (!text) return null
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

const BATCH_HEADER_RE = /^(\d{1,2})\/(\d{1,2})(?:\s*\((.*)\))?$/

/** “10/10” “09/26(仅现货)” → { key: '10/10', note: '仅现货' }；其它表头返回 null */
export function parseBatchHeader(header) {
  const m = String(header ?? '').trim().match(BATCH_HEADER_RE)
  if (!m) return null
  const month = Number(m[1])
  const day = Number(m[2])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const key = `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`
  return { key, month, day, note: (m[3] || '').trim() }
}

/**
 * 批次表头只有月/日：以文件时间所在年份为起点，月份回退时跨年。
 * 文件时间在年底、首批在次年初（相差超过半年）时，起始年份 +1；
 * 文件时间在年初、首批在上年末（相差超过半年）时，起始年份 -1。
 */
export function inferBatchDates(batches, refDate) {
  const ref = new Date(refDate)
  let year = ref.getFullYear()
  if (batches.length && batches[0].month < ref.getMonth() + 1 - 6) year += 1
  if (batches.length && batches[0].month > ref.getMonth() + 1 + 6) year -= 1
  let prevMonth = 0
  return batches.map((b) => {
    if (b.month < prevMonth) year += 1
    prevMonth = b.month
    return `${year}-${String(b.month).padStart(2, '0')}-${String(b.day).padStart(2, '0')}`
  })
}

const FIELD_MATCHERS = [
  ['shop', (h) => h === '店铺'],
  ['sku', (h) => h === 'SKU'],
  ['name', (h) => h === '品名'],
  ['asin', (h) => h === 'ASIN'],
  ['available', (h) => h === '当前可用'],
  ['inbound', (h) => h === '在途'],
  ['dailyDemand', (h) => h.startsWith('日均需求')],
  ['emergency', (h) => h.includes('应急')],
  ['reason', (h) => h === '判断说明'],
  ['lateGap', (h) => h.includes('残余缺口')],
  ['preHolidayTotal', (h) => h === '春节前合计'],
  ['postHolidayRef', (h) => h.includes('节后首班')],
  ['amount', (h) => h.includes('采购金额')],
  ['weight', (h) => h.includes('净重')],
  ['remark', (h) => h.startsWith('备注')],
]

const SUMMARY_MATCHERS = [
  ['qty', (s) => s.includes('件数')],
  ['amount', (s) => s.includes('采购金额')],
  ['weight', (s) => s.includes('净重')],
  ['skuCount', (s) => s.includes('SKU数')],
]

/**
 * 把 parseCsv 的结果解析为补货计划。
 * @param rows 二维数组，第一行为表头
 * @param options.refDate 用于推断批次年份的参考时间（通常是文件修改时间）
 * 返回的 labels 是应急 / 残余缺口 / 节后首班三列的原始表头文字，页面据此显示列名。
 */
export function parseReplenishmentPlan(rows, { refDate = new Date() } = {}) {
  const header = (rows[0] || []).map((h) => String(h ?? '').replace(/^﻿/, '').trim())
  const col = {}
  for (const [key, match] of FIELD_MATCHERS) {
    const idx = header.findIndex(match)
    if (idx >= 0) col[key] = idx
  }
  if (col.sku == null) throw new Error('补货清单缺少 SKU 列')

  const batchCols = []
  header.forEach((h, idx) => {
    const parsed = parseBatchHeader(h)
    if (parsed) batchCols.push({ ...parsed, label: h, idx })
  })
  if (!batchCols.length) throw new Error('补货清单没有 MM/DD 形式的批次列')
  // 同一天两列（如 10/10 和 10/10(仅现货)）按日期合并会丢数、重复计数，直接报错
  const dup = batchCols.find((b, i) => batchCols.findIndex((x) => x.key === b.key) !== i)
  if (dup) throw new Error(`补货清单有两列都是 ${dup.key} 批次，请合并成一列`)
  const dates = inferBatchDates(batchCols, refDate)
  const batches = batchCols.map((b, i) => ({ key: b.key, label: b.label, note: b.note, date: dates[i] }))

  const text = (row, key) => (col[key] == null ? '' : String(row[col[key]] ?? '').trim())
  const num = (row, key) => (col[key] == null ? null : toNumber(row[col[key]]))

  const items = []
  const weekly = { qty: {}, amount: {}, weight: {}, skuCount: {} }
  const weeklyNotes = {}
  let shop = ''
  for (const row of rows.slice(1)) {
    const sku = text(row, 'sku')
    if (!sku) continue
    shop = shop || text(row, 'shop')
    if (sku.startsWith('每周')) {
      const hit = SUMMARY_MATCHERS.find(([, match]) => match(sku))
      if (!hit) continue
      const [kind] = hit
      for (const b of batchCols) {
        const n = toNumber(row[b.idx])
        if (n != null) weekly[kind][b.key] = n
      }
      const note = text(row, 'remark')
      if (note) weeklyNotes[kind] = note
      continue
    }
    const qtyByBatch = {}
    for (const b of batchCols) {
      const n = toNumber(row[b.idx])
      if (n != null && n > 0) qtyByBatch[b.key] = n
    }
    items.push({
      sku,
      name: text(row, 'name'),
      asin: text(row, 'asin'),
      available: num(row, 'available'),
      inbound: num(row, 'inbound'),
      dailyDemand: text(row, 'dailyDemand'),
      emergency: text(row, 'emergency'),
      reason: text(row, 'reason'),
      lateGap: text(row, 'lateGap'),
      qtyByBatch,
      preHolidayTotal: num(row, 'preHolidayTotal'),
      postHolidayRef: num(row, 'postHolidayRef'),
      amount: num(row, 'amount'),
      weight: num(row, 'weight'),
      remark: text(row, 'remark'),
    })
  }
  if (!shop) throw new Error('补货清单缺少店铺')
  const labels = {
    emergency: col.emergency == null ? '' : header[col.emergency],
    lateGap: col.lateGap == null ? '' : header[col.lateGap],
    postHolidayRef: col.postHolidayRef == null ? '' : header[col.postHolidayRef],
  }
  return { shop, batches, items, weekly, weeklyNotes, labels }
}

export function isShipped(shopShipped, asin, date) {
  return !!(asin && date && shopShipped?.[asin]?.[date])
}

/** 已发货按 ASIN 记录，所以一个计划里 ASIN 必须有且唯一；返回需要提示的问题 */
export function findPlanAsinIssues(plan) {
  const issues = []
  const seen = new Map()
  for (const item of plan?.items || []) {
    if (!item.asin) {
      issues.push(`${item.sku} 没有 ASIN，无法标记已发货`)
      continue
    }
    if (seen.has(item.asin)) issues.push(`${item.asin} 同时出现在 ${seen.get(item.asin)} 和 ${item.sku}，已发货标记会共用`)
    else seen.set(item.asin, item.sku)
  }
  return issues
}

/** 未来多少天内还要发货的 SKU 视为“临近补货”，需要置顶 */
export const URGENT_WINDOW_DAYS = 14

function diffDays(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00`) - Date.parse(`${from}T00:00:00`)) / 86400000)
}

/**
 * 汇总发货进度。
 * 批次状态：empty 无计划 / done 已发完 / partial 部分已发 / pending 待发；
 * overdue 表示批次日期已过（早于 today）但还没发完。
 * 每个 SKU 另外给出：
 *   firstBatch/firstDate/firstInDays — 计划里的第一个批次（不随发货状态变），
 *   urgent — 该批次在 urgentWindowDays 天内（含逾期），页面据此置顶，标记发货不会让行跳动；
 *   dueBatch/dueDate/dueInDays — 最近一个还没标记发货的批次，用于行内提示；
 *   nearTermDone — 两周内的批次都已发货。
 */
export function buildShippingSummary(plan, shopShipped = {}, today = '', urgentWindowDays = URGENT_WINDOW_DAYS) {
  const batches = plan.batches.map((b) => {
    let plannedQty = 0
    let plannedSkus = 0
    let shippedQty = 0
    let shippedSkus = 0
    for (const item of plan.items) {
      const qty = item.qtyByBatch[b.key]
      if (!qty) continue
      plannedQty += qty
      plannedSkus += 1
      if (isShipped(shopShipped, item.asin, b.date)) {
        shippedQty += qty
        shippedSkus += 1
      }
    }
    let status = 'pending'
    if (!plannedSkus) status = 'empty'
    else if (shippedSkus === plannedSkus) status = 'done'
    else if (shippedSkus) status = 'partial'
    const overdue = !!today && b.date < today && (status === 'pending' || status === 'partial')
    return { ...b, plannedQty, plannedSkus, shippedQty, shippedSkus, status, overdue }
  })

  const items = {}
  for (const item of plan.items) {
    let plannedQty = 0
    let shippedQty = 0
    let firstBatch = null
    let dueBatch = null
    for (const b of plan.batches) {
      const qty = item.qtyByBatch[b.key]
      if (!qty) continue
      plannedQty += qty
      if (!firstBatch) firstBatch = b
      if (isShipped(shopShipped, item.asin, b.date)) shippedQty += qty
      else if (!dueBatch) dueBatch = b
    }
    const firstInDays = firstBatch && today ? diffDays(today, firstBatch.date) : null
    const dueInDays = dueBatch && today ? diffDays(today, dueBatch.date) : null
    const urgent = firstInDays != null && firstInDays <= urgentWindowDays
    items[item.sku] = {
      plannedQty,
      shippedQty,
      firstBatch: firstBatch ? firstBatch.key : '',
      firstDate: firstBatch ? firstBatch.date : '',
      firstInDays,
      urgent,
      dueBatch: dueBatch ? dueBatch.key : '',
      dueDate: dueBatch ? dueBatch.date : '',
      dueInDays,
      nearTermDone: urgent && (dueInDays == null || dueInDays > urgentWindowDays),
    }
  }

  const plannedQty = batches.reduce((acc, b) => acc + b.plannedQty, 0)
  const shippedQty = batches.reduce((acc, b) => acc + b.shippedQty, 0)
  const nextBatch = batches.find((b) => b.status === 'pending' || b.status === 'partial') || null
  return { batches, items, plannedQty, shippedQty, nextBatch }
}

/** 过滤出计划里真实存在（该 ASIN 在该日期的批次件数 > 0）的条目，返回无效条目 */
export function findInvalidShippedEntries(plan, entries) {
  const keyByDate = new Map(plan.batches.map((b) => [b.date, b.key]))
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    const asin = String(entry?.asin ?? '')
    const key = keyByDate.get(String(entry?.date ?? ''))
    return !asin || !key || !plan.items.some((item) => item.asin === asin && item.qtyByBatch[key])
  })
}

/** 返回新的已发货状态（不修改入参）；撤销后清理空对象 */
export function applyShippedChange(state, shop, entries, shipped, timestamp) {
  const next = { ...(state || {}) }
  const shopState = { ...(next[shop] || {}) }
  for (const { asin, date } of entries) {
    const asinState = { ...(shopState[asin] || {}) }
    if (shipped) asinState[date] = asinState[date] || timestamp
    else delete asinState[date]
    if (Object.keys(asinState).length) shopState[asin] = asinState
    else delete shopState[asin]
  }
  if (Object.keys(shopState).length) next[shop] = shopState
  else delete next[shop]
  return next
}

/**
 * 临近补货的 SKU 置顶（按计划里的第一个批次升序），其余保持原顺序。
 * 只看计划、不看发货状态，标记已发货不会让行重新排序。
 */
export function sortByUrgency(items, summary) {
  const info = (item) => summary?.items?.[item.sku] || {}
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ua = info(a.item)
      const ub = info(b.item)
      if (!!ua.urgent !== !!ub.urgent) return ua.urgent ? -1 : 1
      if (ua.urgent && ua.firstDate !== ub.firstDate) return ua.firstDate < ub.firstDate ? -1 : 1
      return a.index - b.index
    })
    .map((x) => x.item)
}

/** CSV 里的店铺是简码（TZH），shops.json 里是全称（TZH-主店二号） */
export function findShopByCode(shops, code) {
  return (shops || []).find((s) => s.name === code || String(s.name).split('-')[0].trim() === code) || null
}

/**
 * 按「shopId::ASIN」索引补货计划条目，供主表按行查找。
 * 找不到对应店铺的计划会被跳过（返回在 unmatchedShops 里）。
 */
export function buildPlanIndex(plans, shops) {
  const index = new Map()
  const unmatchedShops = []
  for (const plan of plans || []) {
    const shop = findShopByCode(shops, plan.shop)
    if (!shop) {
      unmatchedShops.push(plan.shop)
      continue
    }
    for (const item of plan.items) {
      if (item.asin) index.set(`${shop.id}::${item.asin}`, { plan, item })
    }
  }
  return { index, unmatchedShops }
}

/**
 * 建议补货：最近一个还没标记发货的批次。
 * 返回 { state: 'pending' | 'done' | 'none', qty, batch, date, inDays, overdue }
 */
export function suggestedRestock(item, itemSummary) {
  if (!item || !itemSummary || !itemSummary.plannedQty) return { state: 'none' }
  if (!itemSummary.dueBatch) return { state: 'done', qty: 0 }
  const inDays = itemSummary.dueInDays
  return {
    state: 'pending',
    qty: item.qtyByBatch[itemSummary.dueBatch],
    batch: itemSummary.dueBatch,
    date: itemSummary.dueDate,
    inDays,
    overdue: inDays != null && inDays < 0,
  }
}
