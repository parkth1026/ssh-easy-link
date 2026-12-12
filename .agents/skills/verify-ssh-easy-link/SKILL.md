---
name: verify-ssh-easy-link
description: "驱动并验证 ssh-easy-link 单文件程序（本地回环网页界面、--json CLI 与 Windows 桌面唤起边界）。在修改引擎、配对工作台、本机被连管理、备份恢复或系统调用边界后，用于按真实用户路径采集可审计证据。"
---

# Verify ssh-easy-link

本技能提供在开发机上安全、无弹窗干扰、零敏感信息泄漏地启动与驱动 `ssh-easy-link` 的标准验证流程。

## Launch

### 1. 隔离沙箱验证（默认，绝不触碰本机真实 `~/.ssh` 或驻留试用进程）

先确保二进制最新并通过 `R1–R8` 静态护栏：

```powershell
node ssh-easy-link/scripts/build.mjs --if-needed
```

在独立临时目录启动回环网页服务（显式置 `SSH_EASY_LINK_NO_BROWSER=1` 与 `SSH_EASY_LINK_TERMINAL_HIDE=1`，防止弹窗或 `CREATE_NEW_CONSOLE` 阻塞父作业）：

```powershell
@'
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-verify-'));
const home = path.join(root, 'home');
const data = path.join(root, 'data');
fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
fs.mkdirSync(data, { recursive: true });

const env = {
  ...process.env,
  SSH_EASY_LINK_HOME: home,
  SSH_EASY_LINK_DATA: data,
  SSH_EASY_LINK_NO_BROWSER: '1',
  SSH_EASY_LINK_TERMINAL_HIDE: '1',
};
const child = spawn('ssh-easy-link/dist/ssh-easy-link.exe', [], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
child.stdout.setEncoding('utf8');
child.stdout.on('data', chunk => {
  const line = chunk.trim();
  if (line.startsWith('http://127.0.0.1:')) {
    console.log(JSON.stringify({ pid: child.pid, root, url: line }));
    process.exit(0);
  }
});
'@ | node --input-type=module
```

### 2. 本机真机交互试用实例（仅当用户要求打开真机网页时使用）

统一通过 `trial.mjs` 启动，自动终止旧驻留进程以防 `StartOrReuse` 静默复用旧二进制（后台守护任务加 `--hold`）：

```powershell
node ssh-easy-link/scripts/trial.mjs --hold
```

## Doctor

只读探活，确认进程存活、端口归属与一次性令牌有效。**严禁**在非沙箱实例上打印 `/api/hosts`、`/api/me` 或 `/api/local` 响应（含本机真实 IP、主机名与账号）：

```powershell
# 校验首页静态资源返回 HTTP 200 且内嵌标题「SSH 简易连接」
# 沙箱实例可带 X-Token 请求 GET /api/instance 确认返回 {"ready":true,"address":"127.0.0.1","port":...}
```

## Drive

1. **全套快测与契约套件（首选）**：
   - 日常改代码后快测（串联 Go 单测 + 静态护栏 + 跳过 60 秒等待的 M1–M5 黑盒套件，约 30 秒）：
     `npm --prefix ssh-easy-link run test:fast`
   - 发布或收尾前全量验收（含 60 秒空闲自动退出与 Playwright 无头 `chromium_headless_shell` 51 条场景）：
     `npm --prefix ssh-easy-link test && npm --prefix ssh-easy-link run test:e2e`
2. **驱动 `--json` CLI**：
   - 改动类动作必须验证两段式契约：先不带 `--apply` 断言退出码 `2`、`Executed === false` 且 `Rows` 含 `State === "PLAN"`；再带 `--apply` 断言退出码 `0` 且生成 v2 备份目录。
3. **驱动本机 `sshd` 与桌面唤起边界的硬性禁忌**：
   - 测 `askpass` 或交互口令通道连接本机 `127.0.0.1:22` 时，**必须**使用不存在的用户名（如 `sel_nonexistent_probe_user`），严禁触碰真实账号，代理严禁代输任何真实密码。
   - 测 Windows 独立控制台唤起（`POST /api/hosts/<alias>/terminal`）时，**必须**设置 `SSH_EASY_LINK_TERMINAL_HIDE=1`，严禁在 PowerShell 中对未隐藏的 `CREATE_NEW_CONSOLE` 启动器调用 `Start-Process -Wait`（Windows 11 默认终端接管标签页后会持续阻塞父作业数十分钟）。
   - 无头浏览器只用 Playwright 的 `chromium_headless_shell`（完整版 `chrome.exe --headless` 在本机静默退出）。

## Evidence

- 将验证截图、HTTP 报文摘要或 CLI 脱敏报告写入已列入 `.gitignore` 的 `artifacts/verify/` 目录。
- 所有证据必须覆盖**真实系统行为**：生成脚本必须在目标解释器（`powershell.exe` / `sh`）中提取实跑，系统唤起必须在清空对应 `SSH_EASY_LINK_FAKE_*` 环境变量的条件下至少验证一次真实系统调用。
- 落盘或展示前确认零本机真实 IP、主机名、账号或域后缀（可运行 `node ssh-easy-link/scripts/guardrails.mjs --check` 自检）。

## Cleanup

- 仅按启动时记录的 `pid` 终止本次验证拉起的沙箱进程及其子进程，并删除本次创建的 `sel-verify-*` 临时目录。
- 保留 `artifacts/verify/` 下的证据文件，清理完成后确认证据文件依然存在。
- 功能路由地图见 [`features/README.md`](features/README.md)。
