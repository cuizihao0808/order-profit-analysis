import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { NaiveUiResolver } from 'unplugin-vue-components/resolvers'
import {
  readdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
} from 'node:fs'
import { resolve, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import {
  AD_PERF_FIELDS,
  normalizeInventoryProduct,
} from './src/lib/dataPipeline.js'
import {
  applyShippedChange,
  findInvalidShippedEntries,
  findPlanAsinIssues,
  parseCsv,
  parseReplenishmentPlan,
} from './src/lib/replenishmentPlan.js'
import {
  DEFAULT_RESTOCK_CONFIG,
  buildRestockBasis,
  collectRestockHistories,
  hasRestockColumns,
} from './src/lib/restockRules.js'

const require = createRequire(import.meta.url)
const PDFDocument = require('pdfkit')

const DATA_DIR = 'src/data'
const WEEKS_DIR = 'src/data/weeks'
const PRODUCTS_DIR = 'src/data/products'
const REPLENISH_DIR = 'src/data/replenishment'
const REPLENISH_SHIPPED_FILE = `${REPLENISH_DIR}/shipped.json`
const WEEK_LISTINGS_DIR = 'src/data/week-listings'
const DEV_SESSION_ID = String(Date.now())
const MAX_PDF_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_PDF_IMAGES_PER_ROW = 12
const PDF_IMAGE_TIMEOUT_MS = 8_000
const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024

// 补货配置：按文件修改时间重新读，改 restockConfig.js（比如黑五后加大促周）不用重启
let restockConfigCache = { mtimeMs: -1, data: { ...DEFAULT_RESTOCK_CONFIG } }

async function loadRestockConfigData() {
  const configPath = fp(`${DATA_DIR}/restockConfig.js`)
  if (!existsSync(configPath)) return { ...DEFAULT_RESTOCK_CONFIG }
  const { mtimeMs } = statSync(configPath)
  if (mtimeMs !== restockConfigCache.mtimeMs) {
    try {
      const mod = await import(`${pathToFileURL(configPath).href}?v=${mtimeMs}`)
      restockConfigCache = { mtimeMs, data: { ...DEFAULT_RESTOCK_CONFIG, ...(mod.restockConfig || {}) } }
    } catch (e) {
      console.warn(`[restock-config] 读取失败，沿用上一次的配置：${e.message}`)
      restockConfigCache = { ...restockConfigCache, mtimeMs }
    }
  }
  return restockConfigCache.data
}

/* ============== 主数据字段定义（服务端与前端共享同一 schema） ============== */
/**
 * ASIN 主数据只保留下列字段，其它信息全部从 xlsx 快照按周读取。
 * 店铺归属由文件所在的 shopId 决定（src/data/products/{shopId}.json），
 * 因此 product 记录里不再冗余保存 shop 字段。
 */
const MASTER_FIELDS = [
  { key: 'asin', column: 'ASIN' },
  { key: 'parentAsin', column: '父ASIN' },
  { key: 'name', column: '品名' },
]

/* ============== 工具函数 ============== */
function fp(...parts) {
  return resolve(process.cwd(), ...parts)
}

function readJson(path, fallback) {
  const p = fp(path)
  if (!existsSync(p)) return fallback
  try {
    return JSON.parse(readFileSync(p, 'utf-8'))
  } catch {
    return fallback
  }
}

function writeJson(path, data) {
  const p = fp(path)
  if (!existsSync(dirname(p))) mkdirSync(dirname(p), { recursive: true })
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
  renameSync(tmp, p)
}

function isSafePathSegment(value) {
  const segment = String(value || '').trim()
  return !!segment && segment !== '.' && segment !== '..' && !/[\\/\0]/.test(segment)
}

function isSafeShopId(value) {
  return /^shop-[a-z0-9-]+$/.test(String(value || '').trim())
}

/* ============== 补货批次计划：src/data/replenishment/*.csv ============== */
/** 读取全部补货清单；同一店铺有多个文件时取修改时间最新的那个 */
function readReplenishmentPlans() {
  const dir = fp(REPLENISH_DIR)
  if (!existsSync(dir)) return { plans: [], warnings: [] }
  const byShop = new Map()
  const warnings = []
  const files = readdirSync(dir).filter((name) => /.csv$/i.test(name) && !name.startsWith('~$')).sort()
  for (const file of files) {
    const stat = statSync(fp(REPLENISH_DIR, file))
    if (stat.size > MAX_IMPORT_FILE_BYTES) {
      warnings.push(`${file}：超过 ${MAX_IMPORT_FILE_BYTES / 1024 / 1024} MB 限制，已跳过`)
      continue
    }
    try {
      const rows = parseCsv(readFileSync(fp(REPLENISH_DIR, file), 'utf-8'))
      const plan = { ...parseReplenishmentPlan(rows, { refDate: stat.mtime }), file, updatedAt: stat.mtime.toISOString() }
      for (const issue of findPlanAsinIssues(plan)) warnings.push(`${file}：${issue}`)
      const existing = byShop.get(plan.shop)
      if (existing) {
        const [keep, drop] = existing.updatedAt >= plan.updatedAt ? [existing, plan] : [plan, existing]
        warnings.push(`${drop.file}：与 ${keep.file} 同属店铺 ${plan.shop}，已使用较新的 ${keep.file}`)
        byShop.set(plan.shop, keep)
      } else {
        byShop.set(plan.shop, plan)
      }
    } catch (e) {
      warnings.push(`${file}：${e.message}`)
    }
  }
  return { plans: [...byShop.values()], warnings }
}

/* ============== products：按店铺拆分文件 ============== */
function productFilePath(shopId) {
  return `${PRODUCTS_DIR}/${shopId}.json`
}

function readProductsByShop(shopId) {
  const list = readJson(productFilePath(shopId), [])
  return Array.isArray(list) ? list.map(normalizeInventoryProduct) : []
}

function writeProductsByShop(shopId, list) {
  const normalized = Array.isArray(list) ? list.map(normalizeInventoryProduct) : []
  writeJson(productFilePath(shopId), normalized)
}

/** 读全部 shop 的产品并附上 shopId，供前端拉平使用 */
function readAllProducts(shops) {
  const all = []
  for (const s of shops) {
    for (const p of readProductsByShop(s.id)) {
      all.push({ ...p, shopId: s.id })
    }
  }
  return all
}

/** 查找某 ASIN 所在的 shopId（全店扫描） */
function findShopIdByAsin(shops, asin) {
  for (const s of shops) {
    const list = readProductsByShop(s.id)
    if (list.some((p) => normalizeAsin(p.asin) === normalizeAsin(asin))) return s.id
  }
  return ''
}

function sendJson(res, code, body) {
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/** 客户端请求有问题：带状态码，统一在 catch 里回 4xx，不当成 500 */
class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** 请求体上限：本地仓 PDF 的行数据最大，几百行也远小于这个 */
const MAX_BODY_BYTES = 5 * 1024 * 1024

function readBody(req) {
  return new Promise((resolveP, rejectP) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (c) => {
      if (tooLarge) return
      size += c.length
      if (size > MAX_BODY_BYTES) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (tooLarge) return rejectP(new HttpError(413, '请求体过大'))
      const raw = Buffer.concat(chunks).toString('utf-8')
      if (!raw) return resolveP(null)
      try {
        resolveP(JSON.parse(raw))
      } catch {
        rejectP(new HttpError(400, '请求体不是合法 JSON'))
      }
    })
    req.on('error', rejectP)
  })
}

/** 读 JSON 对象请求体：数组、数字等一律 400 */
async function readObjectBody(req) {
  const body = await readBody(req)
  if (body == null) return {}
  if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '请求体必须是 JSON 对象')
  return body
}

/** 路径参数解码：%E0%A4%A 这种坏编码回 400 */
function decodePathParam(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new HttpError(400, '路径编码无效')
  }
}

const normalizeAsin = (v) => String(v ?? '').trim().toUpperCase()

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)(:\d+)?$/i

/**
 * /api 挂在 Vite 自带的 host 检查、CORS 中间件前面，得自己挡：
 * - Host 不是本机（DNS rebinding）→ 403
 * - 带了非本机的 Origin（别的网站发起的跨站请求）→ 403
 * - 写操作带请求体却不是 application/json（text/plain 表单可以不经预检直接跨站发）→ 415
 * 返回 [status, message]，放行返回 null。
 */
function rejectUnsafeRequest(req) {
  const host = String(req.headers.host || '')
  if (!LOCAL_HOST_RE.test(host)) return [403, '只允许本机访问']
  const origin = req.headers.origin
  if (origin && origin !== 'null') {
    try {
      if (!LOCAL_HOST_RE.test(new URL(origin).host)) return [403, '不允许跨站请求']
    } catch {
      return [403, '不允许跨站请求']
    }
  } else if (origin === 'null') {
    return [403, '不允许跨站请求']
  }
  const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding']
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && hasBody) {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    if (type !== 'application/json') return [415, '请求体必须是 application/json']
  }
  return null
}

function sanitizeFilename(name, fallback = 'export') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .trim()
  return cleaned || fallback
}

/** 私网 / 本机 / 保留 IPv4 */
function isPrivateIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  )
}

/**
 * PDF 里的商品图只从公网 https 拉：挡掉本机、私网、IPv6 字面量、.localhost / .local、带账号密码的 URL。
 * 重定向在 readRemoteImageBuffer 里不跟（redirect: 'manual'），免得公网地址跳到内网。
 */
export function isAllowedPdfImageUrl(value) {
  try {
    const url = new URL(String(value || '').trim())
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return false
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    // IPv6 字面量（hostname 带方括号）一律不拉：商品图都是域名
    if (host.startsWith('[') || host.includes(':')) return false
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false
    // 纯数字 / 十六进制写法的 IP（如 2130706433、0x7f000001）URL 会规整成点分，这里再兜底
    if (/^[\d.]+$/.test(host) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false
    return !isPrivateIpv4(host)
  } catch {
    return false
  }
}

async function readRemoteImageBuffer(url) {
  if (!isAllowedPdfImageUrl(url)) return null
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(PDF_IMAGE_TIMEOUT_MS), redirect: 'manual' })
    if (!response.ok || !response.body) return null
    const length = Number(response.headers.get('content-length'))
    if (Number.isFinite(length) && length > MAX_PDF_IMAGE_BYTES) return null

    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_PDF_IMAGE_BYTES) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))
  } catch {
    return null
  }
}

function choosePdfFont() {
  const winFonts = resolve(process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows', 'Fonts')
  // .ttc 是字体集合，PDFKit 需要同时给出 family（PostScript 名）才能加载
  const candidates = [
    { path: '/System/Library/Fonts/Supplemental/Arial Unicode.ttf' },
    { path: '/System/Library/Fonts/STHeiti Medium.ttc', family: 'STHeitiSC-Medium' },
    { path: '/System/Library/Fonts/PingFang.ttc', family: 'PingFangSC-Regular' },
    { path: resolve(winFonts, 'msyh.ttc'), family: 'MicrosoftYaHei' },
    { path: resolve(winFonts, 'simhei.ttf') },
    { path: resolve(winFonts, 'simsun.ttc'), family: 'SimSun' },
  ]
  return candidates.find((c) => existsSync(c.path)) || null
}

function parsePositiveNumber(value) {
  if (value == null || value === '') return NaN
  const n = Number(String(value).replace(/[$,\s]/g, '').replace(/%$/, ''))
  return Number.isFinite(n) && n > 0 ? n : NaN
}

function parsePackageDimsCm(sizeText) {
  const raw = String(sizeText || '').trim()
  if (!raw) return null
  const nums = raw.match(/\d+(?:\.\d+)?/g) || []
  if (nums.length < 3) return null
  const dims = nums.slice(0, 3).map((v) => Number(v))
  if (dims.some((n) => !Number.isFinite(n) || n <= 0)) return null
  return dims
}

function inferWeightType(rawWeightType, itemWeight, packageSize) {
  const explicit = String(rawWeightType || '').trim()
  if (explicit && explicit !== '—') return explicit

  const itemWeightG = parsePositiveNumber(itemWeight)
  if (!Number.isFinite(itemWeightG)) return '—'

  const dims = parsePackageDimsCm(packageSize)
  if (!dims) return '—'

  const [lengthCm, widthCm, heightCm] = dims
  const volumetricWeightG = (lengthCm * widthCm * heightCm * 1000) / 6000
  return itemWeightG > volumetricWeightG ? '实重' : '抛重'
}

async function generateLocalWarehousePdfBuffer(payload) {
  const weekId = String(payload?.weekId || '').trim() || '周次'
  const shopName = String(payload?.shopName || '').trim() || '店铺'
  const rows = Array.isArray(payload?.rows) ? payload.rows : []

  const doc = new PDFDocument({ size: 'A4', margin: 18, bufferPages: true })
  const chunks = []
  doc.on('data', (c) => chunks.push(c))
  const done = new Promise((resolveP, rejectP) => {
    doc.on('end', resolveP)
    doc.on('error', rejectP)
  })

  const pdfFont = choosePdfFont()
  if (pdfFont) doc.font(pdfFont.path, pdfFont.family)

  const pageWidth = doc.page.width
  const pageHeight = doc.page.height
  const marginLeft = 18
  const marginRight = 18
  const marginTop = 18
  const marginBottom = 24
  const contentWidth = pageWidth - marginLeft - marginRight
  const tableTopGap = 4
  const cellPadding = 5
  const maxImageCount = rows.reduce((m, r) => {
    const c = Array.isArray(r?.images) ? r.images.filter((x) => String(x || '').trim()).length : 0
    return Math.max(m, c)
  }, 0)
  const imageCols = 1
  const baseImageSize = rows.length <= 6 ? 52 : rows.length <= 10 ? 46 : rows.length <= 16 ? 40 : 36
  const imageSize = baseImageSize
  const imageGap = 3
  const imageCache = new Map()

  const colWidths = [0.22, 0.14, 0.12, 0.07, 0.10, 0.09, 0.07, 0.07, 0.12].map((r) => contentWidth * r)
  const headers = ['产品图片（多图）', '品名', 'FNSKU', '本地仓库', '包装尺寸/cm', '单品重量/g', '重量类型', '包装类型', '备注']

  const colX = [marginLeft]
  for (let i = 1; i < colWidths.length; i++) colX[i] = colX[i - 1] + colWidths[i - 1]

  let cursorY = marginTop
  let pageNo = 1

  const drawPageTitle = () => {
    const bandHeight = 30
    doc.save()
    doc.rect(marginLeft, cursorY, contentWidth, bandHeight).fill('#edf3ff')
    doc.restore()
    doc.rect(marginLeft, cursorY, contentWidth, bandHeight).stroke('#d3def5')

    doc.fontSize(13).fillColor('#0f172a').text(`${shopName} 本地仓库清单`, marginLeft + 8, cursorY + 7, {
      width: contentWidth * 0.62,
    })
    doc.fontSize(8.4).fillColor('#334155')
    doc.text(`周次：${weekId}`, marginLeft + contentWidth * 0.62, cursorY + 7, {
      width: contentWidth * 0.38 - 8,
      align: 'right',
    })
    doc.text(`总行数：${rows.length}    第 ${pageNo} 页`, marginLeft + contentWidth * 0.62, cursorY + 17, {
      width: contentWidth * 0.38 - 8,
      align: 'right',
    })
    cursorY += bandHeight
  }

  const drawTableHeader = () => {
    const headerHeight = 18
    for (let i = 0; i < headers.length; i++) {
      const x = colX[i]
      doc.save()
      doc.rect(x, cursorY, colWidths[i], headerHeight).fill('#e2e8f0')
      doc.restore()
      doc.rect(x, cursorY, colWidths[i], headerHeight).stroke('#c3cfde')
      const label = headers[i]
      const headerFontSize = i === 5 ? 7.8 : 8.2
      doc.fontSize(headerFontSize).fillColor('#0f172a')
      const h = doc.heightOfString(label, { width: colWidths[i] - cellPadding * 2 })
      const textY = cursorY + Math.max(1, (headerHeight - h) / 2)
      doc.text(label, x + cellPadding, textY, {
        width: colWidths[i] - cellPadding * 2,
        align: 'left',
        lineBreak: i === 5 ? false : true,
      })
    }
    cursorY += headerHeight
  }

  const addPageIfNeeded = (requiredHeight) => {
    if (cursorY + requiredHeight <= pageHeight - marginBottom) return
    doc.addPage({ size: 'A4', margin: 18 })
    if (pdfFont) doc.font(pdfFont.path, pdfFont.family)
    pageNo += 1
    cursorY = marginTop
    drawPageTitle()
    cursorY += tableTopGap
    drawTableHeader()
  }

  const getImageBuffer = async (url) => {
    const key = String(url || '').trim()
    if (!key) return null
    if (imageCache.has(key)) return imageCache.get(key)
    const buffer = await readRemoteImageBuffer(key)
    imageCache.set(key, buffer)
    return buffer
  }

  drawPageTitle()
  cursorY += tableTopGap
  drawTableHeader()

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]
    const fnsku = String(row?.fnsku || '').trim() || '—'
    const name = String(row?.name || '').trim() || '—'
    const localWarehouse =
      row?.localWarehouse == null || row?.localWarehouse === ''
        ? '0'
        : String(row.localWarehouse)
    const packageSize = String(row?.packageSize || '').trim() || '—'
    const packageType = String(row?.packageType || '').trim() || '—'
    const itemWeight = String(row?.itemWeight || '').trim() || '—'
    const weightType = inferWeightType(row?.weightType, row?.itemWeight, row?.packageSize)
    const note = String(row?.note ?? row?.notes ?? row?.remark ?? '').trim() || '—'
    const images = Array.isArray(row?.images)
      ? row.images.map((x) => String(x || '').trim()).filter(Boolean).slice(0, MAX_PDF_IMAGES_PER_ROW)
      : []

    const imageRows = Math.max(1, Math.ceil(images.length / imageCols))
    const imageBlockHeight = images.length
      ? imageRows * imageSize + (imageRows - 1) * imageGap
      : 16

    const displayName = name
    doc.fontSize(8.2)
    const oneLineHeight = Math.max(12, Math.ceil(doc.currentLineHeight()))
    const textHeightName = Math.max(16, doc.heightOfString(displayName, { width: colWidths[1] - cellPadding * 2 }))
    const textHeightFnsku = oneLineHeight
    const textHeightQty = oneLineHeight
    const textHeightSize = Math.max(14, doc.heightOfString(packageSize, { width: colWidths[4] - cellPadding * 2 }))
    const textHeightWeight = oneLineHeight
    const textHeightWeightType = oneLineHeight
    const textHeightType = Math.max(14, doc.heightOfString(packageType, { width: colWidths[7] - cellPadding * 2 }))
    const textHeightNote = Math.max(14, doc.heightOfString(note, { width: colWidths[8] - cellPadding * 2 }))

    const rowHeight = Math.max(
      imageBlockHeight + cellPadding * 2,
      textHeightName + cellPadding * 2,
      textHeightFnsku + cellPadding * 2,
      textHeightQty + cellPadding * 2,
      textHeightSize + cellPadding * 2,
      textHeightWeight + cellPadding * 2,
      textHeightWeightType + cellPadding * 2,
      textHeightType + cellPadding * 2,
      textHeightNote + cellPadding * 2,
      24,
    )

    addPageIfNeeded(rowHeight + 0.5)

    if (rowIndex % 2 === 1) {
      doc.save()
      doc.rect(marginLeft, cursorY, contentWidth, rowHeight).fill('#fafcff')
      doc.restore()
    }

    for (let i = 0; i < colWidths.length; i++) {
      doc.rect(colX[i], cursorY, colWidths[i], rowHeight).stroke('#d0d9e6')
    }

    doc.fontSize(8.2).fillColor('#0f172a')
    const nameY = cursorY + Math.max(cellPadding, (rowHeight - textHeightName) / 2)
    const fnskuY = cursorY + Math.max(cellPadding, (rowHeight - textHeightFnsku) / 2)
    const qtyY = cursorY + Math.max(cellPadding, (rowHeight - textHeightQty) / 2)
    const sizeY = cursorY + Math.max(cellPadding, (rowHeight - textHeightSize) / 2)
    const weightY = cursorY + Math.max(cellPadding, (rowHeight - textHeightWeight) / 2)
    const weightTypeY = cursorY + Math.max(cellPadding, (rowHeight - textHeightWeightType) / 2)
    const typeY = cursorY + Math.max(cellPadding, (rowHeight - textHeightType) / 2)
    const noteY = cursorY + Math.max(cellPadding, (rowHeight - textHeightNote) / 2)

    doc.text(displayName, colX[1] + cellPadding, nameY, {
      width: colWidths[1] - cellPadding * 2,
      align: 'left',
    })
    doc.text(fnsku, colX[2] + cellPadding, fnskuY, {
      width: colWidths[2] - cellPadding * 2,
      lineBreak: false,
      align: 'left',
    })
    doc.text(localWarehouse, colX[3] + cellPadding, qtyY, {
      width: colWidths[3] - cellPadding * 2,
      lineBreak: false,
      align: 'left',
    })
    doc.text(packageSize, colX[4] + cellPadding, sizeY, {
      width: colWidths[4] - cellPadding * 2,
      align: 'left',
    })
    doc.text(itemWeight, colX[5] + cellPadding, weightY, {
      width: colWidths[5] - cellPadding * 2,
      lineBreak: false,
      align: 'left',
    })
    doc.text(weightType, colX[6] + cellPadding, weightTypeY, {
      width: colWidths[6] - cellPadding * 2,
      lineBreak: false,
      align: 'left',
    })
    doc.text(packageType, colX[7] + cellPadding, typeY, {
      width: colWidths[7] - cellPadding * 2,
      align: 'left',
    })
    doc.text(note, colX[8] + cellPadding, noteY, {
      width: colWidths[8] - cellPadding * 2,
      align: 'left',
    })

    const imageOffsetY = cursorY + (rowHeight - imageBlockHeight) / 2
    if (!images.length) {
      doc.fillColor('#64748b').text('—', colX[0] + cellPadding, imageOffsetY, { align: 'left' })
      doc.fillColor('#0f172a')
    } else {
      for (let idx = 0; idx < images.length; idx++) {
        const imgX = colX[0] + cellPadding + (idx % imageCols) * (imageSize + imageGap)
        const imgY = imageOffsetY + Math.floor(idx / imageCols) * (imageSize + imageGap)
        const buf = await getImageBuffer(images[idx])
        if (!buf) {
          doc.save()
          doc.rect(imgX, imgY, imageSize, imageSize).fill('#f1f5f9')
          doc.restore()
          doc.rect(imgX, imgY, imageSize, imageSize).stroke('#d0d9e6')
          doc.fillColor('#64748b').fontSize(7.2).text('加载失败', imgX + 5, imgY + imageSize / 2 - 4)
          doc.fillColor('#0f172a').fontSize(8.2)
          continue
        }
        try {
          doc.image(buf, imgX, imgY, {
            fit: [imageSize, imageSize],
            align: 'center',
            valign: 'center',
          })
          doc.rect(imgX, imgY, imageSize, imageSize).stroke('#d0d9e6')
        } catch {
          doc.save()
          doc.rect(imgX, imgY, imageSize, imageSize).fill('#f1f5f9')
          doc.restore()
          doc.rect(imgX, imgY, imageSize, imageSize).stroke('#d0d9e6')
          doc.fillColor('#64748b').fontSize(7).text('格式不支持', imgX + 2, imgY + imageSize / 2 - 4)
          doc.fillColor('#0f172a').fontSize(8.2)
        }
      }
    }

    cursorY += rowHeight
  }

  const range = doc.bufferedPageRange()
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i)
    doc.fontSize(8).fillColor('#64748b')
    doc.text(`页码 ${i + 1}/${range.count}`, marginLeft, pageHeight - marginBottom - 10, {
      width: contentWidth,
      align: 'right',
      lineBreak: false,
    })
  }

  doc.end()
  await done
  return Buffer.concat(chunks)
}

function genShopId(existing) {
  // 删掉的店铺产品文件还在：编号不复用，免得新店铺接手旧店铺的产品
  let fileIds = []
  try {
    fileIds = readdirSync(fp(DATA_DIR, 'products'))
      .filter((f) => /^shop-\d+\.json$/.test(f))
      .map((f) => f.replace(/\.json$/, ''))
  } catch {
    /* 没有 products 目录 */
  }
  const nums = [...existing.map((x) => x.id), ...fileIds]
    .filter((v) => typeof v === 'string' && v.startsWith('shop-'))
    .map((v) => Number(v.slice(5)))
    .filter((n) => Number.isFinite(n))
  const next = (nums.length ? Math.max(...nums) : 0) + 1
  return `shop-${next}`
}

const SHOP_NAME_ALIAS = new Map([
  ['LPH-主店三号-US', 'LPH-主店三号'],
])

function normalizeShopName(name) {
  const raw = String(name || '').trim()
  if (!raw) return ''
  return SHOP_NAME_ALIAS.get(raw) || raw
}

function buildShopNameToIdMap(shops) {
  const map = new Map()
  for (const s of shops || []) {
    const original = String(s?.name || '').trim()
    const normalized = normalizeShopName(original)
    if (original && !map.has(original)) map.set(original, s.id)
    if (normalized && !map.has(normalized)) map.set(normalized, s.id)
  }
  return map
}

/* ============== 每日 MCP 快照：src/data/daily/{拉取日}.json ============== */
const DAILY_DIR = 'src/data/daily'

function dailySnapshotFiles() {
  const dir = fp(DAILY_DIR)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
}

/* ============== 逐日数据：src/data/daily-facts/{PT日}.json + 成本表 ============== */
const FACTS_DIR = 'src/data/daily-facts'

/** 全部逐日数据，按日期升序（区间利润页用） */
function readDailyFacts() {
  const dir = fp(FACTS_DIR)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .map((f) => readJson(`${FACTS_DIR}/${f}`, null))
    .filter((d) => d && d.items)
}

/** 全部每日快照，按拉取日升序 */
function readDailySnapshots() {
  return dailySnapshotFiles()
    .map((f) => readJson(`${DAILY_DIR}/${f}`, null))
    .filter((d) => d && Array.isArray(d.items))
}

/**
 * 某周没有 Listing 表时的替身：销售截止日在周末当天到其后 7 天内、最早的一份每日快照。
 * 只用到它的 30 天销量 / Vine 赠品量（算 Vine 占比）和可售（断货周判断）。
 */
function dailyListingRecordsFor(week, dailies, shops) {
  const end = String(week?.endDate || '')
  if (!end) return []
  const limit = new Date(`${end}T00:00:00Z`)
  limit.setUTCDate(limit.getUTCDate() + 7)
  const until = limit.toISOString().slice(0, 10)
  const daily = dailies.find((d) => d.salesThrough >= end && d.salesThrough <= until)
  if (!daily) return []
  const shopNameByCode = new Map(shops.map((s) => [String(s.name || '').split('-')[0].trim(), s.name]))
  return daily.items
    .filter((it) => shopNameByCode.has(it.shopCode))
    .map((it) => ({
      asin: it.asin,
      shopName: shopNameByCode.get(it.shopCode),
      monthSales: it.fields?.monthSales,
      vineGiftSales: it.fields?.vineGiftSales,
      sellable: it.fields?.sellable,
    }))
}

/* ============== 静态补货：每个「店铺 + ASIN」的月销量 ============== */
let restockBasisCache = { key: '', data: null }

/** 读全部周快照 + 各周 Listing 摘要（src/data/week-listings），算每个 ASIN 的月销量；周次、导入时间、配置不变就用缓存 */
function readRestockBasis(config) {
  const weeks = readJson(`${DATA_DIR}/weeks.json`, [])
  const shops = readJson(`${DATA_DIR}/shops.json`, [])
  const key = JSON.stringify([
    weeks.map((w) => [w.id, w.importedAt]),
    shops.map((s) => [s.id, s.name]),
    config,
    dailySnapshotFiles(),
  ])
  if (restockBasisCache.key === key) return restockBasisCache.data

  const shopIdByName = buildShopNameToIdMap(shops)
  const snapshots = {}
  const listings = {}
  for (const w of weeks) {
    if (!isSafePathSegment(w?.id)) continue
    const snap = readJson(`${WEEKS_DIR}/${w.id}.json`, null)
    if (!snap) continue
    snapshots[w.id] = snap
    // 31~48 周当时导入的 Listing 表，只留补货月销要用的字段（店铺 / 销量 / Vine 赠品 / 可售）
    const recs = readJson(`${WEEK_LISTINGS_DIR}/${w.id}.json`, null)
    if (Array.isArray(recs) && recs.length) listings[w.id] = recs
  }
  // 不再导 Listing 表的周：改用每日 MCP 快照补 Vine 占比和可售
  let dailies = null
  for (const w of weeks) {
    if (!snapshots[w.id] || listings[w.id]?.length) continue
    dailies = dailies || readDailySnapshots()
    const records = dailyListingRecordsFor(w, dailies, shops)
    if (records.length) listings[w.id] = records
  }
  const histories = collectRestockHistories({
    weeks,
    snapshots,
    listings,
    shopIdOf: (name) => shopIdByName.get(name) || shopIdByName.get(normalizeShopName(name)) || '',
  })
  const basis = {}
  for (const [k, history] of Object.entries(histories)) {
    const b = buildRestockBasis(history, config)
    if (b) basis[k] = b
  }
  const data = { weeks: weeks.filter((w) => hasRestockColumns(snapshots[w.id])).map((w) => w.id), basis }
  restockBasisCache = { key, data }
  return data
}

/* ============== Vite 插件 ============== */
function apiPlugin() {
  return {
    name: 'app-api',
    configureServer(server) {
      server.middlewares.use('/api', async (req, res, next) => {
        const url = (req.url || '').split('?')[0]
        const rejected = rejectUnsafeRequest(req)
        if (rejected) return sendJson(res, rejected[0], { error: rejected[1] })
        try {
          if (url === '/dev-session' && req.method === 'GET') {
            return sendJson(res, 200, { sessionId: DEV_SESSION_ID })
          }

          /* ---------- shops ---------- */
          if (url === '/shops' && req.method === 'GET') {
            return sendJson(res, 200, readJson(`${DATA_DIR}/shops.json`, []))
          }
          if (url === '/shops' && req.method === 'POST') {
            const body = await readObjectBody(req)
            if (typeof body.name !== 'string' || !body.name.trim()) return sendJson(res, 400, { error: 'name required' })
            body.name = body.name.trim()
            if (body.id != null && body.id !== '' && !isSafeShopId(body.id)) {
              return sendJson(res, 400, { error: '店铺 ID 格式无效' })
            }
            const shops = readJson(`${DATA_DIR}/shops.json`, [])
            if (shops.some((s) => s.name === body.name)) {
              return sendJson(res, 409, { error: '店铺名已存在' })
            }
            if (body.id && shops.some((s) => s.id === body.id)) {
              return sendJson(res, 409, { error: '店铺 ID 已存在' })
            }
            const shop = {
              id: body.id || genShopId(shops),
              name: body.name,
              country: body.country || '',
              note: body.note || '',
            }
            shops.push(shop)
            writeJson(`${DATA_DIR}/shops.json`, shops)
            return sendJson(res, 201, shop)
          }
          if (url.startsWith('/shops/')) {
            const id = decodePathParam(url.slice('/shops/'.length))
            if (!isSafeShopId(id)) return sendJson(res, 400, { error: '店铺 ID 格式无效' })
            const shops = readJson(`${DATA_DIR}/shops.json`, [])
            const idx = shops.findIndex((s) => s.id === id)
            if (idx < 0) return sendJson(res, 404, { error: 'not found' })
            if (req.method === 'PUT') {
              const body = await readObjectBody(req)
              // 只认这三个字段；改名也要查重
              const patch = {}
              for (const k of ['name', 'country', 'note']) {
                if (body[k] != null) patch[k] = String(body[k]).trim()
              }
              if ('name' in patch && !patch.name) return sendJson(res, 400, { error: 'name required' })
              if (patch.name && shops.some((s, i) => i !== idx && s.name === patch.name)) {
                return sendJson(res, 409, { error: '店铺名已存在' })
              }
              shops[idx] = { ...shops[idx], ...patch, id }
              writeJson(`${DATA_DIR}/shops.json`, shops)
              return sendJson(res, 200, shops[idx])
            }
            if (req.method === 'DELETE') {
              const removed = shops.splice(idx, 1)[0]
              writeJson(`${DATA_DIR}/shops.json`, shops)
              return sendJson(res, 200, removed)
            }
            return sendJson(res, 405, { error: 'method not allowed' })
          }

          /* ---------- products (主键 ASIN；按店铺分文件) ---------- */
          if (url === '/products' && req.method === 'GET') {
            const shops = readJson(`${DATA_DIR}/shops.json`, [])
            return sendJson(res, 200, readAllProducts(shops))
          }
          if (url === '/products' && req.method === 'POST') {
            const body = await readObjectBody(req)
            body.asin = normalizeAsin(body.asin)
            if (!body.asin) return sendJson(res, 400, { error: 'asin required' })
            if (!body.shopId) return sendJson(res, 400, { error: 'shopId required' })
            if (!isSafeShopId(body.shopId)) return sendJson(res, 400, { error: '店铺 ID 格式无效' })
            const shops = readJson(`${DATA_DIR}/shops.json`, [])
            if (!shops.some((s) => s.id === body.shopId)) {
              return sendJson(res, 400, { error: 'shopId 不存在' })
            }
            // 全局唯一性检查
            if (findShopIdByAsin(shops, body.asin)) {
              return sendJson(res, 409, { error: 'ASIN 已存在' })
            }
            const list = readProductsByShop(body.shopId)
            const product = {
              asin: body.asin,
              parentAsin: body.parentAsin ?? '',
              name: body.name ?? '',
              productTitle: body.productTitle ?? '',
              invoiceStatus: body.invoiceStatus ?? '',
              category: body.category ?? '正常',
              restockCycle:
                body.restockCycle == null || body.restockCycle === ''
                  ? 1
                  : Number(body.restockCycle),
              sellable: body.sellable ?? '',
              inbound: body.inbound ?? '',
              unsellable: body.unsellable ?? '',
              reserved: body.reserved ?? '',
              fbaTotal: body.fbaTotal ?? '',
              monthSales: body.monthSales ?? '',
              monthRevenue: body.monthRevenue ?? '',
              monthOrders: body.monthOrders ?? '',
              dailySales: body.dailySales ?? '',
              vineGiftSales: body.vineGiftSales ?? '',
              ...Object.fromEntries(AD_PERF_FIELDS.map((k) => [k, body[k] ?? ''])),
              packageSize: body.packageSize ?? '',
              packageType: body.packageType ?? '',
              packageCost1: body.packageCost1 ?? '',
              packageCost2: body.packageCost2 ?? '',
              outerCartonSize1: body.outerCartonSize1 ?? '',
              outerCartonSize2: body.outerCartonSize2 ?? '',
              maxCartonQty1: body.maxCartonQty1 ?? '',
              maxCartonQty2: body.maxCartonQty2 ?? '',
              packingMode: body.packingMode === 'full' ? 'full' : 'mixed',
              itemWeight: body.itemWeight ?? '',
              amazonMainImage: body.amazonMainImage ?? '',
              listingDetailImages: Array.isArray(body.listingDetailImages)
                ? body.listingDetailImages
                : [],
              productImage: body.productImage ?? '',
              productImages: Array.isArray(body.productImages) ? body.productImages : [],
              localWarehouse:
                body.localWarehouse == null || body.localWarehouse === ''
                  ? 0
                  : Number(body.localWarehouse),
              orderedQty:
                body.orderedQty == null || body.orderedQty === '' ? 0 : Number(body.orderedQty),
              firstSeenWeek: body.firstSeenWeek ?? '',
              lastSeenWeek: body.lastSeenWeek ?? '',
            }
            list.push(product)
            writeProductsByShop(body.shopId, list)
            return sendJson(res, 201, { ...product, shopId: body.shopId })
          }
          if (url.startsWith('/products/')) {
            const asin = normalizeAsin(decodePathParam(url.slice('/products/'.length)))
            const shops = readJson(`${DATA_DIR}/shops.json`, [])
            if (req.method === 'PUT') {
              const body = await readObjectBody(req)
              const explicitShopId = String(body.shopId || '').trim()
              if (explicitShopId && !isSafeShopId(explicitShopId)) {
                return sendJson(res, 400, { error: '店铺 ID 格式无效' })
              }
              if (explicitShopId && !shops.some((s) => s.id === explicitShopId)) {
                return sendJson(res, 400, { error: 'shopId 不存在' })
              }

              let shopId = ''
              if (explicitShopId) {
                const explicitList = readProductsByShop(explicitShopId)
                if (explicitList.some((p) => normalizeAsin(p.asin) === asin)) {
                  shopId = explicitShopId
                }
              }
              if (!shopId) {
                shopId = findShopIdByAsin(shops, asin)
              }
              if (!shopId) return sendJson(res, 404, { error: 'not found' })

              const list = readProductsByShop(shopId)
              const idx = list.findIndex((p) => normalizeAsin(p.asin) === asin)
              if (idx < 0) return sendJson(res, 404, { error: 'not found' })

              // 支持迁移到另一个店铺
              if (body.shopId && body.shopId !== shopId) {
                if (!shops.some((s) => s.id === body.shopId)) {
                  return sendJson(res, 400, { error: 'shopId 不存在' })
                }
                const removed = list.splice(idx, 1)[0]
                writeProductsByShop(shopId, list)
                const targetList = readProductsByShop(body.shopId)
                const merged = { ...removed, ...body, asin: removed.asin }
                delete merged.shopId
                targetList.push(merged)
                writeProductsByShop(body.shopId, targetList)
                return sendJson(res, 200, { ...merged, shopId: body.shopId })
              }
              const merged = { ...list[idx], ...body, asin: list[idx].asin }
              delete merged.shopId
              list[idx] = merged
              writeProductsByShop(shopId, list)
              return sendJson(res, 200, { ...list[idx], shopId })
            }
            if (req.method === 'DELETE') {
              const shopId = findShopIdByAsin(shops, asin)
              if (!shopId) return sendJson(res, 404, { error: 'not found' })
              const list = readProductsByShop(shopId)
              const idx = list.findIndex((p) => normalizeAsin(p.asin) === asin)
              if (idx < 0) return sendJson(res, 404, { error: 'not found' })
              const removed = list.splice(idx, 1)[0]
              writeProductsByShop(shopId, list)
              return sendJson(res, 200, { ...removed, shopId })
            }
            return sendJson(res, 405, { error: 'method not allowed' })
          }

          /* ---------- weeks ---------- */
          if (url === '/weeks' && req.method === 'GET') {
            return sendJson(res, 200, readJson(`${DATA_DIR}/weeks.json`, []))
          }
          if (url.startsWith('/weeks/') && url.includes('/notes/') && req.method === 'PUT') {
            const m = url.match(/^\/weeks\/([^/]+)\/notes\/([^/]+)$/)
            if (!m) return sendJson(res, 400, { error: 'bad request' })
            const id = decodePathParam(m[1])
            const asin = decodePathParam(m[2])
            if (!isSafePathSegment(id)) return sendJson(res, 400, { error: '周次 ID 格式无效' })
            const body = await readObjectBody(req)
            const note = typeof body.note === 'string' ? body.note : ''

            const data = readJson(`${WEEKS_DIR}/${id}.json`, null)
            if (!data) return sendJson(res, 404, { error: 'not found' })

            const notes = data.notes && typeof data.notes === 'object' ? { ...data.notes } : {}
            if (note.trim()) notes[asin] = note
            else delete notes[asin]
            data.notes = notes
            writeJson(`${WEEKS_DIR}/${id}.json`, data)
            return sendJson(res, 200, { ok: true, id, asin, note: notes[asin] || '' })
          }
          if (url.startsWith('/weeks/')) {
            const id = decodePathParam(url.slice('/weeks/'.length))
            if (!isSafePathSegment(id)) return sendJson(res, 400, { error: '周次 ID 格式无效' })
            if (req.method === 'GET') {
              const data = readJson(`${WEEKS_DIR}/${id}.json`, null)
              if (!data) return sendJson(res, 404, { error: 'not found' })
              return sendJson(res, 200, data)
            }
          }

          /* ---------- 补货批次计划 ---------- */
          if (url === '/replenishment' && req.method === 'GET') {
            const { plans, warnings } = readReplenishmentPlans()
            const shipped = readJson(REPLENISH_SHIPPED_FILE, {})
            // 旧版按 SKU + “MM/DD” 记录，新版按 ASIN + “YYYY-MM-DD”；旧标记不再生效，提示一下
            const legacy = Object.values(shipped).some((byAsin) =>
              Object.values(byAsin || {}).some((byDate) => Object.keys(byDate || {}).some((k) => !/^\d{4}-\d{2}-\d{2}$/.test(k))),
            )
            if (legacy) warnings.push('shipped.json 里有旧格式（SKU + MM/DD）的已发货标记，已不再生效，请重新标记')
            return sendJson(res, 200, { plans, warnings, shipped })
          }
          if (url === '/replenishment/shipped' && req.method === 'PUT') {
            const body = await readObjectBody(req)
            const shop = String(body.shop || '').trim()
            const entries = Array.isArray(body.entries)
              ? body.entries.map((e) => ({ asin: String(e?.asin ?? '').trim(), date: String(e?.date ?? '').trim() }))
              : []
            if (!shop) return sendJson(res, 400, { error: 'shop required' })
            if (typeof body.shipped !== 'boolean') return sendJson(res, 400, { error: 'shipped 必须为 true 或 false' })
            if (!entries.length || entries.length > 5000) return sendJson(res, 400, { error: 'entries 不能为空' })
            const plan = readReplenishmentPlans().plans.find((p) => p.shop === shop)
            if (!plan) return sendJson(res, 404, { error: `没有店铺 ${shop} 的补货清单` })
            const invalid = findInvalidShippedEntries(plan, entries)
            if (invalid.length) return sendJson(res, 400, { error: '计划中不存在的 ASIN / 批次日期', invalid })
            const next = applyShippedChange(
              readJson(REPLENISH_SHIPPED_FILE, {}),
              shop,
              entries,
              body.shipped,
              new Date().toISOString(),
            )
            writeJson(REPLENISH_SHIPPED_FILE, next)
            return sendJson(res, 200, { shop, shipped: next[shop] || {} })
          }

          /* ---------- 补货配置 ---------- */
          if (url === '/restock-config' && req.method === 'GET') {
            return sendJson(res, 200, await loadRestockConfigData())
          }
          if (url === '/daily-meta' && req.method === 'GET') {
            const latest = readDailySnapshots().at(-1)
            if (!latest) return sendJson(res, 200, null)
            const { items, ...meta } = latest
            return sendJson(res, 200, { ...meta, count: items?.length || 0 })
          }
          if (url === '/daily-facts' && req.method === 'GET') {
            return sendJson(res, 200, {
              days: readDailyFacts(),
              costs: readJson(`${DATA_DIR}/costs.json`, { items: {} }),
              // 建议补货的季节系数（scripts/seasonality.mjs 每周按 ABA 重算）
              seasonality: readJson(`${DATA_DIR}/seasonality.json`, null),
            })
          }
          if (url === '/restock-basis' && req.method === 'GET') {
            return sendJson(res, 200, readRestockBasis(await loadRestockConfigData()))
          }

          if (url === '/export/local-warehouse-pdf' && req.method === 'POST') {
            const body = await readObjectBody(req)
            const rows = Array.isArray(body.rows) ? body.rows : []
            if (!rows.length) return sendJson(res, 400, { error: 'rows required' })

            const weekId = String(body.weekId || '').trim() || '周次'
            const shopName = String(body.shopName || '').trim() || '店铺'
            const safeWeek = sanitizeFilename(weekId, '周次')
            const safeShop = sanitizeFilename(shopName, '店铺')
            const filename = `${safeWeek}-${safeShop}-本地仓库.pdf`

            const pdfBuffer = await generateLocalWarehousePdfBuffer({
              weekId,
              shopName,
              rows,
            })

            res.statusCode = 200
            res.setHeader('Content-Type', 'application/pdf')
            res.setHeader('Cache-Control', 'no-store')
            res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
            return res.end(pdfBuffer)
          }
        } catch (e) {
          if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message })
          return sendJson(res, 500, { error: String(e?.message || e) })
        }

        return next()
      })
    },
  }
}

export default defineConfig({
  plugins: [
    vue(),
    AutoImport({
      imports: ['vue'],
    }),
    Components({
      resolvers: [NaiveUiResolver()],
    }),
    apiPlugin(),
  ],
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules\/(vue|@vue)\//.test(id)) return 'vendor-vue'
          if (id.includes('node_modules/naive-ui')) return 'vendor-naive-ui'
          return undefined
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 8000,
    open: true,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    },
  },
})


