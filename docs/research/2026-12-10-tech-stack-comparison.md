# ssh-easy-link 技术栈对比（文档证据版）

- 日期：2026-12-10
- 范围：只看公开文档、上游 issue、发布说明和第三方实测。本机构建实测由另一个 agent 负责，这里不重复。
- 规则：工作量和重写成本不参与判断。每条结论带来源链接；查不到的写 **UNVERIFIED**。
- 利益披露：本报告由 Anthropic 的模型撰写。Bun 归 Anthropic 所有（[Bun 官方博客](https://bun.com/blog/bun-joins-anthropic)）。请把这一点当作潜在偏差来审阅。

---

## 0. 结论先行

1. **SmartScreen 和杀软风险基本与技术栈无关，签名才是决定因素。** 所有候选栈的产物都是标准 PE，都能签名。Go、Rust、.NET AOT、Bun 运行时本身都有过 Defender `!ml` 误报记录。现有证据不能给各栈的误报率排出可靠的名次。
2. **Deno 出局。** 2026-10-09 Deno 团队并入 Cloudflare，运行时只再维护一年（到 2027-10），之后停止开发。
3. **Bun 的最大弱点在 Win32 调用层，而不在打包层。** 官方文档原话：`bun:ffi` 是实验性的，「不要在生产中依赖它」。2026 年仍有未修的正确性 bug：#44906 中，以 double 形式存储的数传给 `u32`/`i32` 参数时变成 0。本项目 `win32-ffi.mjs:303` 向 `u32` 参数传了 `0xFFFFFFFF`（这个值超出 int32，在 JS 引擎里按 double 存储）。是否中招需要实测（见实验 E3）。
4. **体积差 40 倍以上。** Bun Windows x64 运行时本体 84.8 MB；Go 约 2 MB，Rust 不到 1 MB，.NET 10 AOT 的 hello world 约 1 MB。askpass 每输一次密码都要重新拉起一次自己的 exe。小白也要下载这个文件。
5. **从这台 Windows 开发机出 macOS/Linux 产物：** Go 和 Bun 能直接交叉编译；.NET AOT 官方明确不支持跨 OS 编译；Rust 要 macOS SDK。用 GitHub Actions 的 macOS 和 Linux runner 构建时，这条差异就不再关键。

**推荐（按产品价值和风险）：引擎改用 Go（只用标准库，外加可选的 `golang.org/x/sys/windows`）。网页前端保持 HTML/JS，用 `embed` 打进二进制。前后端共用一份 JSON Schema 作为契约。** 第二选择是 .NET 10 NativeAOT。在第 5 节列出的翻转条件成立前，Bun 暂时保留。翻转条件见第 5 节。

---

## 1. 对比矩阵

评分 1–5，5 最好。「≈」表示证据不足以拉开差距。

| 维度 | Bun `--compile` | Deno `compile` | Node SEA | Go | Rust | .NET 10 AOT | Tauri（Rust+WebView2，换壳方案） |
|---|---|---|---|---|---|---|---|
| 1 体积/冷启动 | 2 | 2 | 1 | 5 | 5 | 4 | 4 |
| 2a 杀软误报记录 | ≈ | ≈ | ≈ | ≈（官方 FAQ 承认常见） | ≈ | ≈ | ≈ |
| 2b 签名集成 | 4 | 4 | 3 | 5 | 5 | 5 | 5 |
| 3 GUI 子系统 + 管道 stdout | 4 | 3 | 1 | 5 | 5 | 5 | 4 |
| 4 Win32 互操作质量/安全 | 2 | 3 | 1 | 4 | 5 | 5 | 5 |
| 5 交叉编译/macOS | 4 | 4 | 2 | 5 | 2 | 2 | 2 |
| 6 零依赖可行性 | 5 | 5 | 4 | 5 | 2 | 5 | 1 |
| 7 工具链成熟度/维护 | 3 | 1 | 2 | 5 | 5 | 4 | 4 |
| 8 与 JS 前端契约共享 | 5 | 5 | 5 | 3 | 3 | 3 | 3 |
| 9 安全面 | 3 | 2 | 3 | 4 | 5 | 4 | 4 |

各格依据见第 2 节。

---

## 2. 逐维证据

### 2.1 体积与冷启动

| 栈 | 证据 |
|---|---|
| Bun | Bun 1.4：Windows x64 从 93.9 MB 降到 84.8 MB，arm64 75.1 MB，macOS arm64 61.2 MB；Windows 上 Bun 启动 15.5 ms（[Bun 1.4 发布说明](https://bun.com/blog/bun-v1.4)）。官方文档自己承认「Bun 的二进制还是太大」（[Executables 文档](https://bun.com/docs/compiler/executables)）。`--trim`/`--aot` 能缩小体积，但都标为 experimental。本项目实测 82 MB（HANDOFF.md）。 |
| Deno | 官方示例页说编译产物「大约 70 MB」（[Deno 示例](https://docs.deno.com/examples/deno_compile/)）。 |
| Node SEA | 本项目实测 88 MB，CONSOLE 子系统（HANDOFF.md）。 |
| Go | 官方 FAQ：hello world「几 MB」（[Go FAQ](https://go.dev/doc/faq)）。第三方 hyperfine 测得 2.1 MiB，`--version` 9.0 ms（M4 Max，[cli-lang-bench](https://github.com/ngs/cli-lang-bench)）。 |
| Rust | 同一基准：392.7 KiB，3.7 ms（[cli-lang-bench](https://github.com/ngs/cli-lang-bench)）。 |
| Bun 编译产物 | 同一基准：59.3 MiB，15.5 ms；用 `--bytecode` 时 11.2 ms（macOS，[cli-lang-bench](https://github.com/ngs/cli-lang-bench)）。 |
| .NET 10 AOT | Win11 x64 上 hello world 1.06 MB，启动 7 ms（第三方，[DEV 文章](https://dev.to/nazecode/how-big-is-hello-world-in-c-from-76-mb-down-to-073-mb-ja)）。带 HTTP 服务和 JSON 后的体积 **UNVERIFIED**；有第三方估计 ASP.NET minimal API 约 12 MB。 |
| Tauri | 官方说最小应用「可小于 600 KB」（[Tauri v2](https://v2.tauri.app/start/)）；第三方称 Windows 上约 1.2 MB。 |

- 84 MB 的 exe 每次启动是否会被 Defender 实时扫描拖慢：**UNVERIFIED**。这会影响 askpass 路径（见实验 E2）。

### 2.2 杀软 / SmartScreen / 签名

**SmartScreen 机制（与栈无关）**
- SmartScreen 看两个信号：发布者证书的信誉，和该文件哈希的信誉。未签名文件每个新版本都从零信誉开始，用户会看到「Windows 已保护你的电脑」，必须点「仍要运行」（[MS Learn: SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)）。
- EV 证书 2024 年起不再秒过 SmartScreen，和 OV 一样要积累信誉（[MS Learn: Code signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)）。
- **Windows 11 的 Smart App Control（SAC）会直接拦截未签名且无信誉的程序，并且没有单个应用的放行入口**；用户只能整体关闭 SAC（[SAC FAQ](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions)；[MS Learn: SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) 的 Tip）。对小白来说，这是比 SmartScreen 更硬的墙。
- Microsoft Store（MSIX）由微软重新签名，不出 SmartScreen 警告（同上）。

**签名途径（与栈无关）**

| 途径 | 价格 | 资格 | 来源 |
|---|---|---|---|
| Azure Artifact Signing（原 Trusted Signing） | 约 $9.99/月 | 组织：美、加、欧盟、英；**个人：仅美、加** | [MS Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options) |
| OV 证书 | $150–300/年；私钥必须放在 HSM 或硬件令牌里 | 全球 | 同上 |
| SignPath Foundation | 免费 | 要求 OSI 许可证、CI 可验证构建、每次发布人工审批；发布者名显示为 SignPath Foundation | [MS Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)；要求细节为第三方汇总，[foropensource](https://foropensource.com/company/signpath/) |
| Certum 开源开发者证书（云端 SimplySign） | €49 起 | 证书显示个人姓名，前缀「Open Source Developer」 | [Certum 商店](https://shop.certum.eu/open-source-code-signing-on-simplysign.html) |

- 本仓库根目录**没有 LICENSE**；只有 `windows-ssh-link/LICENSE`（MIT）。申请 SignPath 前要先补齐。

**各栈的误报记录**

| 栈 | 证据 |
|---|---|
| Go | 官方 FAQ 承认：「这很常见，尤其在 Windows 上，几乎都是误报」（[Go FAQ](https://go.dev/doc/faq)）。microsoft/go #1255（2024）：Defender 机器学习模型「越来越多」地把 Go 二进制判成木马（[issue](https://github.com/microsoft/go/issues/1255)）。有报告称 `-s -w` 剥离符号后更容易触发（[golang-nuts](https://groups.google.com/g/golang-nuts/c/Au1FbtTZzbk)）。 |
| Rust | rust-lang/rust #88297：hello world 被判为 Wacatac.B!ml（[issue](https://github.com/rust-lang/rust/issues/88297)）；Tauri #2486 情况相同（[issue](https://github.com/tauri-apps/tauri/issues/2486)）。 |
| .NET AOT | dotnet/runtime #33745（裁剪发布触发误报，标为外部问题）、#110541（.NET 9 AOT 打成 zip 后被报毒）、#105959（.NET 8 空项目 AOT 被报毒）（[#33745](https://github.com/dotnet/runtime/issues/33745)、[#110541](https://github.com/dotnet/runtime/issues/110541)、[#105959](https://github.com/dotnet/runtime/issues/105959)）。 |
| Bun | Bun 运行时本体 2025 年被 Defender 判为木马；2026-02 官方回复「现在我们会签名 Windows x64 可执行文件」并关闭 issue（[#16981](https://github.com/oven-sh/bun/issues/16981)）。**没有找到** `--compile` 产物被 Defender 报毒的上游 issue。没找到不等于没有。 |
| Deno | 历史上 Avast、AVG、Avira 报过 deno.exe（[#5690](https://github.com/denoland/deno/issues/5690)）；没找到 `deno compile` 产物被 Defender 报毒的 issue。 |

- 共同点：`!ml` 后缀表示机器学习启发式判定，主要命中未签名、零信誉、新哈希的文件；各项目的持久解法都是签名（[slang #14848](https://github.com/shader-slang/slang/issues/14848)）。

**各栈与签名的集成**
- Bun：1.2.23 起编译时会剥离基础二进制自带的 Authenticode 签名，之后可以用 signtool 重新签名（[Bun 1.2.23](https://bun.com/blog/release-notes/bun-v1.2.23)）。1.4 修正了 PE 校验和，也截掉了残留的签名字节（[Bun 1.4](https://bun.com/blog/bun-v1.4)）。「签名后 exe 失效」的问题 #20109 已于 2025-09 关闭。
- Deno：1.46 起把载荷放进 PE 资源段，可以正常签名（[PR #24604](https://github.com/denoland/deno/pull/24604)）。
- Node SEA：先用 `signtool remove` 去掉原签名，再注入，最后签名（[Node SEA 文档](https://nodejs.org/api/single-executable-applications.html)）。
- Go、Rust、.NET AOT、Tauri：产物是普通链接器输出，没有附加载荷，签名流程没有特殊之处。

### 2.3 GUI 子系统 exe 照样把 stdout 写进管道

**Windows 本身的行为（与栈无关）**
- GUI 子系统程序启动时不会自动拿到控制台句柄；如果父进程通过 `STARTF_USESTDHANDLES` 传入管道，`GetStdHandle` 返回这个管道句柄（[GetStdHandle](https://learn.microsoft.com/en-us/windows/console/getstdhandle)）。所以 agent 用管道调用时能读到 stdout。这与本项目的实测一致。
- 从终端直接运行、且不加重定向时：在交互模式下，cmd 不等 GUI 程序退出（[`start` 文档](https://learn.microsoft.com/de-de/previous-versions/windows/it-pro/windows-xp/bb491005(v=technet.10))），PowerShell 也不等（第三方说明，[itprotoday](https://www.itprotoday.com/powershell/q-when-i-run-a-win32-process-from-windows-powershell-how-can-i-pause-powershell-so-that-the-process-can-exit-before-i-run-other-powershell-commands-)）。即使程序用 `AttachConsole` 挂到父控制台，输出也会和提示符混在一起。
- 正确做法：先用 `GetFileType` 判断 stdout 是不是管道或文件，是就保持原样；只有句柄为空时才去 `AttachConsole`（[GetStdHandle Remarks](https://learn.microsoft.com/en-us/windows/console/getstdhandle)；[dAppCore/go PR #28](https://github.com/dAppCore/go/pull/28)）。
- 新选项：Win11 24H2 及以后支持清单项 `consoleAllocationPolicy=detached`。CONSOLE 子系统程序被双击时不再弹窗，在终端里运行时仍然正常继承控制台；Win10 会忽略这个清单项（[MS 规范](https://github.com/microsoft/terminal/blob/ec27049553e9ca2135068edf8a9946a9d94ae2c4/doc/specs/%237335%20-%20Console%20Allocation%20Policy.md)；Syncthing 和 pwsh 已在用）。项目还要支持 Win10，所以 GUI 子系统仍然必需。
- GUI 父进程拉起 `ssh.exe` 这种控制台子进程时，必须设 `CREATE_NO_WINDOW` 或 `windowsHide`，否则会闪黑窗。

| 栈 | 证据 |
|---|---|
| Bun | 有 `--windows-hide-console` 选项（[文档](https://bun.com/docs/compiler/executables)）。早期多次报告这个选项不生效（#19916、#24164），#19916 于 2026-07 关闭。Bun 1.4.2 GUI 进程用 `windowsHide:true` 拉起 cmd 时不出窗口（[opencode #52281](https://github.com/anomalyco/opencode/issues/52281)）。另有报告说 `Bun.spawnSync` 忽略 `windowsHide`（[gstack #1784](https://github.com/garrytan/gstack/issues/1784)，Bun 1.3.11）。Bun 不支持自定义清单（文档没有提到）。 |
| Deno | 有 `--no-terminal` 选项（[文档](https://docs.deno.com/runtime/reference/cli/compile/)）；配合管道 stdout 的行为 **UNVERIFIED**。 |
| Node SEA | 文档里没有 GUI 子系统选项；只能靠第三方外壳程序（[nodejs-sea-hide-passthrough](https://github.com/supermarsx/nodejs-sea-hide-passthrough)）。旧 issue 说 Node 找不到 stdio 时会失败（[#12036](https://github.com/nodejs/node/issues/12036)），现状 **UNVERIFIED**。 |
| Go | `-ldflags -H=windowsgui`，有长期的社区用法；从终端运行时输出不显示（[Go Forum](https://forum.golangbridge.org/t/no-println-output-with-go-build-ldflags-h-windowsgui/7633)）。嵌入清单要靠 `.syso` 资源文件，生成它需要 rc/windres 或第三方工具（**UNVERIFIED**：能否零依赖完成）。 |
| Rust | 用 `#![windows_subsystem = "windows"]`（[Reference](https://doc.rust-lang.org/reference/runtime.html)）；std 文档写明 stdout 句柄为空时，写入会静默成功（[std::io::stdout](https://doc.rust-lang.org/std/io/fn.stdout.html)）。 |
| .NET AOT | `OutputType=WinExe`，原生支持 `app.manifest`（常规 MSBuild 能力，本报告没有逐条引用）。 |

### 2.4 Win32 互操作质量

需要的 API：注册表（含 REG_EXPAND_SZ）、服务状态、本地账号和组（netapi32）、`GetExtendedTcpTable`、ACL/SDDL/所有者、全局互斥量、`ReplaceFileW`、剪贴板注册格式、管理员检测。

| 栈 | 证据 |
|---|---|
| Bun | 官方原话：「bun:ffi 是实验性的，有已知 bug 和限制。不要在生产中依赖它。」（[FFI 文档](https://bun.com/docs/runtime/ffi)）。#48156（2026-11，未关闭）抱怨官方没有列出这些已知 bug（[issue](https://github.com/oven-sh/bun/issues/48156)）。**#44906（未关闭）：以 double 存储的数传给 `i32`/`u32`/`i16` 参数时变成 0**（[issue](https://github.com/oven-sh/bun/issues/44906)；复现环境是 macOS 上的 `cc()`，Windows 上的 `dlopen` 路径 **UNVERIFIED**）。#48847：符号缺失时报的错误类型不对。FFI 签名靠手写，没有类型检查。1.4 把 FFI 后端换成了 JSC 内置实现（[Bun 1.4](https://bun.com/blog/bun-v1.4)），实现是新的。 |
| Deno | `Deno.dlopen` 从 2.0 起是稳定 API（[Deno 2.0 RC](https://deno.com/blog/v2.0-release-candidate)）。但运行时即将停止维护。 |
| Node | `node:ffi` 在 26.1 加入，仍是实验性的，官方警告「本质上不安全」（[v26.1.0](https://nodejs.org/en/blog/release/v26.1.0)）。 |
| Go | `golang.org/x/sys/windows`（Go 团队维护，v0.51.0，2026-12-02）导出了 `SecurityDescriptorFromString`、`Get/SetNamedSecurityInfo`、`OpenSCManager`、`QueryServiceStatusEx`、`CreateMutex`、`NetUserGetInfo`、`NetApiBufferFree`、`RegQueryValueEx`、`ExpandEnvironmentStrings`、`CreateJobObject`、`GetFileType`（[pkg.go.dev](https://pkg.go.dev/golang.org/x/sys/windows)）。`GetExtendedTcpTable`、`ReplaceFile`、剪贴板、`NetUserGetLocalGroups` 在检索范围内没有找到（**UNVERIFIED**；页面被截断），可以用 `NewLazySystemDLL` 自己声明。标准库 `syscall` 也能独立完成调用。 |
| Rust | `windows-sys` / `windows` crate 由微软根据 Win32 元数据自动生成签名（常识，本报告没有逐条引用）。`unsafe` 只限于调用点。 |
| .NET | BCL 自带 ACL、SDDL、注册表、Mutex 的托管 API；`LibraryImport` 在编译期生成 P/Invoke 代码。AOT 限制：不支持内置 COM，必须裁剪（[NativeAOT 文档](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/)）。`ServiceController` 和 `HttpListener` 是否没有 AOT 警告：**UNVERIFIED**。 |

**本项目现存的风险点**：`src/platform/win32-ffi.mjs:303` 向 `NetUserGetLocalGroups` 的 `u32 prefmaxlen` 参数传入 `0xFFFFFFFF`。如果 #44906 在 Windows `dlopen` 路径上同样存在，实际传进去的会是 0。这是推断，必须先实测（实验 E3）。

### 2.5 交叉编译、macOS 签名与公证、CI

| 栈 | 证据 |
|---|---|
| Bun | `--target` 支持 windows-x64/arm64、linux-x64/arm64（含 musl）、darwin-x64/arm64（[文档](https://bun.com/docs/compiler/executables)）。除 `hideConsole` 外，Windows 元数据参数都不能在交叉编译时使用。在 macOS 上要启用 hardened runtime，官方建议加 JIT 相关 entitlements（`allow-jit`、`allow-unsigned-executable-memory`、`disable-executable-page-protection`）（[codesign 指南](https://www.bunjs.com.cn/guides/runtime/codesign-macos-executable.html)）。这会削弱 hardened runtime 的保护。 |
| Deno | 任意主机都能编译到 6 个目标；macOS 默认 ad-hoc 签名（[文档](https://docs.deno.com/runtime/reference/cli/compile/)）。 |
| Node SEA | 跨平台构建必须关闭 `useCodeCache` 和 `useSnapshot`；每个目标平台要一份同版本的 node 二进制（[文档](https://nodejs.org/api/single-executable-applications.html)）。 |
| Go | 纯 Go 代码（`CGO_ENABLED=0`）能交叉编译到所有目标（常识）。链接器会给 darwin/arm64 加 ad-hoc 签名，但不给 amd64 加（只有第三方来源，[Appwrite](https://appwrite.io/blog/post/rewriting-the-appwrite-cli-in-go)，**官方出处 UNVERIFIED**）。 |
| Rust | 要链接 macOS 系统库就需要 macOS SDK；cross-rs 因许可问题不提供 Apple 镜像（[Tangram](https://www.tangramvision.com/blog/cross-compiling-your-project-in-rust)）。实际做法是用 macOS CI runner。 |
| .NET AOT | 官方原话：「Native AOT 不支持跨 OS 编译」（[cross-compile 文档](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/cross-compile)）。 |

- macOS 公证需要 Apple Developer Program（$99/年）。`rcodesign` 可以在 Linux 上完成签名和公证（[apple-codesign](https://gregoryszorc.com/docs/apple-codesign/main/apple_codesign_getting_started.html)）。**单独的 Mach-O 文件不能 staple**，要打包成 .app、.pkg 或 .dmg。
- macOS 15 起取消了「按住 Control 点打开」的绕过方式，用户必须去「系统设置 → 隐私与安全性」里点「仍要打开」并输入密码（[AppleInsider](https://appleinsider.com/articles/24/08/06/apple-removes-control-click-option-for-skipping-gatekeeper-in-macos-sequoia)）。对小白来说，未公证的二进制在 macOS 上基本不可用。这一条与栈无关。

### 2.6 零依赖可行性

所需能力：JSON、HTTP 服务、嵌入静态文件、带超时的子进程与进程树终止、HMAC-SHA1、base64、UTF-16LE。

| 栈 | 结论 |
|---|---|
| Bun | 全部内置（`Bun.serve`/`node:http`、`node:crypto`、`Buffer`、`--asset`）。终止进程树要靠 `taskkill /T` 或通过 FFI 用 Job Object。 |
| Go | 全部在标准库里：`net/http`、`encoding/json`、`embed`、`crypto/hmac`+`crypto/sha1`、`encoding/base64`、`unicode/utf16`、`os/exec`（`Cancel`/`WaitDelay`，[exec.go](https://go.dev/src/os/exec/exec.go?m=text)）。进程树要用 Job Object（x/sys 提供了 `CreateJobObject`/`AssignProcessToJobObject`）。 |
| .NET | 全部在 BCL 里（`System.Text.Json` 源生成器、`HttpListener`、`HMACSHA1`、`Convert`、`Encoding.Unicode`、`Process.Kill(entireProcessTree:true)`）。 |
| Rust | 标准库没有 HTTP、JSON、SHA1/HMAC、base64，进程也没有超时等待。要么引入 crate，要么手写；手写 HTTP 解析器本身就是安全风险。 |
| Tauri | 依赖树很大（具体数量 **UNVERIFIED**）。 |

### 2.7 成熟度与长期维护

| 栈 | 证据 |
|---|---|
| Bun | 2025-12 被 Anthropic 收购，承诺继续 MIT 开源、积极维护；Claude Code 就是以 Bun 可执行文件发布的（[Bun 博客](https://bun.com/blog/bun-joins-anthropic)）。这是 `--compile` 在 Windows 上最大规模的真实验证。但有一个 Claude Code 的 Windows 编译产物间歇性段错误的 issue 仍未关闭（[#42099](https://github.com/oven-sh/bun/issues/42099)）。带 single-file-executable 标签的未关 issue 有 38 个（2026-12-10 用 gh 查询）。有用户抱怨 Bun 不严格遵守 semver（[#27664](https://github.com/oven-sh/bun/issues/27664)）。 |
| Deno | 运行时只维护到 2027-10（[Deno 博客](https://deno.com/blog/cloudflare)；[The Register](https://www.theregister.com/devops/2026/10/16/nodejs-creator-ditches-deno-to-work-on-open-source-cloudflare-workers/5303662)）。 |
| Node SEA | 稳定性级别 1.1「活跃开发」；`--build-sea` 从 25.5 才有（[文档](https://nodejs.org/api/single-executable-applications.html)）。 |
| Go | 有 Go 1 兼容性承诺；1.21 起最低支持 Win10（[Go wiki](https://go.googlesource.com/wiki/+show/397c9ce48c766dc9bf690c64128bb2f072e83c0c/MinimumRequirements.md)）。 |
| Rust | 1.78 起 Tier 1 最低支持 Win10（[Rust blog](https://blog.rust-lang.org/2024/02/26/Windows-7/)）。 |
| .NET 10 | LTS 版本，支持到 2028-11-14（[支持策略](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)）。 |
| Bun 最低系统 | Windows 10 1809（[安装文档](https://bun.com/docs/installation)）。 |

### 2.8 与 JS 前端的契合度，以及 AI 维护

- Bun、Node、Deno 能和网页直接共用契约代码（同一个 `.mjs`）。其他栈要靠共享的 JSON Schema，再加上现有 78 个黑盒测试守住契约；这些测试通过子进程调用 CLI，与实现语言无关。
- AI 写各语言的水平：**证据互相矛盾，不能作为决策依据。** Claw-SWE-Bench 中 Rust 最好、Go 最差（[arXiv 2606.12344](https://arxiv.org/pdf/2606.12344)）；LoLBench 中各语言普遍都低，TypeScript 一个都没解出（[arXiv 2609.37143](https://arxiv.org/pdf/2609.37143)）。**判断（UNVERIFIED）**：编译型语言有类型检查，agent 写错 FFI 签名时会在编译期暴露；JS FFI 写错只会在运行时静默出错（#44906 就是一例）。

### 2.9 安全

- 本机 HTTP 服务：只绑定 127.0.0.1，校验 `Host` 白名单（防 DNS rebinding），校验 `Origin`（防跨站请求），并要求令牌（防本机其他进程伪造请求头）。三项缺一不可（[MCP 规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)；[MCP Go SDK PR #760](https://github.com/modelcontextprotocol/go-sdk/pull/760)）。所有路由都要做这些校验，不只是 API 路由。这一条与栈无关。
- Chrome 142 起，公网网页访问 localhost 要用户授权（[Chrome LNA](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)）。这是额外的一层防护，但不能替代上面三项。
- **Bun 特有：设置 `BUN_BE_BUN=1` 后，编译产物就变成完整的 bun CLI**（[文档](https://bun.com/docs/compiler/executables)）。签名之后，我们的 exe 就成了一个带我们签名、能执行任意 JS 的宿主。推断：如果攻击者滥用它，我们的证书信誉可能受损（微软提醒「不要签名有潜在不良行为的文件，否则证书会累积负面信誉」，[MS Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)）。用 `--trim` 或 `bun compile` 可以去掉这个能力，但这两个选项是实验性的。编译产物默认会加载当前目录的 `.env` 和 `bunfig.toml`；本项目构建脚本已经关闭了这两项。
- 内存安全：Go、Rust（安全子集）、C# 在语言层面是内存安全的，FFI 边界有编译期类型。JS 本身是内存安全的，但 `bun:ffi` 直接操作裸指针。
- 供应链：Go 有 sum.golang.org 校验和数据库，Rust 走 crates.io。Bun 和 .NET 只依赖厂商工具链本身。

---

## 3. 决定选择的 5 个事实

1. **签名与栈无关，而且是 SmartScreen 和 SAC 唯一可靠的解法。** 未签名的程序在 Win11 SAC 下会被直接拦截，没有放行入口。不管选哪个栈，都要先解决签名身份（Artifact Signing 的资格限制、SignPath 要求的 LICENSE、Certum）。
2. **Deno 2027-10 停止开发**，直接淘汰。
3. **`bun:ffi` 官方不建议用于生产**，而且有未修的「整数参数变成 0」类 bug。本产品会用管理员权限改 sshd 文件的 ACL，Win32 调用一旦静默出错，后果就是安全漏洞或者把自己锁在外面。
4. **体积相差 40 倍以上**：小白要下载这个文件，askpass 每次要重新拉起它，Defender 也要扫描它。
5. **跨平台构建**：Go 在本机就能产出三个平台的产物，在 macOS 上也不需要 JIT entitlements。.NET AOT 和 Rust 必须用 CI 的 macOS runner。

---

## 4. 推荐

**Go（标准库为主，Win32 用 `syscall` 或 `golang.org/x/sys/windows`）+ `embed` 内嵌网页 + 共享 JSON Schema 契约。**

理由：
- 零依赖要求只靠标准库就能满足；HTTP 服务器是标准库里久经考验的实现，不需要手写。
- Win32 调用有编译期类型。x/sys/windows 由 Go 团队维护，大部分签名是生成的。
- 产物约 2 MB 级，askpass 重启开销和下载成本最低。
- 在这台 Windows 开发机上就能交叉编译出 linux 和 darwin 产物，macOS 不需要 JIT entitlements。
- 不存在 `BUN_BE_BUN` 这类「签名 exe 变成通用脚本宿主」的问题。

主要代价和风险：
- Go 二进制被 Defender ML 误报的公开记录最多，连 Go 官方 FAQ 都承认。签名后还剩多少误报，需要实验 E1 验证。
- 前端契约不能直接 import，要靠 JSON Schema 加黑盒测试来守。
- 嵌入 Win11 `consoleAllocationPolicy` 清单需要 `.syso`。不过因为要支持 Win10，本来就用 GUI 子系统，这一项不关键。

**第二选择：.NET 10 NativeAOT。** Win32 覆盖最好（托管 ACL/SDDL API、`Process.Kill(true)`、原生 manifest），是 LTS 版本，产物也小。代价是不能跨 OS 编译（必须用 CI 的 macOS 和 Linux runner），也有 AOT 误报记录（#33745、#110541）。

### 翻转条件（任一成立就改判）

| 条件 | 改判为 |
|---|---|
| 实验 E1 显示：签名后的 Go 产物在 Win10/Win11 上仍被 Defender 报毒，而签名后的 Bun 或 .NET 产物不被报 | 改用不被报毒的那个栈 |
| Bun 去掉 `bun:ffi` 的实验标签（或 #44906 这类 bug 已修，并有 Windows 回归测试），E3 证明本项目的调用全部正确，E2 证明 84 MB 产物在 askpass 路径上没有明显延迟，`--trim` 也转为稳定版 | 保留 Bun（同语言共享前端代码是它真实的优势） |
| Win32 需求扩大到 x/sys 覆盖不了的范围（例如 COM、WMI、复杂的服务配置） | .NET 10 AOT |
| macOS 版必须做成带窗口的 .app，不再用「本地服务 + 系统浏览器」 | 重新评估 Tauri 或 Wails |
| 决定走 Microsoft Store（MSIX）分发 | 签名问题消失，栈的选择回到第 2.4–2.6 节，Go 和 .NET 并列 |

---

## 5. 待做实验（用来解决剩下的未知）

| 编号 | 实验 | 判定标准 |
|---|---|---|
| E1 | **Win10 22H2 真机**（Defender 实时防护和云保护开启）和 **Win11 开启 SAC 的机器**上，用 Bun、Go、.NET AOT、Rust 各做一个「HTTP 服务 + 写剪贴板」的最小程序。每个分别出未签名版和签名版，各构建 3 次（得到 3 个不同哈希），放到 GitHub Release 上，用 Edge 下载（带 MOTW 标记）后双击运行。同时把文件提交给 VirusTotal。 | 记录 SmartScreen 是否弹窗、Defender 报毒名、SAC 事件 3077、VirusTotal 报毒引擎数。按栈和签名状态汇总成表。 |
| E2 | askpass 路径延迟：用 hyperfine 测 `exe --askpass "Password:"`，分冷启动（重启后第一次）和热启动，分别在 Defender 开和关两种情况下测，比较 84 MB 的 Bun 产物和 2 MB 的 Go 产物。 | p95 低于 300 ms（阈值是判断，可调） |
| E3 | `bun:ffi` 的 u32 问题：在编译后的 exe 里调用 `SetLastError(0xFFFFFFFF)`，再调用 `GetLastError()`；再调用 `NetUserGetLocalGroups` 并传 `prefmaxlen=0xFFFFFFFF`，看返回码。 | 返回值必须是 `0xFFFFFFFF`；否则 `win32-ffi.mjs:303` 有 bug |
| E4 | 各栈的 GUI 子系统产物分别用四种方式运行：管道、重定向到文件、cmd/PowerShell/Windows Terminal 直接运行、双击。同时检查拉起 `ssh.exe` 时会不会闪黑窗。 | 管道能拿到完整 JSON，退出码正确，不闪窗 |
| E5 | Win11 24H2 加 `consoleAllocationPolicy=detached` 清单的 CONSOLE 子系统 exe，与 Win10 对照。 | 确认 Win10 双击会弹窗。如果弹，就维持 GUI 子系统方案 |
| E6 | macOS：分别用未签名、ad-hoc 签名、Developer ID 签名并公证的产物，经 Safari 下载后运行。Bun 产物再测一次不加 JIT entitlements 的情况。 | Gatekeeper 的表现；Bun 不加 entitlements 能否运行 |
| E7 | 签名身份：确认维护者能不能用 Artifact Signing（地区资格）。如果不能，比较 SignPath（要先在根目录补 LICENSE）和 Certum。 | 拿到可用的签名身份，并接进 CI |
| E8 | 对现有 exe 设置 `BUN_BE_BUN=1` 后运行 `-e "console.log(1)"`；再验证 `--trim` 是否能关掉这个能力。 | 确认攻击面是否存在、能否关闭 |
| E9 | .NET 10 AOT 发布一个包含 `HttpListener`、`ServiceController`、`FileSecurity` 的最小程序。 | 零 IL2026/IL3050 警告，记录体积 |

---

## 6. UNVERIFIED 汇总

- 84 MB 的 exe 被 Defender 实时扫描造成的启动延迟。
- #44906 在 Windows `dlopen` 路径上是否复现。
- Deno `--no-terminal` 产物的管道 stdout 行为；Node SEA 改成 GUI 子系统后的行为。
- x/sys/windows 是否导出 `GetExtendedTcpTable`、`ReplaceFile`、剪贴板函数、`NetUserGetLocalGroups`（页面被截断）。
- Go 链接器给 darwin/arm64 自动加 ad-hoc 签名的官方出处。
- Go 嵌入清单能否零依赖完成。
- .NET AOT 下 `HttpListener` 和 `ServiceController` 是否无警告、产物体积多大。
- Tauri 的依赖数量。
- 各语言的 AI 维护质量（基准互相矛盾）。
- `--compile` 产物在 Defender 下的误报率：没有找到上游报告，也没有反证。
