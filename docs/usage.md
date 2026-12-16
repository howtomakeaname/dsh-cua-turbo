# 用 cua_flow 操作窗口

[首页](../README.md) · [安装](installation.md) · [参数与指令](reference.md) · [语音面板](voice.md)

直接用自然语言告诉 DSH 目标和范围即可。下面的 JSON 展示模型应传给 `cua_flow` 的参数。示例中的应用名、标签、编号和回执都要替换为目标窗口的实际值。

## 先定位，后执行

> 用 cua_flow 查看 Projects 的可见窗口，找到项目编辑页。只读取 Owner 字段和保存按钮，先不要修改。

```json
{"op":"windows","app":"Projects"}
```

```json
{"op":"observe","app":"Projects","windowId":"42","query":"Owner|Save"}
```

`app` 可用应用名、Bundle ID、路径或 DSH 支持的进程选择器。只有一个可见窗口时可省略 `windowId`。多窗口时使用返回的窗口编号，后续保持同一个应用选择器。选择应用可能经 DSH 批准后在后台启动应用。

## 标签和值都已知时用 apply

> 在 Projects 的项目编辑页把 Owner 改成 Mira，保存一次，核对 Changes saved。只操作这个窗口。

```json
{
  "op": "apply",
  "app": "Projects",
  "windowId": "42",
  "mode": "background",
  "fields": [["Owner", "Mira"]],
  "submit": "Save",
  "until": "Changes saved"
}
```

`apply` 按顺序打开 `menu`、经过 `path`、填写 `fields`、设置 `enable` 和 `disable`，最后触发 `submit`。每项均可省略。填写后会回读，值不符就停止。只有独立的成功文字才适合做 `until`，别用始终可见的按钮名或刚填入的值。未提供回执时，请检查返回的控件树。

首页的 Chrome 示例也可以用一次 `apply` 完成。下面的参数用于确认计划后的后台执行。先确认当前文件夹中只有一条「项目草稿」，且没有名为「项目文档」的书签。中文 Chrome 中的菜单和字段名称可能随版本变化。

```json
{
  "op": "apply",
  "app": "Google Chrome",
  "mode": "background",
  "menu": "项目草稿",
  "path": ["修改"],
  "fields": [["名称", "项目文档"]],
  "submit": "保存",
  "until": "项目文档"
}
```

这里只修改名称，`until` 核对新名称是否出现。需要独立核对网址时，请再次打开修改对话框查看并取消。

自动保存的设置不需要额外点保存。下面的示例进入偏好设置并调整两个开关。

```json
{
  "op": "apply",
  "app": "Projects",
  "mode": "background",
  "path": ["Preferences"],
  "enable": ["Alerts"],
  "disable": ["Sounds"],
  "query": "AXCheckBox"
}
```

## 步骤明确时用 act

先预览目标。引导模式在能获得控件边界时返回窗口内的标记坐标。

```json
{"op":"act","app":"Projects","windowId":"42","mode":"guide","plan":"find 搜索"}
```

获准后发送完整计划。一行一条指令，JSON 中用 `\n` 分隔。

```json
{
  "op": "act",
  "app": "Projects",
  "windowId": "42",
  "mode": "background",
  "plan": "fill Owner = Mira\ncheck Alerts\nfind Save",
  "until": "Changes saved"
}
```

`fill`、`check` 和 `uncheck` 使用完整标签，跳过已满足的状态。有独立回执的固定计划如果一开始就匹配，可能直接跳过输入。不要根据弹窗出现前的编号操作弹窗。

## 有先后条件时用 macro

当每一步都依赖一个可文字核对的界面检查点时，用 `macro` 一次交给插件按顺序等条件、执行、再核对：

```json
{
  "op": "macro",
  "app": "Projects",
  "windowId": "42",
  "mode": "background",
  "goal": "把 Owner 改成 Mira 并保存",
  "pulse": true,
  "steps": [
    {"id": "edit-owner", "when": "Owner", "do": "fill Owner = Mira", "expect": "Mira", "timeoutMs": 3000},
    {"id": "save", "do": "find Save", "expect": "Changes saved", "timeoutMs": 3000}
  ]
}
```

每步先等 `when`（AX 树短文字），再做 `do`（同 `act` 的指令语言），`expect` 没在期限内出现就停下并返回当前状态；`completed` 是已完成步骤数。加 `pulse:true` 会用 4fps 截图哈希门控等待，截图不变就不读 AX（适合等得久的状态）。它是固定步骤而不是规划器；界面变化不在你的预期内时，传了 `goal` 就会自动回退到现有 `task` planner 接续（返回 `fallback:"task"`），没传则只返回状态；也可以直接用 `task`。

## 需要看下一屏时用 task

```json
{
  "op": "task",
  "app": "Projects",
  "windowId": "42",
  "mode": "background",
  "goal": "展开项目列表，切到已归档视图。不要修改项目。",
  "until": "归档项目列表",
  "rounds": 3
}
```

插件向规划模型提交当前观察，收到完整指令行后即可校验执行。需要新界面时，规划器用 `refresh` 请求下一轮观察。界面没有进展时停止。简单的「向下滚动 3 行」「点击“搜索”」「按下 cmd+t」等完整短句可在本地解析。模型调用与预览的数据范围见[模式与隐私](reference.md#模式与隐私)。

## 编辑短纯文本文档

```json
{
  "op": "apply",
  "app": "LibreOffice",
  "mode": "background",
  "replacements": [["Owner: Sam", "Owner: Mira"], ["Status: Draft", "Status: Ready"]]
}
```

此操作仅适用于已核对的 macOS 纯文本段落。编辑器需要把段落暴露为独立的 `AXTextArea`。插件全选后检查选区，只替换唯一匹配的完整旧行，保留其他行。粘贴后再次核对文本，再发送 ⌘S。审批、界面变化或验证失败可能中断流程。请勿用于富文本、隐藏内容或部分选区。

从 0.3.0 起，还可传入一对完整旧文和新文，要求逐行匹配选区、行数相同，最多 32 行，编译后的单条指令不超过 4096 字符。保存快捷键后的可见文字不能证明文件已经落盘。

## 跨应用对账与批量菜单

一次调用只操作一个窗口。可先在来源窗口读取表格，再单独操作已授权的目标窗口。

### 计算表格

```json
{
  "op": "observe",
  "app": "LibreOffice",
  "table": {
    "latest": ["SKU", "Version"],
    "where": [["State", "open"]],
    "subtract": ["Price", "Cost", "Margin"],
    "above": ["Margin", "0"],
    "sort": ["Margin", "desc"]
  }
}
```

先用未过滤的 `observe` 获取列名。完整可见的纯文本表格可以用两侧有空格的 `|`、`/` 或 `;` 分列。表格查询依次执行版本去重、等值过滤、相减、数值筛选和排序，返回 `rows`、`count` 和 `sums`。数字最多六位小数。可传入前一次的 `frame`，在源窗口变化时拒绝继续。不要同时传 `query`、`vision` 或 `screenOnly`。

### 逐项查看后取消

```json
{
  "op": "apply",
  "app": "Google Chrome",
  "mode": "background",
  "items": [{"menu": "Alpha"}, {"menu": "Beta"}],
  "path": ["修改"],
  "read": ["网址"],
  "submit": "取消"
}
```

`read` 放在顶层，指定每个对话框共用的精确字段名。只允许用「取消」或「Cancel」关闭。返回的 `completed` 中，每项包含行名 `menu` 和读到的字段 `collected`。

### 逐项修改并核对

```json
{
  "op": "apply",
  "app": "Google Chrome",
  "mode": "background",
  "items": [
    {"menu": "Alpha", "fields": [["名称", "First"]], "until": "First"},
    {"menu": "Beta", "fields": [["名称", "Second"]], "until": "Second"}
  ],
  "path": ["修改"],
  "submit": "保存"
}
```

需要相同菜单和对话框。每项提供完整旧标题、字段和值，以及保存后才出现的独立新标题。每次保存前重新检查所有字段，关闭后核对列表，再继续下一项。单次最多 6 项、共 32 步。中断后先看 `completed` 并重新读取列表。已完成的修改无法自动撤销。
