/**
 * 用 ERP 周表的实扣数校准 costs.json 的单件 FBA 费：
 *   node scripts/calibrate-costs.mjs            只打印对比，不写文件
 *   node scripts/calibrate-costs.mjs --write    写回 costs.json
 *
 * 平季取 31~41 周（到 10-10），旺季取 43~47 周（10-18 起）；42 周跨 10-15 不用，48 周起 ERP 不可靠不用。
 * 某一季销量不足 MIN_UNITS 时，按利润表的旺 / 平季比例从另一季推；两季都不足就不校准。
 * 写的是 fbaPeakActual / fbaOffPeakActual，利润表算出来的 fbaPeak / fbaOffPeak 原样保留，
 * estimateProfit 优先用 Actual。佣金率（commissionRate）不在这里自动写，只列出偏离 15% 的供人工决定。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data')
const OFF_WEEKS = [31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41]
const PEAK_WEEKS = [43, 44, 45, 46, 47]
const MIN_UNITS = 50
const write = process.argv.includes('--write')

const num = (v) => {
  const n = parseFloat(String(v ?? '').replace(/[%,]/g, ''))
  return Number.isFinite(n) ? n : 0
}
const round2 = (n) => Math.round(n * 100) / 100
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))

const acc = new Map()
for (const [season, weeks] of [
  ['off', OFF_WEEKS],
  ['peak', PEAK_WEEKS],
]) {
  for (const w of weeks) {
    const week = readJson(join(DATA, 'weeks', `${w}周.json`))
    const ix = Object.fromEntries(week.columns.map((c, i) => [c, i]))
    for (const row of week.rows) {
      const v = row.values
      const key = `${String(v[ix['店铺']]).split('-')[0].trim()}::${String(v[ix['ASIN']] ?? '').trim()}`
      const a = acc.get(key) || { off: { units: 0, fba: 0 }, peak: { units: 0, fba: 0 }, sales: 0, commission: 0 }
      a[season].units += num(v[ix['销量']])
      a[season].fba += -num(v[ix['FBA发货费']])
      a.sales += num(v[ix['销售额']])
      a.commission += -num(v[ix['平台费']])
      acc.set(key, a)
    }
  }
}

const costsPath = join(DATA, 'costs.json')
const costs = readJson(costsPath)
const changed = []
const commissionOdd = []
for (const [key, c] of Object.entries(costs.items)) {
  const a = acc.get(key)
  if (!a) continue
  // ERP 那几周 FBA 费空着 / 被退款冲成 0 或负：不算实扣，免得 0 盖掉表里的费用、利润虚高
  const off = a.off.units >= MIN_UNITS && a.off.fba > 0 ? a.off.fba / a.off.units : null
  const peak = a.peak.units >= MIN_UNITS && a.peak.fba > 0 ? a.peak.fba / a.peak.units : null
  const ratio = c.fbaPeak > 0 && c.fbaOffPeak > 0 ? c.fbaPeak / c.fbaOffPeak : null
  const offActual = off ?? (peak != null && ratio ? peak / ratio : null)
  const peakActual = peak ?? (off != null && ratio ? off * ratio : null)
  if (offActual != null && peakActual != null) {
    c.fbaOffPeakActual = round2(offActual)
    c.fbaPeakActual = round2(peakActual)
    changed.push({ key, name: c.name, sheet: [c.fbaOffPeak, c.fbaPeak], actual: [c.fbaOffPeakActual, c.fbaPeakActual], units: [a.off.units, a.peak.units] })
  }
  if (a.sales >= 500) {
    const rate = a.commission / a.sales
    if (Math.abs(rate - 0.15) > 0.02) commissionOdd.push({ key, name: c.name, rate: round2(rate * 100), set: c.commissionRate ?? null })
  }
}

for (const r of changed) {
  const d = (i) => (r.sheet[i] > 0 ? `${Math.round((r.actual[i] / r.sheet[i] - 1) * 100)}%` : '—')
  console.log(`${r.key} ${r.name || ''}  平季 ${r.sheet[0]} → ${r.actual[0]}（${d(0)}，${r.units[0]} 件）  旺季 ${r.sheet[1]} → ${r.actual[1]}（${d(1)}，${r.units[1]} 件）`)
}
console.log(`\nFBA 费校准 ${changed.length} 个 ASIN`)
console.log('\nERP 实扣佣金率偏离 15% 超过 2 个点的（commissionRate 需人工写进 costs.json）：')
for (const r of commissionOdd) console.log(`  ${r.key} ${r.name || ''}  ERP ${r.rate}%  已配 ${r.set == null ? '无' : r.set}`)

if (write) {
  costs.fbaCalibration = { source: 'ERP 周表 FBA发货费 ÷ 销量', offPeakWeeks: '31~41周', peakWeeks: '43~47周', minUnits: MIN_UNITS, updatedAt: new Date().toISOString().slice(0, 10) }
  writeFileSync(costsPath, `${JSON.stringify(costs, null, 2)}\n`)
  console.log(`\n已写回 ${costsPath}`)
} else {
  console.log('\n未写文件（加 --write 写回）')
}
