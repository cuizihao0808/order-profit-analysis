// 复核 2026-12-17 经营方针。需项目完整 Git 历史和已安装的开发依赖。
// node scripts/operation-review-2026.mjs --write     同步两份 CSV 和主网页内嵌的父体 JSON
// node scripts/operation-review-2026.mjs --json      输出网页父体表 JSON
// node scripts/operation-review-2026.mjs             只读核对两份 CSV 和网页父体数据，复算三店订单和卡牌套装
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { dateRange, estimateProfit, factKey, RATE_CNY, DEDUCT_FIRST_LEG } from '../src/lib/dailyFacts.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const rev = '14284d0992ad43e7937ae0ce48e0906239020cea'
const dir = 'docs/经营复盘/2026-12-16'
const from = '2026-09-13', to = '2026-12-11'
const dates = dateRange(from, to)
const factor = 0.05
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
const read = (path, hash = rev) => git('show', hash + ':' + path)
const data = (path, hash) => JSON.parse(read(path, hash))
const htmlRows = (file, selector) => [...new JSDOM(read(dir + '/' + file + '_2026-12-16.html')).window.document.querySelectorAll(selector)]
const sum = (rows, fn) => rows.reduce((acc, item) => acc + fn(item), 0)
const fixed = n => n == null ? '' : n.toFixed(2)
const rate = n => n == null ? '' : fixed(n * 100) + '%'
const round = n => n == null ? null : Number(fixed(n))
const price = n => n == null ? '' : n.toFixed(3)
assert.equal(dates.length, 90)
assert.equal(DEDUCT_FIRST_LEG, false)
assert.equal(RATE_CNY, 6.6)

// 只用达标清单确定观察范围。父体下所有有结算记录的兄弟变体都参加加总。
const hits = new Set(htmlRows('毛利率18pct达标商品', 'tr[data-tags~="main"]').map(
  tr => factKey(tr.cells[0].textContent, tr.dataset.asin)))
const settlement = new Map(htmlRows('年初至今结算利润复核', '#list tbody tr').map(tr => {
  const { r, n, q } = tr.dataset
  const key = factKey(tr.cells[1].textContent, tr.querySelector('a').textContent)
  const tax = tr.cells[12].textContent
  return [key, { revenue: +r, profit: +n, units: +q, missing: +q > 0 && tr.cells[8].textContent === '—',
    separateTax: tax === '—' ? null : Number(tax) }]
}))
const costs = data('src/data/costs.json').items
const prices = new Map(htmlRows('三店库存与现金测算', '#detail tbody tr').map(tr => {
  const key = factKey(tr.cells[0].textContent, tr.querySelector('a').textContent)
  const purchase = Number(tr.cells[3].textContent)
  const listed = Number(tr.cells[4].textContent)
  const freight = Number.isFinite(listed) ? listed : costs[key]?.forwarderUnitCny
  const flags = []
  if (!Number.isFinite(listed)) flags.push(freight == null ? '缺头程，库存仅计采购' : '库存缺头程，补用已发布货代价')
  if (tr.cells[14].textContent.includes('ERP')) flags.push('库存采购价按ERP暂估')
  if (Math.abs(costs[key]?.unitCostCny - purchase) > 0.01) flags.push('订单估算与库存采购单价不同')
  return [key, { purchase, freight, flags }]
}))
const productPath = { TZH: 'src/data/products/shop-2.json', LPH: 'src/data/products/shop-3.json' }
const products = Object.entries(productPath).flatMap(([shop, path]) => data(path).map(
  p => ({ shop, key: factKey(shop, p.asin), asin: p.asin, name: p.name, parent: p.parentAsin })))
const selected = new Set(products.filter(p => hits.has(p.key)).map(p => factKey(p.shop, p.parent)))
const items = products.filter(p => selected.has(factKey(p.shop, p.parent)) && settlement.has(p.key))
assert.equal(hits.size, 26)
assert.equal(items.filter(p => hits.has(p.key)).length, hits.size)
assert.equal(selected.size, 23)
assert.equal(items.length, 36)

// 同日多次变更取最后一版。只用两店同日存档，缺日沿用最近一版，含 9 月 10 日衔接日。
function stockHistory(path) {
  const log = git('log', '--format=%cs %H', '--since=2026-09-01', rev, '--', path).trim().split('\n')
  return new Map(log.reverse().map(line => line.split(' ')))
}
const histories = Object.values(productPath).map(stockHistory)
const shared = [...histories[0].keys()].filter(date => histories.every(h => h.has(date))).sort().reverse()
function dailyInventory(path, history) {
  const snapshots = new Map()
  const daily = dates.map(date => {
    const hash = history.get(shared.find(d => d <= date))
    if (!snapshots.has(hash)) snapshots.set(hash, new Map(data(path, hash).map(row => [row.asin, row])))
    return snapshots.get(hash)
  })
  assert.equal(snapshots.size, 27)
  return daily
}
const inventory = Object.fromEntries(Object.entries(productPath).map(
  ([shop, path], i) => [shop, dailyInventory(path, histories[i])]))
const days = dates.map(date => data('src/data/daily-facts/' + date + '.json'))
function estimateWindow(start, end) {
  const { rows, missingDays } = estimateProfit({ days, from: start, to: end, costs })
  assert.deepEqual(missingDays, [])
  return rows
}
const rows = estimateWindow(from, to)
const adjustedProfit = row => row.profit * RATE_CNY - row.units * (costs[row.key]?.forwarderUnitCny ?? 0)

// 全店计入缺成本行，仅扣已知货代费。缺项单列其涉及的收入与预估利润，不能据此推断漏扣金额。
function orderSummary(start, end, orderRows) {
  const all = [...orderRows.values()]
  assert.deepEqual(new Set(all.map(r => r.key.split('::')[0])), new Set(['CZH', 'TZH', 'LPH']))
  const noFreight = r => (r.units || r.vine) && costs[r.key]?.forwarderUnitCny == null
  const incomplete = all.filter(r => r.flags.length || noFreight(r))
  const sales = group => round(sum(group, r => r.revenue * RATE_CNY))
  return {
    订单区间: start + ' 至 ' + end,
    店铺与子体组合数: all.length,
    销售额元: sales(all),
    预估利润元: round(sum(all, adjustedProfit)),
    缺项行数: incomplete.length,
    缺货代行数: incomplete.filter(noFreight).length,
    其他成本缺项行数: incomplete.filter(r => r.flags.length).length,
    缺项销量: sum(incomplete, r => r.units),
    缺项赠品: sum(incomplete, r => r.vine),
    缺项行销售额元: sales(incomplete),
    缺项行预估利润元: round(sum(incomplete, adjustedProfit)),
  }
}
const fullPeriod = orderSummary(from, to, rows)
assert.equal(fullPeriod.销售额元, 2643387.71)
assert.equal(fullPeriod.预估利润元, 395781.11)
assert.equal(fullPeriod.缺项行数, 34)
// 订单程序逐商品、逐时段四舍五入。整窗与三段独立复算，行数也须在各自窗口去重。
const windows = [0, 30, 60].map(offset => {
  const start = dates[offset], end = dates[offset + 29]
  return { start, end, orders: estimateWindow(start, end) }
})
const periods = windows.map(({ start, end, orders }) => orderSummary(start, end, orders))
function meanStock(shop, asin) {
  const history = inventory[shop].map(snapshot => snapshot.get(asin))
  for (const row of history) {
    const q = [row.sellable, row.reserved, row.unsellable, row.inbound, row.localWarehouse, row.orderedQty]
    assert(q.every(n => Number.isSafeInteger(n) && n >= 0), asin + ' 库存数量缺失')
    assert.equal(row.fbaTotal, row.sellable + row.reserved + row.unsellable + row.inbound, asin)
  }
  const mean = field => sum(history, row => row[field]) / dates.length
  return { local: mean('localWarehouse'), fba: mean('fbaTotal'), ordered: mean('orderedQty') }
}

// 另列非样本个案。库存按盘点表三位小数的头程重估，销售压力测算按结算表列示的两位小数税金。
function showCardCase() {
  const asin = 'B0GYF9RK5Y', key = factKey('TZH', asin)
  const { purchase, freight } = prices.get(key)
  const { forwarderUnitCny: forwarder } = costs[key]
  const { separateTax: tax } = settlement.get(key)
  assert.equal(tax, 3.56)
  assert.equal(round(freight - forwarder), tax)
  const { local, fba, ordered } = meanStock('TZH', asin)
  const committed = (local + fba + ordered) * purchase
  const low = round(committed + fba * forwarder)
  const high = round(committed + fba * freight)
  assert.deepEqual([low, high], [21628.44, 24133.50])
  const summary = [{ start: from, end: to, orders: rows }, ...windows].map(({ start, end, orders }) => {
    const row = orders.get(key)
    assert.deepEqual(row.flags, [])
    const revenue = row.revenue * RATE_CNY
    const profit = adjustedProfit(row)
    const deducted = tax * row.units
    return {
      订单区间: start + ' 至 ' + end, 销量: row.units, 销售额元: round(revenue),
      预估利润元: round(profit), 利润率: rate(profit / revenue),
      待核税金元: round(deducted), 若另付利润元: round(profit - deducted), 若另付利润率: rate((profit - deducted) / revenue),
    }
  })
  assert.deepEqual(summary.slice(1).map(r => r.销量), [166, 245, 274])
  assert.deepEqual(summary.slice(1).map(r => r.利润率), ['24.23%', '15.95%', '12.38%'])
  assert.equal(summary.at(-1).若另付利润率, '9.67%')
  console.log('白卡牌运输套装 ' + asin + '（TZH，独立案例）', {
    日均国内件数: round(local), 日均FBA含在途件数: round(fba), 日均已下单件数: round(ordered),
    采购单价元: purchase, 货代单价元: forwarder, 库存表头程单价元: freight, 结算另列待核单件税金元: tax,
    日均含订单占用下限元: low, 日均含订单占用上限元: high,
  })
  console.table(summary)
}
const children = items.map(item => {
  const { shop, asin, key } = item
  const totals = settlement.get(key)
  const { purchase, freight, flags } = prices.get(key)
  const { local, fba, ordered } = meanStock(shop, asin)
  // 已下单按采购全额另计承诺，不提前计头程；缺头程只汇总可确认的成本。
  const purchaseStock = purchase * (local + fba)
  const orderedStock = purchase * ordered
  const freightStock = (freight ?? 0) * fba
  const recent = rows.get(key)
  const fee = costs[key]?.forwarderUnitCny
  flags.push(...recent.flags)
  if (fee == null) flags.push('近90天缺货代单价')
  return {
    ...item, ...totals, purchase, freight, flags, local, fba, ordered, purchaseStock, orderedStock, freightStock,
    soldCost: purchase * totals.units,
    recentRevenue: recent.revenue * RATE_CNY,
    recentProfit: adjustedProfit(recent),
    recentMissing: recent.flags.length > 0 || fee == null,
  }
})

// 多变体合并后使用系列名，单一商品保留主数据名称。
const seriesNames = {
  B0H73PHRYM: '玩偶支架', B0H8P8FNRP: '黑色垫高块（两种高度）', B0H4GWP6S4: '黑色垫高块（两种件数）',
  B0H4B7HPX4: 'HDJ 瓶盖', B0H6XHGMTD: '毛毡抽屉收纳套装', B0H4YNP2PK: 'Gra 收纳包',
  B0G8Z3K3WZ: '沙拉罐收纳袋', B0H8KLF3MM: 'Premier 过滤套装及过滤片',
}
const parents = [...selected].map(group => {
  const lines = children.filter(c => factKey(c.shop, c.parent) === group)
  const { shop, parent } = lines[0]
  const total = field => sum(lines, c => c[field])
  const revenue = total('revenue'), profit = total('profit')
  const missing = lines.some(c => c.missing)
  const purchaseStock = total('purchaseStock'), orderedStock = total('orderedStock'), freightStock = total('freightStock')
  const stock = purchaseStock + freightStock + orderedStock
  const recentRevenue = total('recentRevenue'), recentProfit = total('recentProfit')
  const recentMissing = lines.some(c => c.recentMissing)
  const soldCost = total('soldCost')
  return {
    shop, parent, name: seriesNames[parent] ?? lines[0].name,
    children: lines.map(c => c.asin), childNames: lines.map(c => c.name),
    flags: [...new Set(lines.flatMap(c => c.flags))],
    revenue, profit, margin: profit / revenue, missing, soldCost,
    // 全量加价是同量同价的敏感性测试，不能追溯调整2026年实绩。
    stressedMargin: missing ? null : (profit - factor * soldCost) / revenue,
    purchaseStock, orderedStock, freightStock, stock, invoicedStock: stock + factor * (purchaseStock + orderedStock),
    recentRevenue, recentProfit: recentMissing ? null : recentProfit, recentMissing, recentMargin: recentMissing ? null : recentProfit / recentRevenue,
    monthlyProfit: recentMissing ? null : recentProfit / 3,
  }
}).sort((a, b) => b.profit - a.profit)
const passed = parents.filter(p => !p.missing && p.margin > .18).length
const stressedPassed = parents.filter(p => p.stressedMargin > .18).length
const avgStock = sum(parents, p => p.stock) / parents.length
const avgInvoice = sum(parents, p => p.invoicedStock) / parents.length
assert.equal(passed, 19)
assert.equal(stressedPassed, 15)
assert.equal(round(avgStock), 17320.57)
assert.equal(round(avgInvoice), 18076.38)
assert.equal(round(sum(parents, p => p.profit)), 664744.52)

const parentTable = [
  ['店铺','父体中文名','父ASIN','子体数','年内结算销售额（元）','年内调整毛利（元）','年内调整毛利率','年内判断（须超过18%）',
   '按库存单价重估的已售采购成本（元）','采购普涨5%模拟毛利率','模拟判断（须超过18%）',
   '近90天订单销售额（元）','近90天订单预估利润（元）','近90天订单预估利润率','每30天预估利润（元）',
   '日均库存采购成本（元）','日均在途和在仓头程（元）','日均已下单采购金额（元）','日均含订单占用（元）','普涨5%后日均含订单占用（元）',
   '核对事项','所有子ASIN','年内截至','订单及库存区间','结算与库存来源版本'],
  ...parents.map(p => [
    p.shop,p.name,p.parent,p.children.length,fixed(p.revenue),fixed(p.profit),rate(p.margin),p.missing?'待核':p.margin>.18?'达标':'未达标',
    fixed(p.soldCost),rate(p.stressedMargin),p.missing?'待核':p.stressedMargin>.18?'达标':'未达标',
    fixed(p.recentRevenue),p.recentMissing?'':fixed(p.recentProfit),rate(p.recentMargin),fixed(p.monthlyProfit),
    fixed(p.purchaseStock),fixed(p.freightStock),fixed(p.orderedStock),fixed(p.stock),fixed(p.invoicedStock),
    p.flags.join('；'),p.children.join(' '),'2026-12-16',from+' 至 '+to,rev.slice(0,7),
  ]),
]
const detailTable = [
  ['店铺','父体中文名','父ASIN','子体中文名','子ASIN','原26款中','年内结算销量（件）','年内结算销售额（元）','年内调整毛利（元）',
   '库存采购单价（元）','库存头程单价（元）','日均国内库存（件）','日均FBA含在途和预留（件）','日均已下单（件）',
   '近90天订单销售额（元）','近90天订单预估利润（元）','核对事项','年内截至','订单及库存区间','结算与库存来源版本'],
  ...parents.flatMap(p => children.filter(c => c.shop === p.shop && c.parent === p.parent).map(c => [
    c.shop,p.name,c.parent,c.name,c.asin,hits.has(c.key)?'是':'否',c.units,fixed(c.revenue),fixed(c.profit),
    price(c.purchase),price(c.freight),fixed(c.local),fixed(c.fba),fixed(c.ordered),fixed(c.recentRevenue),
    c.recentMissing?'':fixed(c.recentProfit),c.flags.join('；'),'2026-12-16',from+' 至 '+to,rev.slice(0,7),
  ])),
]
function csv(table) {
  const quote = x => '"' + String(x).replaceAll('"','""') + '"'
  return '\uFEFF' + table.map(row => row.map(quote).join(',')).join('\n') + '\n'
}
function verifyPage(write) {
  const file = root + '/' + dir + '/三店经营复盘与2027经营方针_2026-12-17.html'
  const source = readFileSync(file, 'utf8')
  const doc = new JSDOM(source, { includeNodeLocations: true })
  const blocks = doc.window.document.querySelectorAll('script#parent-data[type="application/json"]')
  assert.equal(blocks.length, 1, '主网页应有且仅有一个父体 JSON 数据段')
  if (write) {
    // 只替换数据内容。保留其它网页源码和手工修订，防止商品名中的标签提前终止 script。
    const { startTag, endTag } = doc.nodeLocation(blocks[0])
    const payload = JSON.stringify(parents, null, 2).replaceAll('<', '\\u003c')
    const next = source.slice(0, startTag.endOffset) + '\n' + payload + '\n' + source.slice(endTag.startOffset)
    if (next !== source) writeFileSync(file, next)
    return verifyPage(false)
  }
  assert.deepEqual(JSON.parse(blocks[0].textContent), parents, '主网页父体数据与复算不一致')
}
if (process.argv[2] === '--json') {
  console.log(JSON.stringify(parents, null, 2))
} else {
  assert([undefined, '--write'].includes(process.argv[2]))
  verifyPage(process.argv[2] === '--write')
  for (const [name, table] of [['父体经营与资金复核', parentTable], ['父体复核子体明细', detailTable]]) {
    const file = root + '/' + dir + '/' + name + '_2026-12-17.csv'
    if (process.argv[2] === '--write') writeFileSync(file, csv(table))
    assert.equal(readFileSync(file, 'utf8'), csv(table), name + ' 与复算不一致')
  }
  console.log({ passed, stressedPassed, avgStock, avgInvoice })
  console.table([fullPeriod, ...periods])
  console.log('三店近90天每30天预估利润（万元）', fixed(fullPeriod.预估利润元 / 3 / 10000))
  if (!process.argv[2]) showCardCase()
}
