# 2026-12-09 跨平台可行性实测（一次性脚本）

结论与待验证项见 #7。这些是验证用的一次性代码，不是正式实现。

| 目录 | 验证什么 | 怎么跑 |
|---|---|---|
| `packaging/` | Bun / Node SEA 单文件、双击是否弹黑窗 | `bun build --compile --target=bun-windows-x64 --windows-hide-console app.mjs --outfile out/app.exe`；`node pe.mjs out/app.exe` 看子系统 |
| `askpass/` | Windows OpenSSH 能否把密码交给网页 | 写一个调用 `node helper.mjs %*` 的 `.cmd`，设 `SSH_ASKPASS` 与 `SSH_ASKPASS_REQUIRE=force`，用不存在的用户连本机 sshd |
| `clipboard/` | 浏览器复制按钮写了哪些剪贴板格式；`bun:ffi` 能否写防死锁标志 | `clip.mjs <页面URL>`（需 playwright-core，可用 `PLAYWRIGHT_NODE_MODULES` 指定）；`bun build --compile ffi-clip.mjs` 后运行，再跑 `vals.ps1` |
| `ui-prototype/` | 给小白用的界面三方案 | 双击 `ssh-easy-link-prototype.html`，底部切换条切方案和画面 |

`bun build` 产物约 80MB，没有提交。
