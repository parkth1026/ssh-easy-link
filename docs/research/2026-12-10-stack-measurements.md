# 单文件 Windows 可执行程序：技术栈实测（2026-12-10）

本文件记录本机实测的原始数字。结论只用于选型讨论，不是决策。

## 测试环境

- 机器：Windows 11 Pro（10.0.26300），x64。开发机，非小白电脑。
- 工作目录：`%TEMP%\stack-spike-2026-12-10`（临时目录，仓库外）。
- 计时脚本：Node 22.15.1 跑零依赖 `.mjs`，`spawnSync` 计墙钟时间。
- 每个栈实现同一个 probe：`--json`、`serve`、`clip`、`clipcheck`、`reg`。
- 「冷启动」= 连续 20 次进程启动。文件已在系统缓存里，不是磁盘冷启动。

## 工具链版本与第三方依赖

| 栈 | 版本 | 运行时第三方依赖 | 构建时额外依赖 |
|---|---|---|---|
| Bun | 1.4.2 | 无（`Bun.serve`、`bun:ffi`） | 无 |
| Deno | 2.9.9（官方 zip，SHA256 已核对） | 无（`Deno.serve`、`Deno.dlopen`） | 首次编译下载 denort |
| Rust | rustc/cargo 1.99.1（stable-msvc） | 无（手写 `extern "system"`） | MSVC link.exe |
| Go | 1.27.5（官方 zip，SHA256 已核对） | 无（`net/http`、`syscall`） | 无 |
| .NET NativeAOT | SDK 10.0.303，ILCompiler 10.0.11 | 无 NuGet 引用（BCL + `LibraryImport`） | SDK 自动还原 ILCompiler 包；需 VS C++ Build Tools |
| Node SEA（可选） | Node 22.15.1 | 无（`node:http`） | `postject@1.0.0-alpha.6`（npm） |

说明：
- Rust 惯用做法是 `windows-sys` crate；Go 惯用做法是 `golang.org/x/sys/windows`。本次为对齐「只用标准库」没有用。
- Go 用 `syscall.Proc.Call` 时，`go vet` 报 4 条 `possible misuse of unsafe.Pointer`。功能正常。
- .NET 还原时报 `NU1903`：ILCompiler 10.0.11 有高危公告（GHSA-p3jp-9v83-76w9）。
- Node 22 没有 FFI。Node SEA 只实现了 `--json` 和 `serve`；`clip`、`reg` 要原生插件或调外部进程。

## 构建命令

| 栈 | 命令 |
|---|---|
| Bun | `bun build --compile --windows-hide-console --no-compile-autoload-dotenv --no-compile-autoload-bunfig probe.mjs --outfile probe.exe` |
| Deno | `deno compile --no-terminal --allow-ffi --allow-net=127.0.0.1 --no-check -o probe.exe probe.ts` |
| Rust | `cargo build --release`；`#![windows_subsystem = "windows"]`；profile：`opt-level="z"`、`lto=true`、`codegen-units=1`、`panic="abort"`、`strip=true` |
| Go | `go build -trimpath -ldflags "-s -w -H=windowsgui"` |
| .NET | `dotnet publish -c Release -r win-x64`；`OutputType=WinExe`、`PublishAot`、`InvariantGlobalization`、`OptimizationPreference=Size`、`StackTraceSupport=false`、`UseSystemResourceKeys` |
| Node SEA | `node --experimental-sea-config` → 复制 node.exe → `npx postject ... NODE_SEA_BLOB`；GUI 版再手改 PE Subsystem 为 2 |

## 主结果表

| 栈 | 体积（字节） | MB | PE 子系统 | `--json` 中位 ms | p90 ms | 首次 ms | serve 就绪 ms | serve 空闲工作集 / 私有 MB |
|---|---:|---:|---|---:|---:|---:|---:|---|
| Bun | 86,092,288 | 82.10 | 2（GUI） | 23.0 | 24.4 | 24.6 | 25.1 | 21.4 / 75.0 |
| Deno | 83,731,033 | 79.85 | 2（GUI） | 27.3 | 29.1 | 28.9 | 31.1 | 29.4 / 16.9 |
| Rust | 139,264 | 0.13 | 2（GUI） | 13.6 | 15.7 | 16.3 | 11.9 | 6.5 / 1.1 |
| Go | 6,769,664 | 6.46 | 2（GUI） | 61.5 | 65.1 | 61.5 | 13.2 | 8.3 / 44.4 |
| .NET NativeAOT | 1,014,272 | 0.97 | 2（GUI） | 14.7 | 16.3 | 17.9 | 15.6 | 8.8 / 3.1 |
| Node SEA（控制台） | 84,591,104 | 80.67 | 3（控制台） | 103.1 | 105.3 | 106.6 | 63.4 | 32.4 / 15.7 |
| Node SEA（改 GUI） | 84,591,104 | 80.67 | 2（GUI） | 86.2 | 90.8 | 91.4 | 48.9 | 29.2 / 13.8 |

- 现有产品 `ssh-easy-link/dist/ssh-easy-link.exe`（Bun）：86,473,216 字节（82.47 MB），PE 子系统 2（GUI）。只读，未运行。
- serve 内存：拿到 URL 后、发请求前，用 `Get-Process` 读 `WorkingSet64`、`PeakWorkingSet64`、`PrivateMemorySize64`。峰值工作集与工作集相差 ≤1 MB，表里只列工作集。

### Go 的退出延迟（额外发现）

Go 的 `--json` 中位 61.5 ms，但 serve 就绪只要 13 ms。拆开测（15 次中位）：

| 栈 | 首字节 ms | 进程退出 ms |
|---|---:|---:|
| Go（GUI） | 10.5 | 57.8 |
| Go（控制台版，不加 `-H=windowsgui`） | 24.9 | 72.6 |
| Rust | 10.4 | 12.2 |
| .NET NativeAOT | 12.7 | 15.5 |
| Bun | 22.7 | 25.6 |
| Deno | 23.0 | 28.2 |

结论：Go 输出很快，但进程退出多花约 45 ms。与子系统无关。原因未查。

### 20 次 `--json` 原始耗时（ms）

| 栈 | 依次 |
|---|---|
| Bun | 24.6, 23.7, 23.3, 22.9, 22.8, 21.4, 23.1, 26.9, 23.9, 22.6, 22.1, 22, 23.4, 23.3, 24.4, 23, 23.2, 22.5, 22, 22.9 |
| Deno | 28.9, 25.9, 25.4, 24.4, 25, 24.6, 23.9, 26, 30.3, 28, 32.5, 26.9, 28.6, 27.9, 27.6, 27.3, 29.1, 27.2, 27.4, 28 |
| Rust | 16.3, 15.7, 13.3, 13.4, 12.2, 14.1, 14.4, 13.3, 14.2, 17.7, 13.7, 12.9, 12.7, 15, 13.6, 13.1, 13.1, 13.2, 13.7, 14.3 |
| Go | 61.5, 62.5, 63.1, 66.3, 105, 65.1, 63.8, 61.5, 62.2, 64.6, 58.2, 59, 57.9, 59.3, 61.9, 58.2, 55.3, 62.4, 56.8, 59.8 |
| .NET NativeAOT | 17.9, 14.7, 15.7, 17, 13.5, 13.5, 13.7, 14.9, 15.6, 14.6, 15.4, 14.5, 14.3, 15.5, 14.6, 16.3, 14.9, 15.3, 14.4, 14.1 |
| Node SEA | 106.6, 105.3, 103.5, 104, 102.6, 102.5, 102.3, 101.7, 103.1, 101.8, 103.2, 104.3, 101.5, 105.5, 104.5, 101.7, 104.3, 103.3, 101, 95.8 |
| Node SEA（GUI） | 91.4, 87.5, 87.3, 87, 87.8, 85.7, 90.4, 91.2, 90.8, 86.6, 84.2, 86.2, 83.2, 85.3, 84.7, 84.2, 83.4, 86.5, 85, 83.6 |

## 功能检查

| 栈 | 管道 stdout | `cmd /c` 捕获 | 交互 cmd 窗口可见 | 交互 PowerShell 窗口可见 | serve（200 + 页面标记 + 自动退出） | clip 四项格式 | reg（REG_EXPAND_SZ 原值） |
|---|---|---|---|---|---|---|---|
| Bun | 是 | 是 | 否 | 否 | 是 | 是 | 是 |
| Deno | 是 | 是 | 否 | 否 | 是 | 是 | 是 |
| Rust | 是 | 是 | 否 | 否 | 是 | 是 | 是 |
| Go | 是 | 是 | 否 | 否 | 是 | 是 | 是 |
| .NET NativeAOT | 是 | 是 | 否 | 否 | 是 | 是 | 是 |
| Node SEA（控制台） | 是 | 是 | 是 | 是 | 是 | 未实现 | 未实现 |
| Node SEA（GUI） | 是 | 是 | 否 | 否 | 是 | 未实现 | 未实现 |

- clip 判据：写入后用两种方法读回。① 同一 probe 的 `clipcheck`；② 独立 PowerShell（`System.Windows.Forms.Clipboard`）。五个栈两种方法结果一致：文本 `ssh demo`；`ExcludeClipboardContentFromMonitorProcessing`、`CanIncludeInClipboardHistory`、`CanUploadToCloudClipboard` 三个格式都在，值都是 DWORD 0。剪贴板所有者是 `HWND_MESSAGE` 下的 `STATIC` 窗口。
- reg 判据：读 `HKLM\SYSTEM\CurrentControlSet\Services\EventLog` 的 `ImagePath`，用 `RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND`（.NET 用 `DoNotExpandEnvironmentNames`）。五个栈都返回 type=2（REG_EXPAND_SZ），长度 69，前 10 字符 `%SystemRoo`。
- 「交互窗口可见」测法：辅助程序用 `CREATE_NEW_CONSOLE` + `SW_HIDE` 开一个真实控制台，在里面跑 `cmd /d /c "probe --json & echo AFTER"` 或 PowerShell `& probe --json; 'AFTER'`，再 `AttachConsole` 读屏幕字符。GUI 子系统程序在所有栈里输出都丢失，屏幕只有 `AFTER`。
- 补救实测（仅 Rust 变体）：启动时若 `GetStdHandle(STD_OUTPUT_HANDLE)` 无效，调用 `AttachConsole(ATTACH_PARENT_PROCESS)`。结果：管道仍正常；cmd 窗口可见输出；PowerShell 窗口可见，但出现在 `AFTER` 之后（PowerShell 不等待 GUI 程序退出）。其他栈可用同一 Win32 调用实现，未逐一测。

## 构建时间（本机，单次）

| 栈 | 时间 | 备注 |
|---|---|---|
| Bun | 0.34–0.50 s | 一行命令，无摩擦 |
| Deno | 首次 10.8 s（含下载 denort），之后 0.75 s | 需在编译时写死权限 `--allow-ffi --allow-net` |
| Rust | 清空后 1.95 s | 无依赖所以快；Win32 声明全手写 |
| Go | 空缓存 18.5 s（编译标准库），热缓存 0.58 s | 无摩擦 |
| .NET NativeAOT | 清空后 5.1 s（包已缓存） | Git Bash 丢掉 `ProgramFiles(x86)` 环境变量，且 vcvarsall 要从 PATH 找 `vswhere.exe`；要在 PowerShell 里补这两项才能链接。NuGet 缓存 1.1 GB（含两次跨平台尝试下载的包） |
| Node SEA | 7.1 s | 要 npm 的 postject；注入后签名损坏（警告）；无 GUI 开关，要手改 PE |

## 跨平台编译（只构建，不运行）

| 栈 | macOS arm64 | Linux x64 | 缺什么 |
|---|---|---|---|
| Bun | 是（62,226,930 字节，Mach-O arm64，含 LC_CODE_SIGNATURE） | 是（81,319,392 字节，ELF x86-64） | 无。`--target=bun-darwin-arm64` / `bun-linux-x64`；目标运行时本机已有缓存 |
| Deno | 是（70,794,210 字节，Mach-O arm64，含 LC_CODE_SIGNATURE） | 是（110,215,616 字节，ELF x86-64） | 无。`--target` 自动下载对应 denort |
| Go | 是（5,528,514 字节，Mach-O arm64，含 LC_CODE_SIGNATURE） | 是（5,804,192 字节，ELF x86-64） | 无。`GOOS/GOARCH`，`CGO_ENABLED=0` |
| Rust | 否 | 否 | macOS：未装 `aarch64-apple-darwin` std，且需 macOS 链接器/SDK（如 cargo-zigbuild）。Linux gnu：std 已装，但缺 `cc`；改用 rust-lld 后缺 `-lgcc_s -lutil -lrt -lpthread`。musl x64 std 未装 |
| .NET NativeAOT | 否 | 否 | `error : Cross-OS native compilation is not supported.`（ILCompiler 10.0.11） |
| Node SEA | 未测 | 未测 | 需下载目标平台 node 二进制再注入；macOS 还要重签名 |

说明：
- 跨平台产物只核对了文件头（magic、CPU 类型、签名段存在）。本机没有 Mac 和 Linux，没有运行。
- macOS 的签名段是否被 Gatekeeper 接受，未验证。

## Defender 本地扫描

未测。原因：`WinDefend` 服务已停止（启动类型 Manual），`Get-MpComputerStatus` 显示 `AMServiceEnabled=False`；安全中心登记了另一款第三方杀毒软件。`MpCmdRun.exe -Scan -ScanType 3 -File <exe> -DisableRemediation` 对 7 个文件都返回 `hr = 0x800106ba`（RPC 服务不可用）。启动该服务需要管理员，按规则未做。

## 未覆盖项

- 磁盘冷启动（清文件缓存后首次启动）未测。
- `--json` 的峰值内存未测；只测了 serve 空闲时的内存。
- 小白电脑（无开发工具、有 SmartScreen / 第三方杀软）上的首次运行行为未测。
- 现有产品二进制只读了体积和子系统，未计时。

## 复现

临时目录 `%TEMP%\stack-spike-2026-12-10` 保留了全部源码和脚本：
- 各栈源码：`bun/probe.mjs`、`deno/probe.ts`、`rust/src/main.rs`、`go/*.go`、`dotnet/Program.cs`、`nodesea/probe.cjs`、`rust-attach/src/main.rs`。
- 工具：`tools/bench.mjs`（主测试）、`tools/exitgap.mjs`（首字节 vs 退出）、`tools/pe.mjs`（读/改 PE 子系统）、`tools/magic.mjs`、`tools/macsig.mjs`、`tools/psclip.ps1`（独立剪贴板校验）、`tools/contest`（隐藏控制台读屏）。
- 原始 JSON：`results/bench.json`。
