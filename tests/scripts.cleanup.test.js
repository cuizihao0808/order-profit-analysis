/**
 * scripts/cleanup-duplicate-asins.mjs：在临时目录里跑真脚本（脚本按 cwd 找 src/data）。
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const run = promisify(execFile)
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/cleanup-duplicate-asins.mjs')

async function setup({ shops, products, weeks = {} }) {
  const root = await mkdtemp(path.join(tmpdir(), 'opa-cleanup-'))
  const data = path.join(root, 'src/data')
  await mkdir(path.join(data, 'products'), { recursive: true })
  await mkdir(path.join(data, 'weeks'), { recursive: true })
  await writeFile(path.join(data, 'shops.json'), JSON.stringify(shops))
  for (const [id, content] of Object.entries(products)) {
    await writeFile(path.join(data, 'products', `${id}.json`), typeof content === 'string' ? content : JSON.stringify(content))
  }
  for (const [id, week] of Object.entries(weeks)) await writeFile(path.join(data, 'weeks', `${id}.json`), JSON.stringify(week))
  const read = async (id) => JSON.parse(await readFile(path.join(data, 'products', `${id}.json`), 'utf8'))
  const readText = (id) => readFile(path.join(data, 'products', `${id}.json`), 'utf8')
  const exec = () => run(process.execPath, [SCRIPT], { cwd: root })
  return { read, readText, exec }
}

const SHOPS = [
  { id: 'shop-1', name: 'CZH-主店一号' },
  { id: 'shop-2', name: 'TZH-主店二号' },
]

describe('cleanup-duplicate-asins', () => {
  it('同一店铺里重复的 ASIN 合并成一条，不会整个删掉（之前两条都被删）', async () => {
    const env = await setup({
      shops: SHOPS,
      products: {
        'shop-1': [
          { asin: 'B0DUP', name: 'x' },
          { asin: 'B0DUP', name: '', productTitle: '标题' },
          { asin: 'B0KEEP' },
        ],
        'shop-2': [{ asin: 'B0OTHER' }],
      },
    })
    const before2 = await env.readText('shop-2')
    const { stdout } = await env.exec()
    const list = await env.read('shop-1')
    expect(list.map((p) => p.asin)).toEqual(['B0DUP', 'B0KEEP'])
    expect(list[0].name).toBe('x')
    expect(JSON.parse(stdout)).toMatchObject({ duplicateAsinCount: 1, removedRecords: 1, keptRecords: 1 })
    // 没变化的店铺不重写
    expect(await env.readText('shop-2')).toBe(before2)
  })

  it('跨店重复：留周数据里出现多的那个店铺，另一店删掉', async () => {
    const env = await setup({
      shops: SHOPS,
      products: { 'shop-1': [{ asin: 'B0X', name: '一号' }], 'shop-2': [{ asin: 'B0X', name: '' }] },
      weeks: {
        '1周': { columns: ['ASIN', '店铺'], rows: [{ values: ['B0X', 'TZH-主店二号'] }, { values: ['B0X', 'TZH-主店二号'] }] },
      },
    })
    await env.exec()
    expect(await env.read('shop-1')).toEqual([])
    expect(await env.read('shop-2')).toMatchObject([{ asin: 'B0X', name: '一号' }])
  })

  it('产品文件损坏：报错退出，什么都不写（之前当成空数组把整店清空）', async () => {
    const env = await setup({
      shops: SHOPS,
      products: { 'shop-1': [{ asin: 'B0DUP' }, { asin: 'B0DUP' }], 'shop-2': '[{"asin":"B0KEEP"' },
    })
    await expect(env.exec()).rejects.toThrow()
    expect(await env.readText('shop-2')).toBe('[{"asin":"B0KEEP"')
    expect(await env.read('shop-1')).toHaveLength(2)
  })

  it('没有重复时不改任何文件', async () => {
    const env = await setup({ shops: SHOPS, products: { 'shop-1': [{ asin: 'B0A' }], 'shop-2': [{ asin: 'B0B' }] } })
    const { stdout } = await env.exec()
    expect(JSON.parse(stdout)).toEqual({ duplicateAsinCount: 0, changed: false })
  })
})
