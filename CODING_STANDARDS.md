# Coding Standards（代码审查准则）

本文件仅收录静态护栏 `ssh-easy-link/scripts/guardrails.mjs`（`R1–R8`）无法通过机械语法检查替代的 3 条语义审查准则，供代码审查阶段逐条核对 diff。可机械判定的规则一律写进 `guardrails.mjs`，不写入本文件。

## 1. 生成脚本与命令的测试必须提取生产输出实跑

- 当后端或前端生成外部解释器执行的脚本或命令行（如 `/api/pair/bootstrap` 引导脚本、`cmd.exe /d /s /k` 终端命令、远端 `-EncodedCommand` 载荷）时，测试必须从生产函数或 HTTP 接口响应中直接提取真实字符串，交给目标解释器（`powershell.exe`、`sh`、`cmd.exe`）实跑并断言输出。
- 严禁在测试文件里手抄一份脚本副本自证，也严禁仅用静态语法树解析（如 PowerShell `Parser::ParseInput`，其命令模式不会拦截运行时的 `Where-Object` 粘连操作符错误或数组未解包问题）代替运行时执行。

## 2. 操作系统边界变更必须验证真实系统调用行为

- `SSH_EASY_LINK_FAKE_*` 测试桩仅用于加速状态矩阵与端到端界面回归，不能证明底层 Win32 / POSIX 调用正确。
- 任何新增或修改桌面与系统边界（浏览器唤起、独立控制台终端、资源管理器目录、Win32 剪贴板格式、UAC / `pkexec` 提权、OpenSSH 子进程标准句柄）的改动，审查时必须核对：
  1. 是否存在显式清空对应 `FAKE_*` 环境变量的真实系统边界测试；
  2. Windows 独立控制台子进程是否避免经 `os/exec` 注入 `STARTF_USESTDHANDLES=NUL`，测试态是否通过 `SW_HIDE` 及显式 PID 回收做到零桌面弹窗残留；
  3. 失败分支在向前端返回错误时是否保留了脱敏后的系统数值错误码（`syscall.Errno`），而非吞掉错误原因。

## 3. 界面预览与交互就绪态必须服从单一真源派生

- 网页界面中的动态示例、核对芯片、状态角标与主操作按钮禁用条件，必须由纯函数（如 `derivePairForm`、`deriveRemoteOutputPreview`）从「本机实时身份 + 当前表单草稿 + 探测状态」单一真源一次性派生。
- 严禁在视图组件内硬编码平行示例常量或用分散的 `useEffect` 双向同步派生状态。
