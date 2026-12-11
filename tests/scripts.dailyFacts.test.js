/**
 * scripts/daily-facts.mjs：脚本按自己所在位置找 src/data，所以拷一份到临时目录（src/lib 用软链）再跑，不碰真实数据。
 */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const run = promisify(execFile)
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function setup() {
  // 路径里带空格和中文：之前 ROOT 用 URL.pathname（百分号编码）会找不到目录
  const root = path.join(await mkdtemp(path.join(tmpdir(), 'opa-daily-')), '有 空格')
  const data = path.join(root, 'src/data')
  await mkdir(path.join(root, 'scripts'), { recursive: true })
  await mkdir(path.join(data, 'daily-facts'), { recursive: true })
  await mkdir(path.join(data, 'products'), { recursive: true })
  await copyFile(path.join(repo, 'scripts/daily-facts.mjs'), path.join(root, 'scripts/daily-facts.mjs'))
  await symlink(path.join(repo, 'src/lib'), path.join(root, 'src/lib'))
  await writeFile(path.join(data, 'shops.json'), JSON.stringify([{ id: 'shop-2', name: 'TZH-主店二号' }]))
  await writeFile(path.join(data, 'products/shop-2.json'), '[]')
  await writeFile(
    path.join(data, 'daily-facts/2026-12-08.json'),
    JSON.stringify({ date: '2026-12-08', sales: { salesThrough: '2026-12-08', settled: false }, items: {} }),
  )
  return { root, data }
}

describe('daily-facts 脚本', () => {
  it('只补广告时，daily-facts 目录里的 .DS_Store 等杂文件跳过，不会 JSON 解析报错', async () => {
    const { root, data } = await setup()
    await writeFile(path.join(data, 'daily-facts/.DS_Store'), 'junk')
    await writeFile(path.join(data, 'daily-facts/2026-12-07.json.tmp'), '{')
    const raw = path.join(root, 'raw/2026-12-10')
    await mkdir(raw, { recursive: true })
    await writeFile(
      path.join(raw, 'ads-TZH-2026-12-08-p1.json'),
      JSON.stringify({ _meta: { startDate: '2026-12-08', endDate: '2026-12-08', storeCode: 'TZH', pagination: { total: 0 } }, data: { rows: [] } }),
    )
    const { stdout } = await run(process.execPath, ['scripts/daily-facts.mjs', 'raw/2026-12-10', '--dry-run'], { cwd: root })
    expect(stdout).toContain('数据截至 PT 2026-12-08')
    expect(stdout).toContain('--dry-run：没有写任何文件')
  })

  it('Pending 按 listing 最新售价补进窗口销售额；不在回写范围的 ASIN 售价也刷新', async () => {
    const { root, data } = await setup()
    await writeFile(
      path.join(data, 'products/shop-2.json'),
      JSON.stringify([
        { asin: 'B0AAAAAAA1', parentAsin: 'B0AAAAAAA1', name: '在卖', category: '正常' },
        { asin: 'B0AAAAAAA2', parentAsin: 'B0AAAAAAA2', name: '放弃没销量', category: '放弃' },
      ]),
    )
    await writeFile(
      path.join(data, 'costs.json'),
      JSON.stringify({ items: { 'TZH::B0AAAAAAA1': { name: '在卖', price: 8.99 }, 'TZH::B0AAAAAAA2': { name: '放弃没销量', price: 8.99 } } }),
    )
    const raw = path.join(root, 'raw/2026-12-09')
    await mkdir(raw, { recursive: true })
    // 8 件里只有 1 件已定价（7.49），其余 Pending 金额记 0
    await writeFile(
      path.join(raw, 'sales-2026-12-08.json'),
      JSON.stringify({
        data: {
          startDate: '2026-12-08',
          endDate: '2026-12-08',
          salesDataThrough: '2026-12-08',
          truncated: false,
          stores: [
            {
              storeCode: 'TZH',
              units: 8,
              amount: 7.49,
              items: [{ asin: 'B0AAAAAAA1', productName: '在卖', sellerSkus: ['S1'], units: 8, amount: 7.49, orders: 8, vineUnits: 0 }],
            },
          ],
        },
      }),
    )
    const listing = (asin) => ({ storeCode: 'TZH', asin, parentAsin: null, sellerSku: 'S', status: 1, price: '7.49', afnFulfillableQuantity: 10 })
    await writeFile(
      path.join(raw, 'listings-TZH-p1.json'),
      JSON.stringify({ data: { total: 2, page: 1, rows: [listing('B0AAAAAAA1'), listing('B0AAAAAAA2')] } }),
    )
    await run(process.execPath, ['scripts/daily-facts.mjs', 'raw/2026-12-09'], { cwd: root })
    const costs = JSON.parse(await readFile(path.join(data, 'costs.json'), 'utf-8'))
    expect(costs.items['TZH::B0AAAAAAA1'].price).toBe(7.49)
    expect(costs.items['TZH::B0AAAAAAA2'].price).toBe(7.49)
    const p = JSON.parse(await readFile(path.join(data, 'products/shop-2.json'), 'utf-8')).find((x) => x.asin === 'B0AAAAAAA1')
    expect(p.sales7).toBe(8)
    expect(p.revenue1).toBe(59.92)
    expect(p.revenue7).toBe(59.92)
    expect(p.monthRevenue).toBe(59.92)
  })

  it('原始目录不存在：报错退出', async () => {
    const { root } = await setup()
    await expect(run(process.execPath, ['scripts/daily-facts.mjs', 'raw/nope', '--dry-run'], { cwd: root })).rejects.toThrow(
      /找不到原始数据目录/,
    )
  })
})
