import { createServer } from 'vite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createServer as createHttpServer } from 'node:http'
import { mkdtemp, mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import XLSX from 'xlsx'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

function toJson(data) {
  return JSON.stringify(data, null, 2) + '\n'
}

async function writeJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, toJson(data), 'utf8')
}

async function writeOrderWorkbook(filePath) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const columns = ['ASIN', '父ASIN', '店铺', '国家', '品名', '分类']
  const rows = [
    ['B0HBKJFMMR', 'B0HBKJFMMR', 'TZH-主店二号', '美国', '', '正常'],
    ['B0BASESHOP2', 'B0BASESHOP2', 'TZH-主店二号', '美国', '', '正常'],
  ]
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([columns, ...rows])
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  XLSX.writeFile(wb, filePath)
}

async function writeListingWorkbook(filePath) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const header = [
    '店铺',
    'ASIN',
    'FNSKU',
    '商品标题',
    '产品中文名',
    '销量',
    '销售额',
    '订单数',
    '日均销量',
    'Vine赠品销量(已扣除)',
    '可售',
    '入库中',
    '不可售',
    '预留',
    'FBA总量',
    '包装尺寸1(长×宽×高cm)',
    '包装类型1',
    '单品重量(g)',
    '图片URL',
    '产品图片1',
    '销售数据截止',
    '库存数据截止',
    '包装成本1(CNY)',
    '包装成本2(CNY)',
    '外箱尺寸1(长×宽×高cm)',
    '外箱尺寸2(长×宽×高cm)',
    '外箱最大装箱数1',
    '外箱最大装箱数2',
  ]

  const rows = [
    [
      'CZH-主店一号',
      'B0HBKJFMMR',
      'X0057PXLYB',
      '5 Pack Replacement Silicone Bands Compatible with Fitbit Air',
      '硅胶表带',
      '0',
      '0.00',
      '0',
      '0.00',
      '0',
      '0',
      '200',
      '0',
      '0',
      '200',
      '',
      '',
      '',
      'https://m.media-amazon.com/images/I/41Cw77MsklL.jpg',
      '',
      '2026-08-09',
      '2026-08-10T06:00:03.234Z',
      '1.25',
      '2.5',
      '50×40×30',
      '60×50×40',
      '24',
      '12',
    ],
    [
      'CZH-主店一号',
      'B0ONLYLIST',
      'X000ONLY1',
      'Listing only title from shop1',
      '仅Listing产品',
      '1',
      '10.00',
      '1',
      '0.03',
      '0',
      '1',
      '0',
      '0',
      '0',
      '1',
      '',
      '',
      '',
      'https://m.media-amazon.com/images/I/only1.jpg',
      '',
      '2026-08-09',
      '2026-08-10T06:00:03.234Z',
    ],
    [
      'LPH-主店三号-US',
      'B0ALIASROW',
      'X000ALIAS',
      'Alias shop title',
      '别名店铺产品',
      '1',
      '5.00',
      '1',
      '0.03',
      '0',
      '1',
      '0',
      '0',
      '0',
      '1',
      '',
      '',
      '',
      'https://m.media-amazon.com/images/I/alias.jpg',
      '',
      '2026-08-09',
      '2026-08-10T06:00:03.234Z',
    ],
    [
      'TZH-主店二号',
      'B0BASESHOP2',
      'X000SHOP2',
      'Shop2 non-amazon image',
      '二号店样例',
      '1',
      '10.00',
      '1',
      '0.03',
      '0',
      '1',
      '0',
      '0',
      '0',
      '1',
      '',
      '',
      '',
      'https://example.com/not-amazon.jpg',
      'https://cdn.example.com/detail.jpg',
      '2026-08-09',
      '2026-08-10T06:00:03.234Z',
    ],
  ]

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([header, ...rows])
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  XLSX.writeFile(wb, filePath)
}

async function writeWorkbookWithoutAsin(filePath) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([['店铺', '品名'], ['测试店', '测试产品']])
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  XLSX.writeFile(wb, filePath)
}

function getColIndex(columns, name) {
  const idx = columns.indexOf(name)
  if (idx >= 0) return idx
  throw new Error(`column not found: ${name}`)
}

describe('import api integration', () => {
  let tmpRoot = ''
  let previousCwd = ''
  let viteServer = null
  let httpServer = null
  let baseUrl = ''

  beforeAll(async () => {
    tmpRoot = await mkdtemp(path.join(tmpdir(), 'opa-import-api-'))

    await writeJson(path.join(tmpRoot, 'src/data/shops.json'), [
      { id: 'shop-1', name: 'CZH-主店一号', country: '美国', note: '' },
      { id: 'shop-2', name: 'TZH-主店二号', country: '美国', note: '' },
      { id: 'shop-3', name: 'LPH-主店三号', country: '美国', note: '' },
    ])
    await writeJson(path.join(tmpRoot, 'src/data/weeks.json'), [])
    await writeJson(path.join(tmpRoot, 'src/data/products/shop-1.json'), [])
    await writeJson(path.join(tmpRoot, 'src/data/products/shop-2.json'), [
      { asin: 'B0HBKJFMMR', parentAsin: 'B0HBKJFMMR', name: 'wrong shop row', category: '正常' },
      { asin: 'B0ONLYLIST', parentAsin: 'B0ONLYLIST', name: 'listing only wrong shop', category: '正常' },
      { asin: 'B0ALIASROW', parentAsin: 'B0ALIASROW', name: 'alias wrong shop', category: '正常' },
    ])
    await writeJson(path.join(tmpRoot, 'src/data/products/shop-3.json'), [])
    await writeJson(path.join(tmpRoot, 'src/data/weeks.json'), [
      {
        id: '31周',
        filename: '31周/订单利润-ASIN-2026-07-26~2026-08-01-test.xlsx',
        startDate: '2026-07-26',
        endDate: '2026-08-01',
        rowCount: 1,
        listingFiles: [],
        importedAt: '2026-08-22T00:00:00.000Z',
      },
    ])
    await writeJson(path.join(tmpRoot, 'src/data/weeks/31周.json'), {
      id: '31周',
      notes: { B0HBKJFMMR: '上一周备注' },
    })

    const folder = path.join(tmpRoot, 'public/data/32周(8-2~8-8)')
    await writeOrderWorkbook(path.join(folder, '订单利润-ASIN-2026-08-02~2026-08-08-test.xlsx'))
    await writeListingWorkbook(path.join(folder, 'Listing销售库存_2026-07-11_2026-08-09.xlsx'))

    previousCwd = process.cwd()
    process.chdir(tmpRoot)

    viteServer = await createServer({
      root: tmpRoot,
      configFile: path.join(repoRoot, 'vite.config.js'),
      logLevel: 'silent',
      server: { middlewareMode: true },
    })

    httpServer = createHttpServer(viteServer.middlewares)
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
    const addr = httpServer.address()
    baseUrl = `http://127.0.0.1:${addr.port}`
  }, 30000)

  afterAll(async () => {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve))
    }
    if (viteServer) {
      await viteServer.close()
    }
    if (previousCwd) process.chdir(previousCwd)
  })

  it('validates shop and product CRUD, including an explicit cross-shop move', async () => {
    const missingName = await fetch(`${baseUrl}/api/shops`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(missingName.status).toBe(400)
    const unsafeShop = await fetch(`${baseUrl}/api/shops`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '../escape', name: '非法店铺' }),
    })
    expect(unsafeShop.status).toBe(400)

    const createdShop = await fetch(`${baseUrl}/api/shops`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '测试店铺', country: '美国' }),
    })
    expect(createdShop.status).toBe(201)
    const createdShopData = await createdShop.json()
    const updatedShop = await fetch(`${baseUrl}/api/shops/${createdShopData.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '已更新' }),
    })
    expect((await updatedShop.json()).note).toBe('已更新')
    const duplicateShop = await fetch(`${baseUrl}/api/shops`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '测试店铺' }),
    })
    expect(duplicateShop.status).toBe(409)

    const missingAsin = await fetch(`${baseUrl}/api/products`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(missingAsin.status).toBe(400)
    const createdProduct = await fetch(`${baseUrl}/api/products`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asin: 'B0CRUD', name: '待迁移产品', shopId: 'shop-1', invoiceStatus: '待供应商开票' }),
    })
    expect(createdProduct.status).toBe(201)
    const duplicateProduct = await fetch(`${baseUrl}/api/products`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asin: 'B0CRUD', shopId: 'shop-2' }),
    })
    expect(duplicateProduct.status).toBe(409)

    const moved = await fetch(`${baseUrl}/api/products/B0CRUD`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'shop-2', name: '已迁移产品' }),
    })
    expect(moved.status).toBe(200)
    expect((await moved.json()).shopId).toBe('shop-2')
    const products = await (await fetch(`${baseUrl}/api/products`)).json()
    expect(products.filter((product) => product.asin === 'B0CRUD')).toEqual([
      expect.objectContaining({ shopId: 'shop-2', name: '已迁移产品', invoiceStatus: '待供应商开票' }),
    ])
    const deletedProduct = await fetch(`${baseUrl}/api/products/B0CRUD`, { method: 'DELETE' })
    expect(deletedProduct.status).toBe(200)
    expect((await (await fetch(`${baseUrl}/api/products`)).json()).some((product) => product.asin === 'B0CRUD')).toBe(false)
    const deletedShop = await fetch(`${baseUrl}/api/shops/${createdShopData.id}`, { method: 'DELETE' })
    expect(deletedShop.status).toBe(200)
  })

  it('persists and clears week notes, then deletes an independent week snapshot', async () => {
    const unsafeWeek = await fetch(`${baseUrl}/api/weeks/%2E%2E%2Fshops.json`)
    expect(unsafeWeek.status).toBe(400)
    const saved = await fetch(`${baseUrl}/api/weeks/31%E5%91%A8/notes/B0NOTE`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '需要跟进' }),
    })
    expect(saved.status).toBe(200)
    const cleared = await fetch(`${baseUrl}/api/weeks/31%E5%91%A8/notes/B0NOTE`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '   ' }),
    })
    expect((await cleared.json()).note).toBe('')

    await writeJson(path.join(tmpRoot, 'src/data/weeks/99周.json'), { id: '99周', rows: [] })
    const weeks = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/weeks.json'), 'utf8'))
    await writeJson(path.join(tmpRoot, 'src/data/weeks.json'), [...weeks, { id: '99周' }])
    const deleted = await fetch(`${baseUrl}/api/weeks/99%E5%91%A8`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
    expect(await fetch(`${baseUrl}/api/weeks/99%E5%91%A8`)).toHaveProperty('status', 404)
  })

  it('fixes title missing and shop mismatch through /api/import, and prevents cross-shop duplicates', async () => {
    const resp = await fetch(`${baseUrl}/api/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekIds: ['32周'] }),
    })
    expect(resp.status).toBe(200)
    const payload = await resp.json()
    expect(payload.results[0].weekId).toBe('32周')
    const backups = await readdir(path.join(tmpRoot, '.opa-backups'))
    expect(backups.some((name) => name.endsWith('-import-32周'))).toBe(true)

    const week = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/weeks/32周.json'), 'utf8'))
    expect(week.notes.B0HBKJFMMR).toBe('上一周备注')
    const cols = week.columns
    const asinIdx = getColIndex(cols, 'ASIN')
    const shopIdx = getColIndex(cols, '店铺')
    const titleIdx = cols.includes('商品标题') ? getColIndex(cols, '商品标题') : getColIndex(cols, '标题')

    const rowMain = week.rows.find((r) => r.asin === 'B0HBKJFMMR')
    expect(rowMain.values[shopIdx]).toBe('CZH-主店一号')
    expect(rowMain.values[titleIdx]).toBe('5 Pack Replacement Silicone Bands Compatible with Fitbit Air')

    const rowListingOnly = week.rows.find((r) => r.asin === 'B0ONLYLIST')
    expect(rowListingOnly).toBeTruthy()
    expect(rowListingOnly.values[shopIdx]).toBe('CZH-主店一号')
    expect(rowListingOnly.values[titleIdx]).toBe('Listing only title from shop1')

    const rowAlias = week.rows.find((r) => r.asin === 'B0ALIASROW')
    expect(rowAlias).toBeTruthy()
    expect(rowAlias.values[shopIdx]).toBe('LPH-主店三号')
    expect(rowAlias.values[titleIdx]).toBe('Alias shop title')

    const shop1 = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/products/shop-1.json'), 'utf8'))
    const shop2 = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/products/shop-2.json'), 'utf8'))
    const shop3 = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/products/shop-3.json'), 'utf8'))

    const mainProduct = shop1.find((p) => p.asin === 'B0HBKJFMMR')
    expect(mainProduct).toEqual(expect.objectContaining({
      packageCost1: 1.25,
      packageCost2: 2.5,
      outerCartonSize1: '50×40×30',
      outerCartonSize2: '60×50×40',
      maxCartonQty1: 24,
      maxCartonQty2: 12,
      packingMode: 'mixed',
    }))
    expect(shop1.some((p) => p.asin === 'B0ONLYLIST')).toBe(true)
    expect(shop3.some((p) => p.asin === 'B0ALIASROW')).toBe(true)

    expect(shop2.some((p) => p.asin === 'B0HBKJFMMR')).toBe(false)
    expect(shop2.some((p) => p.asin === 'B0ONLYLIST')).toBe(false)
    expect(shop2.some((p) => p.asin === 'B0ALIASROW')).toBe(false)

    const allAsins = [...shop1, ...shop2, ...shop3]
      .map((p) => String(p.asin || '').trim())
      .filter(Boolean)
    expect(new Set(allAsins).size).toBe(allAsins.length)

    const shop2Base = shop2.find((p) => p.asin === 'B0BASESHOP2')
    expect(shop2Base).toBeTruthy()
    expect(shop2Base.amazonMainImage || '').toBe('')
    expect(shop2Base.productImage).toBe('https://cdn.example.com/detail.jpg')

    const packingModeResp = await fetch(`${baseUrl}/api/products/B0HBKJFMMR`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'shop-1', packingMode: 'full', invoiceStatus: '已获取，待核对抬头' }),
    })
    expect(packingModeResp.status).toBe(200)
    expect(await packingModeResp.json()).toMatchObject({ packingMode: 'full', invoiceStatus: '已获取，待核对抬头' })
    const savedProducts = await (await fetch(`${baseUrl}/api/products`)).json()
    expect(savedProducts.find((p) => p.asin === 'B0HBKJFMMR' && p.shopId === 'shop-1')?.invoiceStatus).toBe('已获取，待核对抬头')
    const savedShop1 = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/products/shop-1.json'), 'utf8'))
    expect(savedShop1.find((p) => p.asin === 'B0HBKJFMMR')?.invoiceStatus).toBe('已获取，待核对抬头')

    week.notes.B0HBKJFMMR = '本周修改后的备注'
    await writeJson(path.join(tmpRoot, 'src/data/weeks/32周.json'), week)
    const reimportResp = await fetch(`${baseUrl}/api/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekIds: ['32周'] }),
    })
    expect(reimportResp.status).toBe(200)
    const reimportedWeek = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/weeks/32周.json'), 'utf8'))
    expect(reimportedWeek.notes.B0HBKJFMMR).toBe('本周修改后的备注')
    const reimportedShop1 = JSON.parse(
      await readFile(path.join(tmpRoot, 'src/data/products/shop-1.json'), 'utf8'),
    )
    expect(reimportedShop1.find((p) => p.asin === 'B0HBKJFMMR')?.packingMode).toBe('full')
    expect(reimportedShop1.find((p) => p.asin === 'B0HBKJFMMR')?.invoiceStatus).toBe('已获取，待核对抬头')
  }, 30000)

  it('classifies new and changed folders, and rejects invalid import requests', async () => {
    const missingIds = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(missingIds.status).toBe(400)

    const unknown = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekIds: ['不存在周'] }),
    })
    expect((await unknown.json()).results[0].error).toContain('未找到周目录')

    const newFolder = path.join(tmpRoot, 'public/data/36周')
    await writeOrderWorkbook(path.join(newFolder, '订单利润-ASIN-2026-08-30~2026-09-05-test.xlsx'))
    await writeListingWorkbook(path.join(newFolder, 'Listing销售库存_2026-08-30_2026-09-05.xlsx'))
    const changedFile = path.join(tmpRoot, 'public/data/32周(8-2~8-8)', 'Listing销售库存_2026-07-11_2026-08-09.xlsx')
    const future = new Date(Date.now() + 60_000)
    await utimes(changedFile, future, future)

    const scan = await (await fetch(`${baseUrl}/api/scan`)).json()
    expect(scan.unimported).toEqual(expect.arrayContaining([
      expect.objectContaining({ weekId: '36周', importMode: 'new' }),
      expect.objectContaining({ weekId: '32周', importMode: 'reimport' }),
    ]))

    const missingListingFolder = path.join(tmpRoot, 'public/data/37周')
    await writeOrderWorkbook(path.join(missingListingFolder, '订单利润-ASIN-2026-09-06~2026-09-12-test.xlsx'))
    const missingListing = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekIds: ['37周'] }),
    })
    // 没有 Listing 表也能导入：销量 / 库存改由每日 MCP 快照提供
    const missingListingResult = (await missingListing.json()).results[0]
    expect(missingListingResult.error).toBeUndefined()
    expect(missingListingResult.weekId).toBe('37周')

    const invalidTableFolder = path.join(tmpRoot, 'public/data/38周')
    await writeWorkbookWithoutAsin(path.join(invalidTableFolder, '订单利润-ASIN-2026-09-13~2026-09-19-test.xlsx'))
    await writeListingWorkbook(path.join(invalidTableFolder, 'Listing销售库存_2026-09-13_2026-09-19.xlsx'))
    const invalidTable = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekIds: ['38周'] }),
    })
    expect((await invalidTable.json()).results[0].error).toContain('订单利润表缺少必填列：ASIN')
  })

  it('validates unresolved listing assignments', async () => {
    const missingWeek = await fetch(`${baseUrl}/api/import/resolve-listing-only`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignments: [] }),
    })
    expect(missingWeek.status).toBe(400)
    const emptyAssignments = await fetch(`${baseUrl}/api/import/resolve-listing-only`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ weekId: '32周', assignments: [] }),
    })
    expect(emptyAssignments.status).toBe(400)
    const unresolved = await fetch(`${baseUrl}/api/import/resolve-listing-only`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekId: '32周', assignments: [{ asin: 'B0MISSING', shopId: 'missing-shop' }] }),
    })
    expect((await unresolved.json()).unresolved).toEqual([{ asin: 'B0MISSING', reason: 'shopId 不存在' }])
  })

  it('serves replenishment plans and persists shipped marks', async () => {
    const dir = path.join(tmpRoot, 'src/data/replenishment')
    const header = '店铺,SKU,品名,ASIN,09/26(仅现货),10/03,春节前合计'
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'TZH补货清单.csv'), `﻿${header}\r\nTZH,SKU-A,品名A,B0A,10,5,15\r\nTZH,每周合计件数,,,10,5,15\r\n`, 'utf8')
    // 批次年份由文件时间推断，固定下来让测试不随运行日期变化
    await utimes(path.join(dir, 'TZH补货清单.csv'), new Date('2026-09-20'), new Date('2026-09-20'))
    await writeFile(path.join(dir, 'TZH补货清单-旧.csv'), `${header}\nTZH,SKU-OLD,旧,B0O,1,,1\n`, 'utf8')
    await utimes(path.join(dir, 'TZH补货清单-旧.csv'), new Date('2026-01-01'), new Date('2026-01-01'))
    await writeFile(path.join(dir, '坏文件.csv'), '店铺,品名\nTZH,x\n', 'utf8')

    const listed = await (await fetch(`${baseUrl}/api/replenishment`)).json()
    expect(listed.plans.map((p) => [p.shop, p.file, p.items.map((i) => i.sku)])).toEqual([
      ['TZH', 'TZH补货清单.csv', ['SKU-A']],
    ])
    expect(listed.plans[0].batches.map((b) => b.key)).toEqual(['09/26', '10/03'])
    expect(listed.warnings).toEqual([
      'TZH补货清单-旧.csv：与 TZH补货清单.csv 同属店铺 TZH，已使用较新的 TZH补货清单.csv',
      '坏文件.csv：补货清单缺少 SKU 列',
    ])
    expect(listed.shipped).toEqual({})

    expect(listed.plans[0].batches.map((b) => b.date)).toEqual(['2026-09-26', '2026-10-03'])

    const put = (body) => fetch(`${baseUrl}/api/replenishment/shipped`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const first = { asin: 'B0A', date: '2026-09-26' }
    const second = { asin: 'B0A', date: '2026-10-03' }
    expect((await put({ entries: [first], shipped: true })).status).toBe(400)
    expect((await put({ shop: 'TZH', entries: [first], shipped: 'yes' })).status).toBe(400)
    expect((await put({ shop: 'TZH', entries: [], shipped: true })).status).toBe(400)
    expect((await put({ shop: 'LPH', entries: [first], shipped: true })).status).toBe(404)
    // 旧格式（SKU + MM/DD）和计划里没有的日期都会被拒绝
    const invalid = await put({ shop: 'TZH', entries: [{ sku: 'SKU-A', batch: '09/26' }, { asin: 'B0A', date: '2027-09-26' }], shipped: true })
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).invalid).toEqual([{ asin: '', date: '' }, { asin: 'B0A', date: '2027-09-26' }])

    const marked = await put({ shop: 'TZH', entries: [first, second], shipped: true })
    expect(marked.status).toBe(200)
    expect(Object.keys((await marked.json()).shipped.B0A)).toEqual(['2026-09-26', '2026-10-03'])

    const undone = await put({ shop: 'TZH', entries: [first], shipped: false })
    expect(Object.keys((await undone.json()).shipped.B0A)).toEqual(['2026-10-03'])
    const stored = JSON.parse(await readFile(path.join(dir, 'shipped.json'), 'utf-8'))
    expect(Object.keys(stored.TZH.B0A)).toEqual(['2026-10-03'])

    // shipped.json 里残留旧格式标记时提示
    await writeFile(path.join(dir, 'shipped.json'), JSON.stringify({ TZH: { 'SKU-A': { '09/26': 't' } } }), 'utf8')
    const withLegacy = await (await fetch(`${baseUrl}/api/replenishment`)).json()
    expect(withLegacy.warnings).toContain('shipped.json 里有旧格式（SKU + MM/DD）的已发货标记，已不再生效，请重新标记')
  })

  it('serves the dev session id, restock config and a data scan signature that tracks file changes', async () => {
    const session = await (await fetch(`${baseUrl}/api/dev-session`)).json()
    expect(session.sessionId).toMatch(/^\d+$/)

    const config = await (await fetch(`${baseUrl}/api/restock-config`)).json()
    expect(config).toMatchObject({ coverMonths: 3, shipMonths: 1, smoothingAlpha: 0.3, eventWeeks: ['41周'] })

    const signature = async () => (await (await fetch(`${baseUrl}/api/scan-signature`)).json()).scanSignature
    const before = await signature()
    expect(before).toContain('32周(8-2~8-8)/订单利润-ASIN-2026-08-02~2026-08-08-test.xlsx')
    expect(await signature()).toBe(before)
    const folder = path.join(tmpRoot, 'public/data/33周(8-9~8-15)')
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'Listing销售库存_x.csv'), 'ASIN\nB0X\n', 'utf8')
    await writeFile(path.join(folder, '说明.txt'), '非表格文件不计入', 'utf8')
    const after = await signature()
    expect(after).not.toBe(before)
    expect(after).toContain('33周(8-9~8-15)/Listing销售库存_x.csv')
    expect(after).not.toContain('说明.txt')
  })

  it('backs up src/data before deleting a week and keeps only the latest 10 backups', async () => {
    const backupRoot = path.join(tmpRoot, '.opa-backups')
    // 预先放 11 份更早的备份，删除周次后应只剩最新的 10 份
    for (let i = 0; i < 11; i++) await mkdir(path.join(backupRoot, `2000-01-${String(i + 1).padStart(2, '0')}-old`), { recursive: true })
    await writeFile(path.join(backupRoot, 'not-a-dir.txt'), 'x', 'utf8')

    await writeJson(path.join(tmpRoot, 'src/data/weeks/90周.json'), { id: '90周', notes: { B0X: '要删的周' } })
    const weeks = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/weeks.json'), 'utf8'))
    await writeJson(path.join(tmpRoot, 'src/data/weeks.json'), [...weeks, { id: '90周', filename: '90周/x.xlsx' }])

    const res = await fetch(`${baseUrl}/api/weeks/${encodeURIComponent('90周')}`, { method: 'DELETE' })
    expect(res.status).toBe(200)

    const dirs = (await readdir(backupRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    expect(dirs).toHaveLength(10)
    expect(dirs).not.toContain('2000-01-01-old')
    expect(dirs).not.toContain('2000-01-02-old')
    const latest = dirs.find((d) => d.endsWith('delete-week-90周'))
    expect(latest).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-delete-week-90周$/)
    // 备份的是删除前的数据：周快照还在
    const backedUp = JSON.parse(await readFile(path.join(backupRoot, latest, 'weeks/90周.json'), 'utf8'))
    expect(backedUp.notes.B0X).toBe('要删的周')
    expect((await stat(path.join(backupRoot, 'not-a-dir.txt'))).isFile()).toBe(true)

    // 删除本身生效
    const after = JSON.parse(await readFile(path.join(tmpRoot, 'src/data/weeks.json'), 'utf8'))
    expect(after.map((w) => w.id)).not.toContain('90周')
    expect((await fetch(`${baseUrl}/api/weeks/${encodeURIComponent('90周')}`)).status).toBe(404)
    // 带路径分隔符的周次 ID 会被拒绝，不会删到别的目录
    expect((await fetch(`${baseUrl}/api/weeks/a%2Fb`, { method: 'DELETE' })).status).toBe(400)
  })

  it('serves the static restock basis from every imported week plus that week’s Listing', async () => {
    const weeksFile = path.join(tmpRoot, 'src/data/weeks.json')
    const original = await readFile(weeksFile, 'utf8')
    const ids = ['95周', '96周', '97周']
    // 和真实导出一样带 UTF-8 BOM，否则 xlsx 会按 latin-1 读中文表头
    const listing = (rows) =>
      '\ufeff' + ['店铺,ASIN,销量,Vine赠品销量(已扣除),可售', ...rows.map((r) => r.join(','))].join('\n')
    try {
      const metas = ids.map((id, i) => ({
        id,
        filename: `${id}(t)/订单利润.xlsx`,
        startDate: `2027-0${i + 1}-03`,
        listingFiles: ['Listing销售库存_t.csv'],
        importedAt: `2027-0${i + 1}-04T00:00:00.000Z`,
      }))
      const sales = { '95周': ['10', '40'], '96周': ['20', '40'], '97周': ['30', '40'] }
      for (const id of ids) {
        await writeJson(path.join(tmpRoot, `src/data/weeks/${id}.json`), {
          id,
          columns: ['ASIN', '店铺', '销量'],
          rows: [
            { asin: 'B0RESTOCK1', values: ['B0RESTOCK1', 'CZH-主店一号', sales[id][0]] },
            { asin: 'B0RESTOCK2', values: ['B0RESTOCK2', 'LPH-主店三号', sales[id][1]] },
          ],
          notes: {},
        })
        const vine = id === '97周' ? '10' : '0'
        await mkdir(path.join(tmpRoot, `public/data/${id}(t)`), { recursive: true })
        await writeFile(
          path.join(tmpRoot, `public/data/${id}(t)/Listing销售库存_t.csv`),
          listing([['CZH-主店一号', 'B0RESTOCK1', '60', '0', '50'], ['LPH-主店三号-US', 'B0RESTOCK2', '30', vine, '80']]),
          'utf8',
        )
      }
      await writeJson(weeksFile, [...JSON.parse(original), ...metas])

      const { weeks, basis } = await (await fetch(`${baseUrl}/api/restock-basis`)).json()
      expect(weeks).toEqual(expect.arrayContaining(ids))
      // 10 → 13 → 18.1 件/周
      expect(basis['shop-1::B0RESTOCK1'].monthly).toBeCloseTo((18.1 * 30) / 7)
      expect(basis['shop-1::B0RESTOCK1'].isNew).toBe(true)
      // LPH 的 Listing 店名带 -US；97 周 Vine 占 10/(30+10)，周销 40 → 30
      expect(basis['shop-3::B0RESTOCK2'].weekly).toBeCloseTo(37)
      expect(basis['shop-3::B0RESTOCK2'].vineAdjusted).toBe(true)
    } finally {
      await writeFile(weeksFile, original, 'utf8')
    }
  })

  describe('local warehouse PDF export', () => {
    // 1×1 PNG
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
    const BIG = 6 * 1024 * 1024
    let imageRequests = []

    // 服务端和测试在同一个进程：拦截图片请求，发往本地 API 的请求照常放行
    function stubImageFetch() {
      const realFetch = globalThis.fetch
      imageRequests = []
      vi.stubGlobal('fetch', (url, init) => {
        const href = String(url)
        if (href.startsWith(baseUrl)) return realFetch(url, init)
        imageRequests.push(href)
        if (href.endsWith('/ok.png')) return Promise.resolve(new Response(PNG, { headers: { 'content-type': 'image/png' } }))
        if (href.endsWith('/declared-big.png')) {
          return Promise.resolve(new Response(PNG, { headers: { 'content-length': String(BIG) } }))
        }
        if (href.endsWith('/streamed-big.png')) return Promise.resolve(new Response(new Uint8Array(BIG)))
        if (href.endsWith('/not-an-image.png')) return Promise.resolve(new Response('<html>oops</html>'))
        if (href.endsWith('/timeout.png')) return Promise.reject(new Error('timeout'))
        return Promise.resolve(new Response('missing', { status: 404 }))
      })
    }

    afterEach(() => vi.unstubAllGlobals())

    const exportPdf = (body) =>
      fetch(`${baseUrl}/api/export/local-warehouse-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

    it('rejects an empty export', async () => {
      expect((await exportPdf({ weekId: '41周', shopName: '一号店', rows: [] })).status).toBe(400)
      expect((await exportPdf({})).status).toBe(400)
    })

    it('renders a downloadable PDF, fetching only safe https images once each', async () => {
      stubImageFetch()
      const images = [
        'https://img.test/ok.png',
        'https://img.test/ok.png',
        'https://img.test/missing.png',
        'https://img.test/declared-big.png',
        'https://img.test/streamed-big.png',
        'https://img.test/not-an-image.png',
        'https://img.test/timeout.png',
        'http://img.test/insecure.png',
        'https://localhost/a.png',
        'https://127.0.0.1/a.png',
        'https://10.0.0.8/a.png',
        'https://172.20.0.1/a.png',
        'https://user:pw@img.test/a.png',
        'not a url',
      ]
      const res = await exportPdf({
        weekId: '41周',
        shopName: '一号/店',
        rows: [
          {
            asin: 'B0A1',
            fnsku: 'X001',
            name: '黑垫高块',
            localWarehouse: 120,
            packageSize: '20×15×10',
            itemWeight: '600',
            packageType: '飞机盒',
            note: '10整箱',
            images,
          },
          { asin: 'B0A2', name: '', localWarehouse: '', images: [] },
        ],
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/pdf')
      // 文件名里的非法字符被替换
      expect(decodeURIComponent(res.headers.get('content-disposition'))).toContain("filename*=UTF-8''41周-一号-店-本地仓库.pdf")
      const pdf = Buffer.from(await res.arrayBuffer())
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')

      // 同一张图只下载一次；http、内网地址、带账号的地址不发请求
      expect(imageRequests.sort()).toEqual([
        'https://img.test/declared-big.png',
        'https://img.test/missing.png',
        'https://img.test/not-an-image.png',
        'https://img.test/ok.png',
        'https://img.test/streamed-big.png',
        'https://img.test/timeout.png',
      ])
    })

    it('allows public 172.x hosts and spreads many rows over several pages', async () => {
      stubImageFetch()
      const rows = Array.from({ length: 40 }, (_, i) => ({
        asin: `B0${i}`,
        name: `产品 ${i}`,
        localWarehouse: i,
        packageSize: '1×1',
        itemWeight: i % 2 ? '100' : '',
        weightType: i === 3 ? '实重' : '',
        images: i === 0 ? ['https://172.15.0.1/ok.png', 'https://172.32.0.1/ok.png'] : [],
      }))
      const res = await exportPdf({ rows })
      expect(res.status).toBe(200)
      expect(decodeURIComponent(res.headers.get('content-disposition'))).toContain('周次-店铺-本地仓库.pdf')
      const pdf = Buffer.from(await res.arrayBuffer()).toString('latin1')
      const pages = pdf.match(/\/Type \/Page\b(?!s)/g) || []
      expect(pages.length).toBeGreaterThan(1)
      expect(imageRequests).toEqual(['https://172.15.0.1/ok.png', 'https://172.32.0.1/ok.png'])
    })
  })
})
