/**
 * scripts/daily-facts.mjs：脚本按自己所在位置找 src/data，所以拷一份到临时目录（src/lib 用软链）再跑，不碰真实数据。
 */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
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

  it('原始目录不存在：报错退出', async () => {
    const { root } = await setup()
    await expect(run(process.execPath, ['scripts/daily-facts.mjs', 'raw/nope', '--dry-run'], { cwd: root })).rejects.toThrow(
      /找不到原始数据目录/,
    )
  })
})
