export const AD_PERF_FIELDS = [
  'adImpressions',
  'adClicks',
  'adCtr',
  'adSpend',
  'adCpc',
  'adOrders',
  'adSales',
  'adCvr',
  'adAcos',
  'adAcoas',
]

export function normalizeNumber(value, fallback = '') {
  if (value == null || value === '') return fallback
  const n = Number(String(value).replace(/,/g, '').trim())
  return Number.isFinite(n) ? n : fallback
}

function normalizeAdMetric(value, fallback = '') {
  if (value == null || value === '') return fallback
  const cleaned = String(value).replace(/[$,%\s]/g, '').trim()
  if (!cleaned) return fallback
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : fallback
}

function isAmazonMainImageUrl(url) {
  return /^https?:\/\/(?:[a-z0-9-]+\.)*media-amazon\.com\/images\//i.test(
    String(url || '').trim(),
  )
}

export function normalizeInventoryProduct(product) {
  const next = { ...product }
  next.fnsku = next.fnsku == null ? '' : String(next.fnsku).trim()
  next.productTitle = next.productTitle == null ? '' : String(next.productTitle).trim()
  next.invoiceStatus = next.invoiceStatus == null ? '' : String(next.invoiceStatus).trim()
  if (next.fbaTotal == null || next.fbaTotal === '') {
    next.fbaTotal = normalizeNumber(next.stock, '')
  } else {
    next.fbaTotal = normalizeNumber(next.fbaTotal, '')
  }
  next.sellable = normalizeNumber(next.sellable, '')
  next.inbound = normalizeNumber(next.inbound, '')
  next.unsellable = normalizeNumber(next.unsellable, '')
  next.reserved = normalizeNumber(next.reserved, '')
  next.localWarehouse = normalizeNumber(next.localWarehouse, 0)
  next.orderedQty = normalizeNumber(next.orderedQty, 0)
  next.monthSales = normalizeNumber(next.monthSales, '')
  next.monthRevenue = normalizeNumber(next.monthRevenue, '')
  next.monthOrders = normalizeNumber(next.monthOrders, '')
  next.dailySales = normalizeNumber(next.dailySales, '')
  next.vineGiftSales = normalizeNumber(next.vineGiftSales, '')
  next.adImpressions = normalizeAdMetric(next.adImpressions, '')
  next.adClicks = normalizeAdMetric(next.adClicks, '')
  next.adCtr = normalizeAdMetric(next.adCtr, '')
  next.adSpend = normalizeAdMetric(next.adSpend, '')
  next.adCpc = normalizeAdMetric(next.adCpc, '')
  next.adOrders = normalizeAdMetric(next.adOrders, '')
  next.adSales = normalizeAdMetric(next.adSales, '')
  next.adCvr = normalizeAdMetric(next.adCvr, '')
  next.adAcos = normalizeAdMetric(next.adAcos, '')
  next.adAcoas = normalizeAdMetric(next.adAcoas, '')

  const legacyPackageSize =
    (next.packageSize1 == null ? '' : String(next.packageSize1)) ||
    (next.packageSize2 == null ? '' : String(next.packageSize2))
  const legacyPackageType =
    (next.packageType1 == null ? '' : String(next.packageType1)) ||
    (next.packageType2 == null ? '' : String(next.packageType2))

  next.packageSize = next.packageSize == null ? legacyPackageSize : String(next.packageSize)
  next.packageType = next.packageType == null ? legacyPackageType : String(next.packageType)
  next.packageCost1 = normalizeNumber(next.packageCost1, '')
  next.packageCost2 = normalizeNumber(next.packageCost2, '')
  next.outerCartonSize1 = next.outerCartonSize1 == null ? '' : String(next.outerCartonSize1).trim()
  next.outerCartonSize2 = next.outerCartonSize2 == null ? '' : String(next.outerCartonSize2).trim()
  next.maxCartonQty1 = normalizeNumber(next.maxCartonQty1, '')
  next.maxCartonQty2 = normalizeNumber(next.maxCartonQty2, '')
  next.packingMode = next.packingMode === 'full' ? 'full' : 'mixed'
  next.itemWeight = normalizeNumber(next.itemWeight, '')
  const normalizedImages = Array.isArray(next.productImages)
    ? next.productImages
        .map((x) => String(x == null ? '' : x).trim())
        .filter(Boolean)
    : []
  const normalizedDetailImages = Array.isArray(next.listingDetailImages)
    ? next.listingDetailImages
        .map((x) => String(x == null ? '' : x).trim())
        .filter(Boolean)
    : []
  const normalizedProductImage = String(next.productImage == null ? '' : next.productImage).trim()
  const rawAmazonMainImage = String(next.amazonMainImage == null ? '' : next.amazonMainImage).trim()
  const normalizedAmazonMainImage = isAmazonMainImageUrl(rawAmazonMainImage)
    ? rawAmazonMainImage
    : ''
  const fallbackAmazonMainImage = isAmazonMainImageUrl(normalizedProductImage)
    ? normalizedProductImage
    : ''
  if (normalizedAmazonMainImage && !normalizedImages.includes(normalizedAmazonMainImage)) {
    normalizedImages.unshift(normalizedAmazonMainImage)
  }
  if (normalizedProductImage && !normalizedImages.includes(normalizedProductImage)) {
    normalizedImages.unshift(normalizedProductImage)
  }
  next.productImages = normalizedImages
  next.listingDetailImages = normalizedDetailImages.length
    ? Array.from(new Set(normalizedDetailImages))
    : Array.from(new Set(normalizedImages.filter((u) => u && u !== normalizedAmazonMainImage)))
  next.productImage = normalizedProductImage || normalizedImages[0] || ''
  next.amazonMainImage = normalizedAmazonMainImage || fallbackAmazonMainImage || ''
  return next
}

function collectListingImageUrls(values, listingColIdx) {
  const cols = Object.entries(listingColIdx)
    .filter(([name]) => /^产品图片(?:\d+)?$/.test(name))
    .sort(([a], [b]) => {
      const ma = a.match(/^产品图片(\d+)?$/)
      const mb = b.match(/^产品图片(\d+)?$/)
      const na = ma?.[1] ? Number(ma[1]) : 0
      const nb = mb?.[1] ? Number(mb[1]) : 0
      return na - nb
    })

  const urls = cols
    .map(([, idx]) => String(values[idx] ?? '').trim())
    .filter(Boolean)

  return Array.from(new Set(urls))
}

export function parseWeekIdFromFolder(folderName) {
  const m = String(folderName || '').match(/(\d+)\s*周/)
  if (m) return `${m[1]}周`
  return String(folderName || '').trim()
}

export function parseDatesFromFilename(name) {
  const m = String(name || '').match(/(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})/)
  if (!m) return { startDate: '', endDate: '' }
  return { startDate: m[1], endDate: m[2] }
}

export function choosePreferredFile(files) {
  if (!files.length) return ''
  const score = (name) => {
    let s = 0
    if (/副本/i.test(name)) s += 20
    if (/\(\d+\)/.test(name)) s += 12
    s += name.length * 0.01
    return s
  }
  return files.slice().sort((a, b) => score(a) - score(b) || a.localeCompare(b))[0]
}

export function isOrderProfitFile(name) {
  return /订单利润.*\.xlsx$/i.test(name)
}

export function isListingStockFile(name) {
  return /^Listing销售库存.*\.(csv|xlsx)$/i.test(name)
}

export function buildListingRowRecord(values, listingColIdx) {
  const listingDetailImages = collectListingImageUrls(values, listingColIdx)
  const rawAmazonMainImage = String(values[listingColIdx['图片URL']] ?? '').trim()
  const amazonMainImage = isAmazonMainImageUrl(rawAmazonMainImage) ? rawAmazonMainImage : ''
  // 新版表头去掉了数字后缀，旧版为 外箱尺寸1 / 外箱最大装箱数1
  const outerCartonSize =
    String(values[listingColIdx['外箱尺寸(长×宽×高cm)']] ?? '').trim() ||
    String(values[listingColIdx['外箱尺寸1(长×宽×高cm)']] ?? '').trim()
  const maxCartonQtyNew = normalizeNumber(values[listingColIdx['外箱最大装箱数']], '')
  const maxCartonQty =
    maxCartonQtyNew === '' ? normalizeNumber(values[listingColIdx['外箱最大装箱数1']], '') : maxCartonQtyNew
  const mergedImages = listingDetailImages.slice()
  if (amazonMainImage && !mergedImages.includes(amazonMainImage)) {
    mergedImages.unshift(amazonMainImage)
  }
  return {
    shopName: String(values[listingColIdx['店铺']] ?? '').trim(),
    productTitle:
      String(values[listingColIdx['商品标题']] ?? '').trim() ||
      String(values[listingColIdx['标题']] ?? '').trim(),
    fnsku: String(values[listingColIdx['FNSKU']] ?? '').trim(),
    name: String(values[listingColIdx['产品中文名']] ?? '').trim(),
    monthSales: normalizeNumber(values[listingColIdx['销量']], ''),
    monthRevenue: normalizeNumber(values[listingColIdx['销售额']], ''),
    monthOrders: normalizeNumber(values[listingColIdx['订单数']], ''),
    dailySales: normalizeNumber(values[listingColIdx['日均销量']], ''),
    vineGiftSales: normalizeNumber(values[listingColIdx['Vine赠品销量(已扣除)']], ''),
    adImpressions: normalizeAdMetric(values[listingColIdx['广告曝光']], ''),
    adClicks: normalizeAdMetric(values[listingColIdx['广告点击']], ''),
    adCtr: normalizeAdMetric(values[listingColIdx['广告点击率(%)']], ''),
    adSpend: normalizeAdMetric(values[listingColIdx['广告花费']], ''),
    adCpc: normalizeAdMetric(values[listingColIdx['广告CPC']], ''),
    adOrders: normalizeAdMetric(values[listingColIdx['广告订单']], ''),
    adSales: normalizeAdMetric(values[listingColIdx['广告销售额']], ''),
    adCvr: normalizeAdMetric(values[listingColIdx['广告转化率(%)']], ''),
    adAcos: normalizeAdMetric(values[listingColIdx['ACOS(%)']], ''),
    adAcoas: normalizeAdMetric(values[listingColIdx['ACoAS(%)']], ''),
    sellable: normalizeNumber(values[listingColIdx['可售']], ''),
    inbound: normalizeNumber(values[listingColIdx['入库中']], ''),
    unsellable: normalizeNumber(values[listingColIdx['不可售']], ''),
    reserved: normalizeNumber(values[listingColIdx['预留']], ''),
    fbaTotal: normalizeNumber(values[listingColIdx['FBA总量']], ''),
    packageSize:
      String(values[listingColIdx['包装尺寸(长×宽×高cm)']] ?? '').trim() ||
      String(values[listingColIdx['包装尺寸1(长×宽×高cm)']] ?? '').trim() ||
      String(values[listingColIdx['包装尺寸2(长×宽×高cm)']] ?? '').trim(),
    packageType:
      String(values[listingColIdx['包装类型']] ?? '').trim() ||
      String(values[listingColIdx['包装类型1']] ?? '').trim() ||
      String(values[listingColIdx['包装类型2']] ?? '').trim(),
    packageCost1: normalizeNumber(values[listingColIdx['包装成本1(CNY)']], ''),
    packageCost2: normalizeNumber(values[listingColIdx['包装成本2(CNY)']], ''),
    outerCartonSize1: outerCartonSize,
    outerCartonSize2: String(values[listingColIdx['外箱尺寸2(长×宽×高cm)']] ?? '').trim(),
    maxCartonQty1: maxCartonQty,
    maxCartonQty2: normalizeNumber(values[listingColIdx['外箱最大装箱数2']], ''),
    itemWeight: normalizeNumber(values[listingColIdx['单品重量(g)']], ''),
    amazonMainImage,
    listingDetailImages,
    productImage: mergedImages[0] || '',
    productImages: mergedImages,
  }
}
