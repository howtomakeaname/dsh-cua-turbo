# 跨应用任务的速度与正确性

[查看分轮结果与失败记录](results.md)

使用本机 DeepSeek Harness 自带的原生电脑操作插件和真实 macOS 应用。每对任务从相同的合成材料开始。模型分别使用 `cua_run_code` 和 `cua_flow`，两组共用 DSH 的 macOS 驱动。任务生成器、窗口限制和评分器都在测试进程中。不会向模型提供答案、代码模板或控件编号。

| 任务 | 操作 | 独立验收 |
| --- | --- | --- |
| bulletin | 从 TextEdit 读取最新修订，换算跨日时区，在两个 Writer 窗口分别保存对外通知和内部日志 | 逐行核对两个 ODT 的 9 个字段、首尾行、行数和只读源文件 |
| booking | 读取需求，在独立 Edge 窗口按人数与时间选择房间，填写 5 个字段和 3 个选项，提交后把回执写入 Writer | 只读检查本地表单状态、锁定和回执，另验收 ODT 的 3 个字段，共 12 项 |
| freight | 对照 TextEdit 中乱序的有效和撤销运价，在 Calc 中按行填写净重计费公式、汇总，再把最高费用包裹和总金额写入 Writer | 解包 ODS 核对 4 个公式、引用、缓存数值和其他单元格，另验收 ODT 的 2 项 |

预约页面由本机回环地址提供，不会创建真实预订。验收器使用独立的只读浏览器连接。模型没有文件、网络、脚本注入、截图或系统输入权限。测试期间 DSH 的窗口审批限于新开的测试进程。桌面需保持解锁，测试可能短暂切换前台并使用剪贴板。

## 运行

需要 macOS、Xcode 命令行工具、Node.js 22 以上、Python 3、TextEdit、LibreOffice、Microsoft Edge 及已配置在线模型和辅助功能的 DSH。每次新建临时配置、空工作目录和应用实例，测试后清理。在线调用会消耗额度。调试日志可能含合成内容、本机路径和窗口编号，请勿公开。

```sh
mkdir -p .local
FLOW_TRIALS=2 FLOW_VARIANT_OFFSET=2 npm run bench:cross-app > .local/paired.log 2>&1
node bench/cross-app/report.js < .local/paired.log > .local/paired.json

FLOW_ACTIVATE=1 FLOW_LABELED=1 FLOW_VARIANT_OFFSET=4 FLOW_TRIALS=1 npm run bench:cross-app > .local/diagnostic.log 2>&1
node bench/cross-app/report.js < .local/diagnostic.log > .local/diagnostic.json
```

要复现第 6 套数据的相反先后顺序，可用 `FLOW_ACTIVATE=1 FLOW_LABELED=1 FLOW_VARIANT_OFFSET=5 FLOW_GROUPS=flow,builtin FLOW_TRIALS=1 npm run bench:cross-app`。

单独运行 `npm run check:clipboard` 会跳过在线模型，在驱动收到粘贴前模拟剪贴板预检失败。默认在后台用一个批次更新两份文稿。使用 `FLOW_ACTIVATE=1 npm run check:clipboard` 可逐个激活临时窗口后再执行同样的两次更新。分别测试 `apply.replacements` 和全选后多行粘贴。脚本检查真实 Writer 文件中的 9 项内容、原文和保存次数。成功时输出 CHECK，不纳入在线任务成功率。纯后台模式可能出现驱动已派发而文字未变化的情况，该检查会失败。

默认两轮，按任务和轮次交替先后顺序。`FLOW_ONLY` 可以逗号分隔任务名。数据偏移加轮数最多为 6。默认预先激活表格并记录首次读取时的焦点。模型只使用后台操作。诊断轮允许模型单独激活指定进程，仍然禁止系统键鼠。`FLOW_LABELED` 将原稿标题中的服务名改为明确标注的字段。两项开关可以分别设置，改变了测试条件的结果应单列。

## 如何读数

- 计时从提交用户请求开始，到 DSH 本轮结束。包括在线推理、工具和应用响应。不含建档、启动窗口、人工审批、麦克风、语音转写、Desktop 聊天界面渲染和事后验收。
- `firstMs` 是首个提交的输入，`firstReceiptMs` 是首次收到原生驱动的已派发回执，都不能证明最终写入正确。读取、激活和口头回复不计输入。报告注明有效样本量，没有输入时不记为 0 秒。
- `correct` 要求最终状态和受保护内容全部符合预期。`success` 另要求每个目标恰好保存一次、只使用分配的工具、无中断并正常结束。预算为每次 120 秒、40 次外层工具、60 次模型调用。触发停止的额外请求也会出现在日志中。`falseDone` 表示模型答复 DONE 但结果有误。
- `completion` 只比较两组均严格通过的配对。`saved` 比较双方都正确落盘且保存次数合规时最后一次保存的回执时间。`allStopsMs` 包含中止和失败，不能解读成成功完成任务所需的时间。百分比变化以同一对的原生组为分母，负值表示缩短。
- 核对最终状态无法发现全部中间误操作。公式接受常见等价写法，未覆盖所有代数变换。Writer 按文字评分，不验证排版。后台协议会拒绝激活、系统输入和部分菜单操作，可能影响高度依赖这些操作的模型。应用路径和进程号已给定，未覆盖找应用和选窗口的耗时。
