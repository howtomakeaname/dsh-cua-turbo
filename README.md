<h1 align="center">
  <img src="docs/assets/wordmark.svg" width="368" alt="DSH CUA Turbo">
</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-cua-turbo"><img src="docs/assets/npm.svg" alt="npm v0.3.0"></a>
  <a href="docs/installation.md"><img src="docs/assets/platform.svg" alt="macOS · Windows 11 x64 · DSH"></a>
</p>

<p align="center"><strong>DeepSeek Harness 的电脑操作加速插件</strong></p>

<p align="center">
  <a href="docs/usage.md"><img src="docs/assets/rename.zh.svg" width="536" alt="操作示意。DSH CUA Turbo 在书签管理器里把项目草稿改成项目文档，保留原网址并保存。"></a>
</p>

<p align="center">
  <a href="docs/README.en.md">English</a> ·
  <a href="docs/installation.md">安装指南</a> ·
  <a href="docs/usage.md">操作示例</a> ·
  <a href="BENCHMARK.md">实测结果</a>
</p>

动画演示的是隔离测试环境中的操作流程。DSH CUA Turbo 可以在**一次工具调用**里打开菜单、修改名称、保存并核对结果。需要分步判断时，模型还在规划下一步，插件就能执行已经校验的指令。

## Windows 11 本地适配版

本分支通过 DSH 自带的 Windows UI Automation 接口读写控件。安装后可以让 DSH 当前模型在空白记事本里创作一句话，由 DSH CUA Turbo 输入并回读核对。[试用真实模型](docs/windows.md#用当前模型操作记事本)

请从本分支打包安装。下方 npm 0.3.0 的安装命令对应上游版本。[Windows 安装与使用](docs/windows.md)

## macOS 安装

按使用端选择一条命令。已安装旧包的用户，请先按[迁移说明](docs/installation.md#从旧包迁移)移除对应配置中的旧包，避免重复注册 `cua_flow`。

**Desktop**　先打开一次应用，再按 ⌘Q 退出。也可在[插件管理器中安装压缩包](docs/installation.md#desktop-应用内安装)。

```sh
dsh plugin --profile desktop add dsh-cua-turbo
```

**Web**　使用独立的插件配置。

```sh
dsh plugin --profile web add dsh-cua-turbo
```

重新打开 DSH，确认已启用 **DSH CUA Turbo** 和 **自动电脑操作**，并在 macOS 中授予 DSH 辅助功能权限。[找不到 dsh 命令？](docs/installation.md#命令行安装)

## 首次使用

新建 DSH 会话，先确认电脑操作可用。

> 只调用一次 cua_flow 的 status。告诉我当前通道和桌面状态。不可用就停止。不要打开应用、执行输入、调用终端或读写文件。

确认返回 `caps.sessionLocked: false` 和 `transport` 后，再用[操作示例](docs/usage.md)检查测试窗口。

**请勿用日常浏览器配置试跑。** 仅用独立、未登录、未开启同步的测试环境和可丢弃的数据。若 DSH 提议改用脚本、切换配置目录或直接操作应用文件，请停止任务。[旧包迁移与安全说明](docs/installation.md#从旧包迁移)

## 更多用法

- **批量核对**　在测试窗口中逐条核对这六个项目的网址。只列出与清单不符的项，不要修改。
- **跨窗口对账**　按订单号核对两份报表，把缺失记录和金额差异写进已打开的交接单，保留原始报表。
- **语音下达任务**　在 macOS 26 上启用[本地语音面板](docs/voice.md)，说出任务，确认转写后提交给 DSH。

## 快在哪里

DSH 通过 [`cua_flow`](docs/usage.md) 调用 DSH CUA Turbo。

- **批量操作**　已知字段和值时，`apply` 把相关操作合在一次调用里，写入后会回读。值不符时，插件会在提交前停下。
- **流式执行**　需要根据界面决定下一步时，`task` 每收到一条完整指令就能校验并执行，界面变化后再读取窗口。

### 同样 10 次输入，需要多少次工具调用？

在同一台 Mac 上，`deepseek-flash` 分别用两种工具录入两份 TodoMVC 清单。两组都录对了全部条目，每份清单各用了 10 次原生输入。

| TodoMVC | DSH 内置 CUA | 批量操作 `cua_flow` |
| --- | ---: | ---: |
| 第一份清单 | 17 次调用 | **4 次调用** |
| 第二份清单 | 20 次调用 | **5 次调用** |
| 用时中位数 | 16.10 秒 | **6.07 秒** |

这组收益限于清单任务。把标签页、表格和幻灯片也算上，两组都通过了 8 次任务中的 3 次。计入失败尝试后，插件组的总耗时中位数更长。[查看测试版本、逐次成绩和失败原因](BENCHMARK.md)

## 权限与隐私

默认只预览，后台执行需明确指定。删除、发送、付款等高风险操作及系统键鼠输入需逐步确认。预览时也可能向模型发送窗口文字。`task` 会在控件信息不足时补充目标窗口截图。只允许文字时请传 `vision: false`，并省略 `screenOnly`。可随时在 DSH 中停止，已经执行的操作不会自动撤销。

[工具参考](docs/reference.md) · [虚拟指针与配置](docs/configuration.md) · [从源码安装](docs/installation.md#从源码安装) · [参与开发](https://github.com/howtomakeaname/dsh-cua-turbo/blob/main/CONTRIBUTING.md) · [反馈问题](https://github.com/howtomakeaname/dsh-cua-turbo/issues)

## 致谢

感谢 ChatGPT 的 **SkyDive** 和 [Freefall](https://github.com/walidboulanouar/freefall) 为本项目的流式电脑操作设计提供灵感。

## 使用限制

本项目仅供研究与学习，**不得用于商业用途**。第三方项目及组件遵循各自的许可条款。
