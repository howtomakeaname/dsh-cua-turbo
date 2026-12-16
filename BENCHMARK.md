# 性能与准确率

[返回首页](README.md) · [复现方法](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/README.md) · [跨应用逐次记录](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/natural-static-result.json)

**npm 0.3.0 的四类新任务**中，DSH 内置 CUA 和 DSH-SkyDive 均通过 3/8。插件的首次输入提交中位数从内置的 4.35 秒降到 2.55 秒，包含失败的整轮中位数从 22.86 秒升到 30.35 秒。双方共同通过的两份清单用时从 16.10 秒降到 6.07 秒。另一次先激活办公窗口的对照中，内置通过 3/4，插件通过 2/4。[逐次结果、误报与窗口焦点](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/scenarios/README.md)

[未发布的候选版](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/scenarios/README.md#本地候选版复测)复用上述数据，单独复测通过 7/8。办公场景先激活应用，另有一次演示文稿超时。此轮没有同步重跑内置组，不能用于估算相对提升。

**同一开发版的 20 次办公实测**使用了两套新的业务数据，内置通过 5/10，Skydive 通过 9/10。两组各有一次误报完成。双方都通过的 5 对全部来自双窗口，Skydive 首次输入提前 1.73 秒，整轮节省 4.63 秒，降幅 28.9%。三项均为逐对计算后的中位数。[逐次记录、输入间隔与保存核验](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/fresh.md)

**另录的 6 个会话**复用了其中一套数据。双方都写对 13/13 项。Skydive 对账快 16.43 秒，审计快 11.35 秒，但迁移书签时超出调用上限，严格通过 2/3，内置通过 3/3。[分任务计时与本地回放方法](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/fresh.md#另录的三组办公对照)

## 不同批次的表现

各批次使用不同开发版本或业务数据，分开列出。整轮速度只比较同一数据下双方都严格通过的任务。失败和超限保留在通过率中。

| 在线实验 | DSH 内置 CUA | DSH-SkyDive | 同任务配对结果 |
| --- | ---: | ---: | --- |
| [双窗口办公，第 3、4 套](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/fresh.md#双窗口) | 5/6 | 6/6 | 共同通过 5 对，整轮 4 对更快，1 对慢 804 ms |
| [三窗口交接与盘点，第 3、4 套](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/fresh.md#三窗口) | 0/4 | 3/4 | 无共同通过任务。两组各有一次交接误报完成 |
| [单窗口交互](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/interaction/README.md) | 6/9 | 9/9 | 共同通过 6 对，整轮 4 对更快，逐对降幅中位数 27.9% |
| [双窗口办公，第 1、2 套](#自然语言请求) | 3/6 | 6/6 | 共同通过 3 对，整轮 1 对更快，逐对耗时中位数增加 2.22 s |
| [三窗口交接与盘点，第 1、2 套](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/extended.md) | 1/4 | 3/4 | 无共同通过任务。首次输入中位数由 4.56 s 增至 4.87 s |

## 用户能感知的三个时间点

在原生表单、SKU 查询和编号核对中，应用记录可见状态变化和正确回执，DSH 记录回复结束。Skydive 相对内置工具，三项逐对时间差的中位数分别为 −698 ms、−606 ms 和 −1,390 ms。首次变化可能是字段出现文字，也可能是按钮事件。其他实验用的是原生输入派发时间，两个口径分开统计。

同一 DSH 模型还通过受限适配器驱动了外部原生元素客户端。该组成功 7/9。与 Skydive 共同通过的 7 对，Skydive 首次变化慢 72 ms，正确回执快 763 ms，整轮快 1,285 ms。此处包含启动命令行进程的开销，不含独立语音和规划器。[三方测量与适用范围](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/interaction/README.md)

## 长任务复测

第 1、2 套三窗口交替对照中，内置与插件分别完成 12/32 和 25/32 项。后续只跑插件的两次复测分别通过 1/4、3/4。加入错行检查后，仅复跑写入型交接，排除锁屏并补跑后通过 0/2。一次盘点用 11 次请求完成 7 项核验，另一次交接却改错了相似名称的测试书签。[前两套数据的逐次分析](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/extended.md)

第 3、4 套中，内置与插件分别完成 13/32 和 27/32 项。Skydive 有一次改完书签后没有保存报告，仍回答 DONE。两组相邻输入最长间隔的中位数分别为 16.47 秒和 2.46 秒，授权请求的中位数分别为 2 和 4。这里由测试程序处理授权，人工操作时可能有额外等待。

## 哪些等待可以省下来

- **流式执行**　`task` 收到一条完整指令后就能校验执行，让界面操作和后续指令生成同时进行。[固定回放](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/README.md#单步执行开销)中，默认流式路径的首动作中位数为 126.9 毫秒，等待整段生成的内置程序为 407.9 毫秒。这个实验使用预设的指令到达时间。
- **合并操作**　`apply` 能在一次工具调用内完成读写、提交和核对，省去中间几轮向模型请求下一步的等待。模型也可能选择逐步调用，实际节省的时间取决于任务和调用方式。

下方在线对照记录了模型、网络和应用响应的综合耗时。模型自行选择工具用法，无法单独算出流式执行或合并操作各贡献了多少加速。

## 自然语言请求

![双窗口自然请求中，每组各 6 次，首动作等待时间中位数从 5.11 秒降到 3.34 秒](docs/assets/first-input.zh.svg)

本节使用第 1、2 套数据，交换执行顺序，共 12 个会话。两组都只收到业务目标、进程、指定工具和相同的操作边界。模型自行决定如何读取和修改界面。

| 任务 | 独立验收方法 | 内置严格通过 | Skydive 严格通过 |
| --- | --- | ---: | ---: |
| Writer 双文档对账 | 取最新版本，筛选、排序和汇总，在另一份 ODT 中核对 6 个字段 | 1/2 | 2/2 |
| Writer → Chrome 迁移 | 按清单修改 3 条书签的名称和网址，核对其余 4 条及全表顺序 | 1/2 | 2/2 |
| Chrome → Writer 审计 | 读取 3 个网址后取消，写回实际编号、逐行差异和差异总数 | 1/2 | 2/2 |

| 全部尝试 | DSH 内置 `cua_run_code` | Skydive `cua_flow` |
| --- | ---: | ---: |
| 首次输入中位数 | 5.11 s | 3.34 s |
| 整轮耗时中位数 | 24.15 s | 16.07 s |
| 外层工具请求中位数 | 34 | 17 |
| 正确结果行或书签 | 16/26 | 26/26 |
| 落盘正确 | 4/6 | 6/6 |
| 严格通过 | 3/6 | 6/6 |

**落盘正确**要求核对保存后的 ODT 段落或 Chrome 书签文件，并确认来源和无关内容完整。**严格通过**还要求只用指定工具、保存次数正确且会话在预算内正常结束。内置组有一次迁移写对了文件，但超出了工具调用预算。

| 纳入的任务 | 对数 | 内置耗时中位数 | Skydive 耗时中位数 | 降幅 |
| --- | ---: | ---: | ---: | ---: |
| 全部尝试，含超限和失败 | 6 | 24.15 s | 16.07 s | 33.4% |
| 双方落盘正确 | 4 | 21.98 s | 16.17 s | 26.4% |
| 双方严格通过 | 3 | 20.70 s | 20.18 s | 2.5% |

上表比较两组分别排序后的中位数。**2.5% 不能代表典型任务的提速。** 逐对相减后，Skydive 在第 2 次对账快 15.81 s，在第 2 次迁移慢 2.22 s，在第 1 次审计慢 2.63 s。逐对耗时差的中位数为慢 2.22 s，相对变化中位数为慢 9.5%。样本不足以证明统计显著性。可运行 `node bench/office/pairs.js < bench/office/natural-static-result.json` 复核。

## 提供批量用法后

[补充实验](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/guided-static-result.json) 给两组相同的界面标签和各自工具的合并调用方法，使用第一套数据各跑一次。两组都通过 3/3，整轮中位数为内置 24.92 s、Skydive 9.64 s。自然请求组没有主动使用 `apply.items`，这组成功批量修改和读取了书签。两组使用不同提示，结果单独统计。

## 双窗口实验环境与计时

- 2026-12-16，macOS arm64，Node.js 22，DSH 0.3.0-rc.2，官方 `deepseek-flash`，关闭推理，使用静态虚拟指针。两组使用隔离的真实应用和合成数据。
- 使用 [14239f1](https://github.com/howtomakeaname/dsh-skydive/commit/14239f1) 打包的开发版。npm 0.2.0 和后续的整篇替换修复均未参与本组测试。
- 从提交请求计时至首次原生输入和完整回复。模型、工具及相关等待计入耗时。应用启动、环境初始化、人工审批及独立评分不计时。每次最多 36 次外层调用、60 次模型请求、120 秒。
- [完整方法与失败样本](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/README.md) 包含早期对账错误、锁屏中断、逐任务用时和实际操作次数。

## 更多实验

[单应用任务](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/apps/README.md) · [合成窗口](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/online/README.md) · [长程浏览器](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/long/README.md) · [单步调度](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/README.md#单步执行开销) · [语音转写](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/voice/README.md)

在 [2048 双路实录](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/long/README.md#2048-双路实录)中，四组完整对照都到达 100 分。Skydive 四次都更快，整轮时间的逐对降幅中位数为 82.9%。两边独立随机开局，内置程序出现执行错误。另一次配对中内置遇到锁屏，Skydive 耗时 54.84 秒，两边均从头补跑。在早期 [2048 长局](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/long/10k-result.json) 中，内置工具约 741 秒达到 10000 分，Skydive 在 900 秒内最高得到 6608 分。单步调度、语音转写和不调用模型的[真实窗口检查](https://github.com/howtomakeaname/dsh-skydive/blob/main/bench/office/direct-checks.jsonl)也各自单独计量。

## macro 两步 lookup 对照（本地候选）

`bench/online` 的 `FLOW_SUITE=macro` 与 `FLOW_SUITE=macroPulse` 新增 5 次配对：同一个 lookup 任务拆成 `search` → `pick` 两个 `when/do/expect` 步骤。每组分别给内置 `cua_run_code` 与 `cua_flow macro` 的提示；flow 组的提示直接给出两步 macro 计划，因此测的是宏执行器与检查点机制，不是模型自行规划。

| 指标 | 内置 cua_run_code | macro | macro + pulse |
|---|---:|---:|---:|
| 通过 | 5/5 | 5/5 | 5/5 |
| 整轮中位 | 5532 ms | 3096 ms（−44%） | 4249 ms（−11%） |
| 模型请求中位 | 6 | 3 | 3 |
| 工具调用中位 | 4 | 1 | 1 |
| `getState` reads 总和 | 20 | 35 | 35 |
| screenshot 次数 | 0 | 0 | 10 |
| totalTokens 总和 | 157,341 | 88,082 | 88,225 |

结论：`macro` 在这类有明确检查点的任务上明显减少模型请求和工具调用；`pulse:true`（250ms 截图哈希门控）在条件立即满足的任务上不省 AX reads，反向增加了 2 次 screenshot/trial，因此默认保持 `false`。
