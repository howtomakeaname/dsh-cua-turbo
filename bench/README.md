# 运行基准测试

[结果与限制](../BENCHMARK.md) · [开发指南](../CONTRIBUTING.md)

所有命令都在仓库根目录执行。运行 `npm test` 只需要 Node.js 22 及以上版本，无需安装 DSH。操作真实窗口的测试需要保持桌面解锁。

| 命令 | 测试内容 | 在线模型 | 记录 |
| --- | --- | --- | --- |
| `npm run check:office` | 用固定步骤检查跨应用操作与文件写入 | 无 | [桌面检查](office/direct-checks.jsonl) |
| `npm run bench:cross-app` | 运价结算、内外文稿修订、预约和回执回填 | 有 | [跨应用验收](cross-app/README.md) |
| `npm run bench:office` | 双文档对账、批量书签迁移、网址审计 | 有 | [多窗口](office/README.md) |
| `npm run bench:extended` | 三窗口变更交接和只读盘点 | 有 | [三窗口记录](office/extended.md) |
| `npm run bench:interaction` | 同一原生窗口的三种交互路径，需配置外部客户端 | 有 | [三方交互](interaction/README.md) |
| `npm run bench:apps` | 单个文档、设置和书签 | 有 | [单应用](apps/README.md) |
| `npm run bench:scenarios` | Chrome 同名标签、TodoMVC、Calc 公式和 Impress 页序 | 有 | [任务验收与焦点对照](scenarios/README.md) |
| `npm run bench:online` | 字段、开关、回执和相似控件 | 有 | [合成窗口](online/README.md) |
| `npm run bench:long` | 图片搜索与 2048 | 有 | [浏览器](long/README.md) |
| `npm run bench:macos` | 本地单步与流式回放 | 无 | [调度开销](combined-result.json) |
| `npm run bench:voice` | 本地语音转写 | 无 | [语音](voice/README.md) |

## 跨应用对照

[20 次对照](office/fresh.md)使用同一开发版和第 3、4 套测试数据。对 `bench:office` 和 `bench:extended` 指定 `FLOW_VARIANT_OFFSET=2 FLOW_TRIALS=2` 即可使用这两套数据。偏移量默认为 0，偏移量与轮数之和最多为 4。

录制对比时，可按需开启[办公窗口录制](office/fresh.md#本地窗口回放)或[网页棋盘录制](long/README.md#录制与回放)。默认均关闭。录制重跑与非录制数据分开统计。

需要 macOS 上的 DSH、辅助功能权限、中文 Chrome 和 LibreOffice Writer。使用真实的临时窗口、隔离配置和合成数据。测试会用到剪贴板，运行时请勿与这些窗口交互。带在线模型的脚本会消耗模型额度。日志可能包含窗口文字与路径，保存在 Git 忽略的 `.local/` 中。

```sh
mkdir -p .local
npm run check:office
FLOW_TRIALS=2 npm run bench:office > .local/office.log 2>&1
node bench/online/report.js < .local/office.log > .local/office.json
```

默认让模型自行选择步骤。指定 `FLOW_WORKFLOW=1` 可单独测试提供界面标签和工具用法的效果。两类报告请分开保存。`FLOW_ONLY` 可选 `ledger`、`rollout`、`audit`。`FLOW_POINTER` 可选 `static`（默认）、`animated`、`off`。两组使用相同反馈设置。

## 其他测试

需要源码仓库、macOS 14+、Apple 命令行开发工具、Node 22+ 和 DSH 的辅助功能权限。可用 `DSH_CLI` 指定 CLI 路径。可选 `FLOW_PACKAGE` 使用本地压缩包的绝对路径。运行期间会临时出现测试窗口，请不要操作它。

```sh
mkdir -p .local
npm test
FLOW_SAMPLES=16 npm run bench:macos
```

另可运行真实应用测试。需要本机安装上述应用，Chrome 界面为中文。测试会创建独立配置，临时 Chrome 和 Writer 窗口可能出现于前台。仅操作测试进程，Writer 使用 DSH 粘贴与剪贴板恢复功能。运行时请保持解锁，不要操作测试应用或剪贴板。

```sh
FLOW_TRIALS=4 npm run bench:apps > .local/apps.log
FLOW_TRIALS=2 FLOW_WORKFLOW=1 npm run bench:apps > .local/workflow.log
FLOW_TRIALS=2 FLOW_NATURAL=1 npm run bench:apps > .local/natural.log
node bench/online/report.js < .local/apps.log
node bench/online/report.js < .local/workflow.log
node bench/online/report.js < .local/natural.log
```

`FLOW_NATURAL=1` 使用只给目标和权限边界的普通请求组，优先于 `FLOW_WORKFLOW`。前两组保持原样。三个组可以分别用 `FLOW_START_PAIR` 从指定轮次续跑，但续跑日志需要自己合并并检查样本完整性。较长批次前可用 `caffeinate -di` 保持显示器和系统不休眠，避免测试中途锁屏产生 `SESSION_LOCKED`。锁屏后的试次无效，不能算作完整报告。普通请求组两批结果的原始记录是 `bench/apps/natural-result.json`（修复前基线）和 `bench/apps/natural-candidate-result.json`（首版候选）。

长程真实网页任务使用独立脚本，需要本机 Chrome、网络和已授权的桌面。运行时会打开必应图片和 2048game.com 的临时 Chrome 配置，模型会看到真实网页内容。测试结束后临时目录删除。不要操作被测试的窗口。先用 `FLOW_ONLY=images` 或 `FLOW_ONLY=game2048` 抽查，再跑全套。

```sh
FLOW_TRIALS=2 npm run bench:long > .local/long.log
node bench/online/report.js < .local/long.log > .local/long.json
```

长程测试每次默认最多 180 秒、80 次外层工具调用和 120 次模型请求，可用 `FLOW_TIMEOUT`、`FLOW_TOOLS`、`FLOW_MODELS` 调整。独立验收使用只读 DevTools 连接检查页面 URL、已加载图片和 `localStorage.gameState.score`，不读模型对话，也不使用工具返回的成功文字。

10000 分长局是可选聚焦任务，建议单独运行。

```sh
FLOW_ONLY=game2048long FLOW_TRIALS=1 FLOW_TIMEOUT=900000 FLOW_TOOLS=1500 FLOW_MODELS=1500 npm run bench:long > .local/long-10k.log
node bench/online/report.js < .local/long-10k.log > .local/long-10k.json
```

上面的命令跑双组配对。`FLOW_GROUP=flow` 或 `FLOW_GROUP=builtin` 只跑一臂，`FLOW_ONLY` 只跑一个任务。`report.js` 现在从 ROUTE 的 `tasks`/`groups` 读取边界并校验样本完整性。

带在线模型的合成窗口与真实应用测试会消耗模型额度。需要可用的 DSH 官方模型凭证。脚本建立临时 DSH_HOME，由 DSH 自带的凭证服务读取既有配置。测试的模型会看见合成窗口内容和临时应用路径。合成窗口每次限制 60 秒、8 次外层工具调用和 14 次模型请求，超限会取消。使用空的只读工作目录，不修改用户的 DSH 配置。下列命令运行 48 次真实任务。建议先将 `FLOW_TRIALS` 设为 1。可选 `stream` 和 `mixed` 分别对应之前的两套四任务配置。

```sh
FLOW_SUITE=release FLOW_TRIALS=4 npm run bench:online > .local/trial.log
node bench/online/report.js < .local/trial.log
```

`bench/online/report.js` 会校验样本对完整性，生成全样本、双方均成功的配对数据及各任务汇总。测试脚本、打分逻辑和逐次记录只在源码仓库内，npm 插件包不包含这些文件。

## 单步执行开销

在独立计数器窗口上对比内置手写程序与插件。每轮开始前都有当前观察，计时起点为工具调用，终点为读回正确的新计数。每轮必须恰好有一次原生 invoke 提交。新读组在计时内重新定位，复用组使用计时前的观察。插件复用组显式传入 `reuseMs: 500`、窗口 ID 和帧，且断言复用命中。默认程序通道的单步后台 `find` 和 `invoke` 合并执行仍检查锁屏和授权。审批或界面状态不明确时不会省略重新观察。其他模式没有这个合并保证。

每组预热后测量 16 次，正反交替，共 153 次经验证的输入。P95 取最近秩，即这里的最大值。单位均为毫秒。

| 路径 | 首动作 P50 | 首动作 P95 | 完成 P50 | 完成 P95 |
| --- | ---: | ---: | ---: | ---: |
| 内置程序，新读 | 49.4 | 60.8 | 206.9 | 227.6 |
| 默认，新读 | 54.8 | 65.9 | 210.8 | 229.8 |
| 直连，新读 | 49.5 | 57.1 | 201.2 | 217.5 |
| 内置程序，复用 | 11.3 | 16.6 | 169.6 | 191.5 |
| 默认，复用 | 16.9 | 22.1 | 175.3 | 185.2 |
| 直连，复用 | 6.3 | 13.4 | 163.3 | 405.9 |
| 内置程序，整段回放 | 407.9 | 518.6 | 567.4 | 659.8 |
| 默认，流式回放 | 126.9 | 141.5 | 297.9 | 321.9 |
| 直连，流式回放 | 101.7 | 116.4 | 256.9 | 285.5 |

在合并调度的版本 8a5af13 上，新读比当次内置路径慢 3.9 ms，复用慢 5.7 ms。上一版的两项差距分别为 24.3 与 23.7 ms，差距缩小约 84% 和 76%。前后批次分开运行，系统负载会变化。数据见源码中的 [原始记录](combined-result.json) 和 `bench/macos-result.json`。

固定回放组在 50 ms 给出完整动作行，350 ms 给出结束行。内置组等待整段生成，再运行手写程序。插件组边接收边执行，读回指定计数后结束。这项测试只用于验证流式重叠执行，不用于估计在线模型收益。

## 三窗口长程任务

```sh
mkdir -p .local
FLOW_TRIALS=2 npm run bench:extended > .local/extended.log
node bench/online/report.js < .local/extended.log > .local/extended.json
```

每轮分别在独立的 Writer 清单、Chrome 书签管理器、Writer 报告中操作。两种工具交替先后，沿用静态指针和相同后台权限。仅在自己的测试桌面运行，启动应用会显示窗口，Writer 输入会用到剪贴板，在线模型会消耗额度。单个会话最多 90 次外层工具请求、110 次模型请求或 210 秒。

- `FLOW_ONLY=handover` 按批次和状态选出 4 条书签，记录原网址编号，同时更新名称与网址，把旧编号、新编号和总数写入交接单。
- `FLOW_ONLY=inventory` 按清单选出 6 条书签，对照预期编号，在另一份报告按指定行序写入实际编号、核对结论和差异数。

验收检查清单未变、书签内容与顺序、报告完整段落、各应用的保存次数和会话是否正常结束。`interaction.inputMs` 记录每次原生输入提交相对用户请求的时间。两次输入间隔包含思考、等待和读回，不代表整个界面没有变化。`interaction.approvals` 仅计测试进程内由脚本处理的授权请求，不含准备窗口的授权和人工反应时间。
