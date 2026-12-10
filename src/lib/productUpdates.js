const asinKey = (v) => String(v || '').trim().toUpperCase()

/**
 * 改一个产品要写哪些记录。分类改成「放弃」时，同店铺下没放弃的子体跟着放弃。
 * shopId 为空（批量改分类不带店铺）时，按父体自己所在的店铺找子体，子体目标带上各自的 shopId。
 */
export function buildProductPatchTargets(products, asin, patch, shopId = '') {
  const targets = [{ asin, patch, shopId }]
  if (patch.category !== '放弃') return targets

  const key = asinKey(asin)
  const shop = shopId || String((products || []).find((p) => asinKey(p.asin) === key)?.shopId || '').trim()
  for (const product of products || []) {
    if (
      asinKey(product.parentAsin) === key &&
      asinKey(product.asin) !== key &&
      product.category !== '放弃' &&
      String(product.shopId || '').trim() === shop
    ) {
      targets.push({ asin: product.asin, patch: { category: '放弃' }, shopId: shop })
    }
  }
  return targets
}

export function sortFullCartonFirst(items, getPackingMode = (item) => item?.packingMode) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const aPriority = getPackingMode(a.item) === 'full' ? 0 : 1
      const bPriority = getPackingMode(b.item) === 'full' ? 0 : 1
      return aPriority - bPriority || a.index - b.index
    })
    .map(({ item }) => item)
}