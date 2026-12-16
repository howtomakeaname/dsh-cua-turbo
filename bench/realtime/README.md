# 实时语音与窗口操作实测

2026-12-17，macOS arm64，DSH Desktop 0.3.0-rc.2，SeedRealtime 1.3.0.0。测试使用同一组普通话合成语音，每 20 毫秒送一包。只共享 RealtimeBench 的 AppKit 测试窗口。所有任务均在独立的 Seed 会话内进行。

## 已打开的 DSH Desktop 窗口

在 Desktop 会话中调用 `cua_run_code`，加载分支的会话与窗口驱动，通过用户批准的 `tools.cua` 读取和操作测试窗口。保留已安装的插件。这条路径绕过本地麦克风、扬声器和面板，使用合成音频和系统 JPEG 转码。计时从第一包语音开始，排除建连、应用授权和宿主发起调用的时间。

| 任务 | 达标次数 | 窗口记录 |
| --- | --- | --- |
| 说完前打开目录，只靠模型调用 | 0/3 | 三次均打开，分别晚于语音结束 1583、1640、1536 ms |
| 说完前打开目录，预先指定按钮 | 1/1 | 开口后 3590 ms 点击，距说完还有 6350 ms |
| 查询后保持静默，数据就绪再继续 | 2/2 | 就绪后 1040、1157 ms 点击下一步，两次均显示核对完成 |
| 等蓝色时改点绿色，仅用模型处理改口 | 0/4 | 四次均收到取消事件，均未点击蓝色，也未点击绿色 |
| 等蓝色时改点绿色，启用完整转写纠正 | 2/2 | 改口开始后 555、794 ms 收到取消事件，改口结束后 1773、1706 ms 点到绿色，蓝色零次 |

这 12 次是开发过程中的在线试验，期间调整过提示、等待判定和本地处理。样本小，不能推算其他应用的成功率或通用加速倍数。调试期间未送入完整任务的授权及连接检查不计入。独立窗口日志记录实际输入，模型说「完成」不计分。[逐次事件](desktop.json)只含相对时间、帧数、固定控件和事件名。

- 提前导航使用预先指定的「打开目录」和两次持续增长的相同首句。模型返回的工具调用均未早于长句结尾。该项只检查点击时机、次数及窗口状态，不评价口头回答。
- 静默跟进使用等待工具与回执，不能据此推断仅靠视频帧就能主动推进。
- 改口使用「改一下，不要点蓝色了，直接点绿色」。插件仅在被中断的等待目标与原按钮匹配且完整转写符合规则时才本地处理。取消事件不是撤销回执。
- 三项均为受控交互检查。尚未衡量真人说话的回声、噪声、口音、麦克风权限或复杂跨应用任务。

## 在线语音与长任务

要区分看屏、调用工具和完成任务，可以分别跑以下检查。需要 macOS、Swift、Tingting、ffmpeg、LibreOffice、Google Chrome、已登录的 DSH 和已配置的 [SeedRealtime](../../docs/voice.md)。运行会启动临时应用，向在线服务发送合成语音和测试窗口画面并产生费用。请先允许屏幕录制和辅助功能。

```sh
node bench/realtime/long.js sight
FLOW_PAIR=2 node bench/realtime/long.js report ledger audit rollout
```

- `sight` 禁用全部工具，不启动 DSH。两个窗口各显示一组随机数，语音不包含答案。仅当模型按顺序读对两组数字时通过。
- `report` 修改季度报告，`ledger` 从多版本台账筛选、计算并回填结算单。两者按保存后的 ODT 段落评分。
- `audit` 在 Chrome 中核查地址并写回文档，`rollout` 根据文档批量修改书签。退出临时浏览器后解析书签文件，对照名称、网址、顺序、未选中项和来源数据。大小写也须一致。

这一组使用独立配置的 DSH 后台进程。输入是合成语音，双窗口画面由限定进程的实时截图并排组成。单文档仅发送该窗口。`FLOW_PAIR` 可选 0 到 3。测试自动确认限定进程的权限和已知文档的窗口选择，审计中的局部限制也使用模拟确认。未使用真人麦克风、桌面系统选择器或现有 Desktop 聊天。未测量人工审批时间。不得将此授权逻辑用于日常桌面。

每轮输出一行 JSON。`sent` 统计客户端发出的图像帧，`frames` 统计有变化的采集画面。`seedCalls` 是原始 `computer_use` 调用数，`accepted` 去除被拒绝的重复调用和本地续办。`dshRequests` 统计允许的 `cua_flow` 请求，`nativeRequests` 统计底层输入请求。输入请求仍可能失败。`afterSpeechMs` 从合成音频结束算到首次模型调用、首次底层输入请求和工具回执，不含文件评分。只有 `correct` 代表通过，`harnessError` 单独排查。

## 复现

在仓库根目录运行。第一条仅重算已提交的数据。第二条用独立 DSH 配置测试两条真实 CUA 调用路径，模型事件为脚本生成，无需语音服务。

```sh
node --test test/realtime-score.test.js
FLOW_REALTIME=1 FLOW_SAMPLES=2 npm run bench:macos
```

在线实测需先按[语音说明](../../docs/voice.md)配置 Key，启用辅助功能和屏幕录制权限。语音合成依赖 macOS 的 Tingting 和 ffmpeg。调用在线服务会产生费用。下列命令在隔离配置运行，测试应用名为 FlowBench。去掉 `FLOW_EARLY_NAV=1` 可以测未提前授权的长句。

```sh
bash bench/realtime/speech.sh
FLOW_EARLY_NAV=1 FLOW_SEED_ONLINE=1 npm run bench:macos
```

查看 `SEED_SCORE`，不要只看命令退出码。一次[隔离复核](isolated.json)的三个结果分别是提前 6555 ms、就绪后 799 ms 和改口结束后 1545 ms。它们未计入上表。

如需复现 Desktop 路径，先生成语音，然后运行以下两条命令。测试窗口将在 30 分钟后自动关闭。

```sh
bash bench/realtime/build.sh
open .local/seed-realtime-lab/RealtimeBench.app
```

在已有 Desktop 会话的 `cua_run_code` 中执行下列程序，将路径改为当前仓库的绝对路径。只授权本次测试应用。每条 `trial` 都会新建付费会话，建议逐条运行。DSH 缓存模块时，修改源码后需新建测试会话。

```js
var rt = await import('file:///path/to/repo/bench/realtime/online.js')
var trial = await rt.desktop(() => tools)
inspect(JSON.stringify(await trial('early')))
inspect(JSON.stringify(await trial('early-local')))
inspect(JSON.stringify(await trial('silent')))
inspect(JSON.stringify(await trial('blue')))
```

将单次返回的对象与对应的 `.local/seed-realtime-lab/input-<pid>.log` 文本交给 [score.js](score.js) 的 `score(evidence(result, log))`。它根据最近一次重置对齐时钟，拒绝多余点击或缺失回执。保持测试窗口独立，测试期间不要手动操作该窗口。

## 语音结束到首个应用输入

在 macOS 上运行 `bash bench/realtime/latency.sh`。需要 DSH、可用的模型、Seed 密钥、Swift、Tingting 和 ffmpeg。会产生 8 次在线语音请求。脚本新建临时 DSH 工作目录和测试窗口，把合成语音按 20 ms 一包发送。传给语音服务的画面只来自该测试窗口。测试进程只对自己创建的应用和窗口接受访问与点击，运行结束后清理临时目录。

两组使用同一份初始窗口图、在线工具调用、DSH 后台点击和应用侧回执。每次重置窗口。按两种相反顺序轮换，`hold` 分别为 650 和 0 毫秒。这里复现了点击前的固定等待，省略了整屏捕获、真人说话、原生蓝圈和人工审批。因此这项测量只能说明调整点击等待对这条路径的影响。

每条 `TIMING` 从首包合成语音开始计时。用 `events` 中首次匹配的 `input=打开目录` 时间减去 `audio` 得到语音结束到窗口实际接收输入的时延。成功还要求同轮出现 `state=目录已打开` 且没有其他输入。保留失败轮次，单独统计命中率。`tool`、`dispatch` 和 `receipt` 分别表示收到完整工具调用、交给窗口驱动和驱动返回，均不能替代应用自身的输入记录。
