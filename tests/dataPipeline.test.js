import { describe, expect, it } from 'vitest'
import { normalizeInventoryProduct, normalizeNumber } from '../src/lib/dataPipeline.js'

describe('dataPipeline: number normalization', () => {
  it('parses comma numbers and trims spaces', () => {
    expect(normalizeNumber(' 1,234.5 ')).toBe(1234.5)
  })

  it('returns fallback for invalid values', () => {
    expect(normalizeNumber('N/A', 0)).toBe(0)
    expect(normalizeNumber('', 7)).toBe(7)
  })
})

describe('dataPipeline: product normalization', () => {
  it('normalizes inventory and migrates legacy package fields', () => {
    const next = normalizeInventoryProduct({
      stock: '100',
      localWarehouse: '3',
      orderedQty: '',
      monthSales: '1,233',
      packageSize1: '10×20×30',
      packageType2: '纸箱',
      packageCost1: '1.25',
      packageCost2: '',
      outerCartonSize1: '50×40×30',
      maxCartonQty1: '24',
      itemWeight: '250',
    })

    expect(next.fbaTotal).toBe(100)
    expect(next.localWarehouse).toBe(3)
    expect(next.orderedQty).toBe(0)
    expect(next.monthSales).toBe(1233)
    expect(next.packageSize).toBe('10×20×30')
    expect(next.packageType).toBe('纸箱')
    expect(next.packageCost1).toBe(1.25)
    expect(next.packageCost2).toBe('')
    expect(next.outerCartonSize1).toBe('50×40×30')
    expect(next.maxCartonQty1).toBe(24)
    expect(next.packingMode).toBe('mixed')
    expect(next.invoiceStatus).toBe('')
    expect(next.itemWeight).toBe(250)
  })

  it('keeps explicit fbaTotal and explicit package fields', () => {
    const next = normalizeInventoryProduct({
      stock: '999',
      fbaTotal: '123',
      packageSize: 'A',
      packageType: 'B',
      productImage: ' https://img ',
      invoiceStatus: ' 已获取，待核对抬头 ',
    })

    expect(next.fbaTotal).toBe(123)
    expect(next.packageSize).toBe('A')
    expect(next.packageType).toBe('B')
    expect(next.productImage).toBe('https://img')
    expect(next.invoiceStatus).toBe('已获取，待核对抬头')
  })

  it('normalizes amazonMainImage and merges image candidates', () => {
    const next = normalizeInventoryProduct({
      amazonMainImage: ' https://m.media-amazon.com/images/I/abc.jpg ',
      productImage: 'https://detail.example/b.jpg',
      productImages: ['https://detail.example/b.jpg'],
    })

    expect(next.amazonMainImage).toBe('https://m.media-amazon.com/images/I/abc.jpg')
    expect(next.productImages[0]).toBe('https://m.media-amazon.com/images/I/abc.jpg')
    expect(next.productImages).toContain('https://detail.example/b.jpg')
    expect(next.productImages).toContain('https://m.media-amazon.com/images/I/abc.jpg')
  })

  it('normalizes listingDetailImages and falls back amazonMainImage from productImage', () => {
    const next = normalizeInventoryProduct({
      amazonMainImage: ' https://cdn.example/not-amazon.jpg ',
      productImage: ' https://m.media-amazon.com/images/I/main-fallback.jpg ',
      listingDetailImages: [' https://detail.example/1.jpg ', '', null, 'https://detail.example/1.jpg'],
      productImages: null,
    })

    expect(next.amazonMainImage).toBe('https://m.media-amazon.com/images/I/main-fallback.jpg')
    expect(next.productImage).toBe('https://m.media-amazon.com/images/I/main-fallback.jpg')
    expect(next.productImages[0]).toBe('https://m.media-amazon.com/images/I/main-fallback.jpg')
    expect(next.listingDetailImages).toEqual(['https://detail.example/1.jpg'])
  })

  it('falls back productImage to first normalized productImages entry', () => {
    const next = normalizeInventoryProduct({
      productImage: '',
      productImages: [' https://detail.example/first.jpg ', ''],
      listingDetailImages: [],
    })

    expect(next.productImage).toBe('https://detail.example/first.jpg')
    expect(next.productImages).toEqual(['https://detail.example/first.jpg'])
  })

  it('handles null fnsku and empty legacy secondary package fields', () => {
    const next = normalizeInventoryProduct({
      fnsku: null,
      packageSize1: '',
      packageSize2: null,
      packageType1: '',
      packageType2: null,
      productImages: [null, ' https://detail.example/a.jpg '],
    })

    expect(next.fnsku).toBe('')
    expect(next.packageSize).toBe('')
    expect(next.packageType).toBe('')
    expect(next.productImages).toEqual(['https://detail.example/a.jpg'])
  })

  it('keeps non-empty fnsku and uses legacy packageSize2 when packageSize1 is empty', () => {
    const next = normalizeInventoryProduct({
      fnsku: ' X001 ',
      packageSize1: '',
      packageSize2: '22×11×5',
      packageType1: '',
      packageType2: '袋装',
    })

    expect(next.fnsku).toBe('X001')
    expect(next.packageSize).toBe('22×11×5')
    expect(next.packageType).toBe('袋装')
  })
})
