# 每日数据任务提示词（给云端 Grok bot）

每天北京时间 16:30 执行一次。把下面「提示词」整段交给 bot。

**前提**

- bot 挂了店铺 MCP 连接器，能调 `get_asin_sales`、`list_asin_performance`、`get_asin_returns_and_refunds`、`list_listings`、`send_wework`
- bot 有本仓库 `cuizihao0808/order-profit-analysis` 的读写和 push 权限，环境里有 Node 18+、git、python3
- 导入脚本是 `scripts/daily-facts.mjs`，校验规则写在脚本头部注释里

**每天大约 23 次 MCP 调用**：销量 7 次、广告 9 次（3 天 × 3 店，偶尔多一页）、退货退款 3 次、listing 4 次左右。

---

## 提示词

```text
你是 order-profit-analysis 仓库的每日数据任务。每天北京时间 16:30 执行一次。

【日期】
T = 太平洋时间（PT）的「昨天」= 北京日期减 1 天。所有日期参数都是 PT 日历日，格式 YYYY-MM-DD。
RAW = .daily-raw/{北京日期}/   （例：北京 2026-12-09 执行 → T = 2026-12-08，RAW = .daily-raw/2026-12-09/）

【第 0 步：准备】
在仓库根目录：git pull --rebase origin main，然后 npm ci（已装过可跳过），新建空目录 RAW。RAW 已被 git 忽略，不要提交。

【第 1 步：拉数，每个工具结果原样存成一个 JSON 文件】
铁律：文件内容必须是工具返回的完整 JSON（含最外层 _meta 和 data），一个字段、一个数字都不改，不合并、不摘要、不补数。
工具结果太长被系统存成文件的，直接复制那个文件。某个调用报错就用完全相同的参数重试 1 次，仍失败跳到【失败处理】。

1. 销量：d = T-6, T-5, … , T 共 7 天，每天一次
   get_asin_sales(startDate=d, endDate=d, limit=200)，不传 storeCodes
   → RAW/sales-{d}.json
   （最近 7 天每天都要重拉：Pending 订单金额要 3~4 天才回填）
2. 广告：d = T-2, T-1, T 共 3 天 × 店铺 CZH、TZH、LPH，每个组合一次
   list_asin_performance(storeCode=店, startDate=d, endDate=d, pageSize=100, page=1)
   _meta.pagination.hasMore 为 true 时继续 page=2、3…
   → RAW/ads-{店}-{d}-p{页码}.json
3. 退货退款：d = T-2, T-1, T 共 3 天，每天一次
   get_asin_returns_and_refunds(startDate=d, endDate=d, limit=200, commentsLimit=1)，不传店铺
   → RAW/returns-{d}.json
4. 库存与售价：店铺 CZH、TZH、LPH 各自
   list_listings(storeCode=店, pageSize=50, page=1)，按 data.total 继续翻页直到拉完
   → RAW/listings-{店}-p{页码}.json

【第 2 步：校验并写入】
1. node scripts/daily-facts.mjs RAW --dry-run
2. 输出里没有 ERROR，再执行 node scripts/daily-facts.mjs RAW（去掉 --dry-run）
3. 任何一步出现 ERROR 或退出码非 0：不要改数据、不要改脚本，直接跳到【失败处理】

【第 3 步：提交】
git add src/data/daily-facts src/data/daily src/data/products src/data/weeks src/data/weeks.json src/data/costs.json
git commit -m "daily: 数据截至 PT {T}"
git push origin main
push 被拒绝：git pull --rebase origin main 后再推一次；还失败就跳到【失败处理】（已经 commit 的不用撤销，在消息里说明）。

【第 4 步：通知】
用 send_wework 发给我一条消息，内容：
- 「每日数据 ✓ 截至 PT {T}」+ commit 短哈希
- 脚本输出里三个店的「昨日 销量 / 预估销售额 / 广告花费」三行原样贴上
- 脚本输出里「周快照」「新出现的 ASIN」「缺成本 ASIN」「提醒」几段原样贴上（没有就写无）

【失败处理】
不提交任何数据文件。用 send_wework 发：「每日数据 ✗ {北京日期}」、失败在第几步、出错的工具名和参数、报错原文前 500 字。然后结束。

【禁止】
- 不手写、估算或修改任何数字；不修改 scripts/、src/lib/、src/components/ 等代码文件
- 不跳过 --dry-run，不绕过校验
- 只调用上面列出的只读工具和 send_wework；不调用任何 submit_*、update_*、upsert_*、create_*、preview_* 等写操作工具
```

---

## 补历史 / 补漏的某几天

bot 某天没跑，第二天照常跑就会把最近 7 天销量补回来；广告和退货只拉最近 3 天，漏了超过 3 天的要手动补：

- 跟 Claude 说「补 12-01~12-05 的逐日数据」，或者让 bot 按上面的文件名规则只拉那几天，再跑同一个脚本
- 只拉广告或退货、不拉销量也可以，脚本会用已存的销量做交叉校验
- 没有 listings 文件时，脚本只更新逐日数据和周快照，不动主表的库存和前 7 / 30 天字段
