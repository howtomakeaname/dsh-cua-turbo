# DSH CUA Turbo 在 Windows 上的使用方法

[首页](../README.md) · [工具参考](reference.md) · [安装与排查](installation.md)

此分支使用 DeepSeek Harness 自带的 Windows Computer Use。早期版本在 Windows 11 x64、DSH Desktop 0.3.0-rc.3 上做过记事本实测。离线测试使用 Node.js 24。请用本分支生成的压缩包安装，更新到上游包可能覆盖这里的改动。

## 用当前模型操作记事本

安装本分支，在 DSH Desktop 启用自动电脑操作和 DSH CUA Turbo。打开一个名为 `SkyDive-Test.txt` 的全新空白文档。关闭含敏感内容的其他记事本标签页。在 DSH 的普通智能体会话里选择模型，发送这段自然语言任务。

> 请使用 cua_flow 的 task 模式在记事本的 SkyDive-Test.txt 里创作一句含有 SkyDive 和风的中文短句。先用 apps 返回的应用 ID 和 windows 核对目标，只对唯一匹配且正文为空的窗口执行后台操作。设置 `vision: false` 并只向规划器提供正文编辑器这一行，不用剪贴板，不保存，不关闭。写完后回读核对原文。

首次操作需确认应用与任务授权。`op=task` 会将目标和窗口信息发送给选中的模型，有正常的模型用量。记事本可用 `query="AXTextArea"` 缩小发送范围。对同一文档先观察、再操作时，传入该次观察的 `frame` 和 `windowId`。若窗口发生变化，重新核对目标。已运行的商店应用优先用 `apps` 返回的 ID，直接启动其安装目录里的可执行文件可能打开新标签页。

只改一行时，`set` 和 `fill` 会核对整行值。`dispatched` 表示输入已经派发，需核对返回的正文。`until` 用于提交后的独立回执，不能用输入框自身的内容代替。遇到 `value-mismatch` 或已派发输入后的错误，先观察当前内容，避免重复输入。

同一个有明确标题的单行文档要分步改写时，可以在一次 `act` 中按顺序提交多行 `fill 标题 = 新值`，每步会重新定位并核对全文。在 Windows 后台模式下，`cua_run_code` 可以把一次写入和紧接着的回读合并执行。回读时文档控件编号、标题或正文不符，后续写入会停止。临时读取错误只重试读取。对 `Ctrl+S` 的回读只反映窗口中的文本是否变化，不能证明文件已写入磁盘。

## 安装本地插件

若已安装旧包，请先按[迁移说明](installation.md#从旧包迁移)移除同一配置中的旧包，避免重复注册 `cua_flow`。完全退出桌面版后，在含有 `package.json` 的源码目录运行。先将 `DSH_DESKTOP_DIR` 设为包含 `DeepSeek Harness.exe` 的目录。保留压缩包供 DSH 的包管理器在将来重建插件依赖时使用。

```powershell
$cli = Join-Path $env:DSH_DESKTOP_DIR 'resources\runtime\cli\bin\dsh.cmd'
& $cli --version
npm.cmd test
$archive = npm.cmd pack --ignore-scripts --silent
& $cli plugin --profile desktop add (Resolve-Path -LiteralPath $archive).Path
& $cli plugin --profile desktop list --depth 0
```

重新打开 DSH Desktop，在插件页检查 DSH CUA Turbo 和「自动电脑操作」。新建普通智能体会话，先执行下面的只读检查。聊天模式可能没有工具。桌面锁定或出现系统提权提示时，请先自行处理。

> 用 cua_flow 查询 status，告诉我 caps.platform、sessionLocked 和 transport。只读检查，不打开应用。

`caps.platform` 应为 `windows`，`sessionLocked` 应为 `false`。`transport` 可为 `cua`、`cua_run_code` 或 [PTC 桥接](configuration.md#程序预设)的 `ptc`。标准预设可以使用 DSH 模型规划。

## 选择应用和窗口

`op=apps` 不带 `query` 时列出正在运行并有窗口的应用。带查询时由新版 DSH 搜索已安装应用。把返回的 `id` **完整复制**到 `app`，包括大小写和路径。也可使用已确认的可执行文件绝对路径。DSH 在得到授权后可能启动程序。显示名、窗口名、PID 和 HWND 不能替代应用 ID。

```json
{"op":"apps","query":"记事本"}
```

首次观察省略 `windowId`。有多个可见窗口时，按标题核对后选择返回的 `windowId`。下例中的应用和窗口是占位值，需要替换。

```json
{"op":"observe","app":"C:\\Example\\Editor.exe","query":"AXTextField|AXCheckBox|AXButton"}
```

```json
{"op":"apply","app":"C:\\Example\\Editor.exe","windowId":"12345","mode":"guide","fields":[["名称","项目文档"],["文件夹","开发资料"]],"enable":["固定到顶部"],"submit":"保存书签","until":"书签已保存"}
```

预览无输入。核对目标并获得授权后再使用 `mode="background"`。表单已经可见时省略 `path`，该参数只用于编辑前导航。把最后的保存按钮放在 `submit`，避免提前提交。`task` 使用当前 DSH 规划模型时可能发送窗口文本。未过滤的规划任务在控件缺失或信息不足时可能自动补充截图。仅允许文本时请设置 `vision: false` 并省略 `screenOnly`。`history` 可查询近期耗时和派发次数。

## 平台差异

| 场景 | Windows 行为 |
| --- | --- |
| 窗口和控件 | UI Automation 的 Edit、CheckBox、Button 等会转换成插件统一的 AX 角色。原生编号如 `7/250/-18` 原样传回 DSH，每次重读后重新定位。 |
| 填写与提交 | 按完整控件标题定位，只有可写字段和已知二态开关才能按标签修改。混合状态、同名歧义或回读失败会停止。提交回执不采信输入框回显、帮助信息或 automationId。 |
| 快捷键 | 推荐用 `key ctrl+a`、`key alt+left`、`key enter`。兼容原脚本的 Cmd→Ctrl 和 Option→Alt。系统级组合键不在窗口操作范围内。粘贴会覆盖剪贴板，需要确认。 |
| 输入路线 | 后台优先用 `fill`、`check`、`find`。模拟鼠标可能被 WPF、WinUI 等应用忽略，不会自动改用系统键鼠。`drive` 需要另行授权和宿主支持。 |
| 文档与语音 | macOS 的逐段选区替换、特定 Calc 选区校验和 Swift 语音面板未移植。Windows 不会为逐段替换预先发送全选。 |
| 会话与权限 | 不支持锁屏、UAC 提示、WSL 或普通权限进程操作高权限应用。遇到拒绝或失效快照请停止并检查当前窗口。 |

查看 [DSH 的 Windows 操作说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/computer-use/cua-windows/README.zh.md) 和 [官方版本说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3)。卸载时可在桌面插件管理器移除 DSH CUA Turbo，或完全退出后执行 `& $cli plugin --profile desktop remove dsh-cua-turbo`。
