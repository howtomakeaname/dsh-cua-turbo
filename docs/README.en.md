<h1 align="center">
  <img src="assets/wordmark.svg" width="368" alt="DSH CUA Turbo">
</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-cua-turbo"><img src="assets/npm.svg" alt="npm v0.3.0"></a>
  <a href="installation.md"><img src="assets/platform.svg" alt="macOS · Windows 11 x64 · DSH"></a>
</p>

<p align="center"><strong>Faster computer use for DeepSeek Harness</strong></p>

<p align="center">
  <a href="usage.md"><img src="assets/rename.en.svg" width="536" alt="Illustration of DSH CUA Turbo changing Project draft to Project docs in a bookmark manager, keeping the URL and saving the change."></a>
</p>

<p align="center">
  <a href="../README.md">中文</a> ·
  <a href="installation.md">Installation</a> ·
  <a href="usage.md">Examples</a> ·
  <a href="../BENCHMARK.md">Benchmarks</a>
</p>

In the isolated example above, DSH CUA Turbo can open the menu, rename a bookmark, save it and check the list in **one tool call**. When the next step depends on the screen, the plugin can run a validated command while the model generates the next one.

## Windows 11 local build

This checkout adds a Windows UI Automation adapter for the built-in DSH provider. Install the archive built from this checkout for Windows support. The npm commands below refer to the upstream release. Try a new Notepad document with the selected DSH model using the [Windows guide](windows.md).

## Install on macOS

Choose the command for your profile. If you’re upgrading, [remove the old package](installation.md#从旧包迁移) from that profile first. These packages register the same `cua_flow` tool.

**Desktop** — Launch the app once and quit with ⌘Q before installing from the terminal. You can also [install a local archive](installation.md#desktop-应用内安装) in the plugin manager.

```sh
dsh plugin --profile desktop add dsh-cua-turbo
```

**Web** uses a separate plugin profile.

```sh
dsh plugin --profile web add dsh-cua-turbo
```

Reopen DSH. Check that **DSH CUA Turbo** and **Computer Use** are enabled and that DSH has Accessibility access in macOS. [Can't find the dsh command?](installation.md#命令行安装)

## First check

Start a new DSH conversation and check the desktop connection.

> Call cua_flow with status exactly once. Report the transport and desktop state. Stop if unavailable. Do not open apps, send input, run shell commands or access files.

Check for `transport` and `caps.sessionLocked: false` before trying the [examples](usage.md).

**Keep your everyday browser profile out of tests.** Use a separate environment with disposable data, signed out and with sync turned off. Stop if the agent proposes scripts, switching data directories or editing application files. [Migration and safety notes](installation.md#从旧包迁移)

## More ways to use DSH CUA Turbo

- **Check several records.** In the test window, compare these six entries with the URLs on my list. Report only mismatches and leave the bookmarks untouched.
- **Work across windows.** Match two reports by order ID. Write missing records and amount discrepancies into the open handover document. Leave both sources unchanged.
- **Speak a request.** On macOS 26, enable the optional [local voice panel](voice.md). Dictate a task and review the transcript before sending it to DSH.

## How it saves time

DSH calls DSH CUA Turbo through the [`cua_flow`](usage.md) tool.

- **Batch actions.** When you know the fields and values, `apply` can group the changes in one call. It reads each value back and stops before submission if a value differs.
- **Stream commands.** For tasks that depend on the current window, `task` checks each complete command as it arrives. It can act before the model finishes its response and read the window again when it changes.

### How many tool calls do ten inputs take?

On the same Mac, `deepseek-flash` entered two TodoMVC lists with each tool. Both tools got every item right and used ten native inputs per list.

| TodoMVC | DSH built-in CUA | Batching with `cua_flow` |
| --- | ---: | ---: |
| First list | 17 calls | **4 calls** |
| Second list | 20 calls | **5 calls** |
| Median time | 16.10 s | **6.07 s** |

The speedup was specific to these lists. Across all eight trials, including tabs, spreadsheets and slides, each tool passed three. The plugin had a longer median runtime when failures were included. [See tested versions, individual results and failure cases](../BENCHMARK.md)

## Permissions and privacy

Actions default to preview. Request background execution explicitly. Deletion, sending, payment and system input require separate approval for each protected step. Even a preview may send window text to the model. A planning task can add a screenshot when controls omit visual details. For text only, set `vision: false` and omit `screenOnly`. Stopping a task in DSH leaves completed actions in place.

[Tool reference](reference.md) · [Pointer and configuration](configuration.md) · [Install from source](installation.md#从源码安装) · [Contributing](https://github.com/howtomakeaname/dsh-cua-turbo/blob/main/CONTRIBUTING.md) · [Issues](https://github.com/howtomakeaname/dsh-cua-turbo/issues)

## Acknowledgments

Thanks to ChatGPT’s **SkyDive** and [Freefall](https://github.com/walidboulanouar/freefall) for inspiring how DSH CUA Turbo streams desktop actions.

## Usage restrictions

For research and education only. **Commercial use is prohibited.** Third-party projects and components remain subject to their respective licenses.
