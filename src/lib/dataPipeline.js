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
  const cleaned = String(value).replace(/[$,\s]/g, '').replace(/%$/, '')
  if (!cleaned) return fallback
  const n = Number(cleaned)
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
