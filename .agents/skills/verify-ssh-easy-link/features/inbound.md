# 别人连我

在本机查看连接命令，检查 SSH 服务，决定哪些电脑可以连入或免密登录。

## Sub-features

- `inbound-address` 选择本机地址并复制连接命令。
- `inbound-check` 检查本机并从失败项进入修复。
- `inbound-service` 打开和关闭 SSH 服务。
- `inbound-autostart` 修改开机自动启动。
- `inbound-lockout` 无授权钥匙时阻止关闭密码登录。
- `inbound-password` 取消管理员确认后重试关闭密码登录。
- `inbound-peers` 限制或重置来源地址。
- `inbound-port` 修改端口并更新连接命令。
- `inbound-paste` 粘贴公钥授权。
- `inbound-file` 从公钥文件授权。
- `inbound-revoke` 取消删除后按指纹撤销授权。
- `inbound-elevation` 核对提权次数和取消后的文件状态。
- `inbound-acl` 核对授权文件内容和权限。
- `inbound-mac` 从 Mac 系统设置返回后刷新状态。

## How to get to it (user POV)

1. 在 **主导航** 点 **别人连我**。链接带 `aria-current="page"`，一级标题是 **别人连我**。
2. 服务未开启时点 **打开 SSH 服务**。开启后可查看连接命令、授权列表、**安全** 和 **高级**。Mac 从系统设置管理远程登录。
3. 终端管理本机用 `accept` 命令。见 [CLI](./cli.md)。

## Driving it with Playwright and node:test

Preconditions:

- 按 [SKILL.md](../SKILL.md) 准备 Windows 构建环境、系统 OpenSSH 和 Chromium 无头浏览器。
- 权限测试需要支持 Windows 文件权限的临时目录和 `icacls`。
- Playwright 用例用 `app.openInbound(page)` 进入页面。每例独立准备数据，默认服务已开启，有两把钥匙。只在测试实例确认变更。

```powershell
npm.cmd --prefix ssh-easy-link run test:e2e -- --trace off inbound.spec.mjs security.spec.mjs keys.spec.mjs
node --test --test-concurrency=1 ssh-easy-link/tests/m4/accept-cli.test.mjs ssh-easy-link/tests/m4/elevation.test.mjs ssh-easy-link/tests/m4/keys-acl.test.mjs
```

以下操作对应第一条命令的三个文件。用 `page.getByRole('dialog')` 定位确认框。写入前核对 `.plan li` 和 **需要管理员权限。**，确认前应有零次 `apply:true`。

**inbound.spec.mjs**

- `inbound-address`：在 `getByRole('combobox', { name: '选择本机地址' })` 核对推荐地址排在虚拟网卡前。选第二项，命令同步变化。点 **复制**，按钮变 **已复制**，模拟剪贴板收到同一命令。
- `inbound-check`：预设防火墙规则缺失。点 **检查本机**，`.checks li` 显示服务、端口、防火墙和钥匙文件权限四项。点失败项的 **修复防火墙规则**，核对来源计划。点 **取消** 再点 **收起**，检查列表消失，来源未写入。
- `inbound-service`：从已安装但停用的服务开始。点 **打开 SSH 服务** 再点 **打开**，总开关选中，授权列表出现。点 `getByRole('switch', { name: /允许别(人|的电脑)连本机/ })`，焦点应在 **取消**。点 **关闭**，页面显示 **SSH 服务未开启**。
- `inbound-mac`：用 Mac 数据确认页面没有开关。点 **打开「系统设置 → 共享」**。模拟开启远程登录并让页面重新获得焦点，状态应从 **未开启** 变 **已开启**，连接命令出现。

**security.spec.mjs**

- `inbound-autostart`：点已选中的 **开机自动启动** 开关。点 **取消** 后仍选中。再点开关并确认 **关闭**，开关取消选中。
- `inbound-lockout`：清空测试钥匙列表，保持密码登录开启。点 **允许密码登录**，显示 **还不能关闭密码登录**，页脚只有 **知道了**。点后开关仍选中。第二条命令里 `accept-cli.test.mjs` 的预览与执行都返回 `NO_AUTHORIZED_KEYS`。
- `inbound-password`：保留两把钥匙。点 **允许密码登录** 再点 **关闭**。模拟取消管理员确认，`.banner.bad` 提示未改动，开关仍选中。点 **复制问题详情**，报告应有 `SchemaVersion=2`。解除取消模拟后重试，开关关闭。
- `inbound-peers`：在 **允许哪些电脑连** 行点 **修改**，选 **仅允许以下 IP**。在 `getByLabel('允许的 IP（逗号分隔）')` 填非法地址，**保存** 禁用。填两条有效测试地址并保存，该行显示两条地址。改回 **同网络任何电脑** 并保存，核对行内文字。
- `inbound-port`：在 **端口** 行点 **修改**。在 `getByLabel('新端口')` 填 `70000`，**保存并重启** 禁用。改填 `2222` 并保存。状态和端口行显示 `2222`，命令含 `-p 2222`。

**keys.spec.mjs**

- `inbound-paste`：点 **添加钥匙**。在 `getByLabel('对方发来的公钥（一整行）')` 填无效文本，**添加** 禁用。改填 `SAMPLE_NEW_PUBKEY`，核对备份和修权限计划。点 **添加**，列表从两把变三把并显示新备注。
- `inbound-file`：点 **添加钥匙**。先 `page.waitForEvent('filechooser')`，再点 **从文件选择…**。选含 `SAMPLE_FILE_PUBKEY` 的测试 `.pub` 文件，输入框回填一整行。点 **添加**，列表显示三把钥匙和文件里的备注。
- `inbound-revoke`：点名称为 `删除 ${KEY_PAIR.comment} 的钥匙` 的按钮。默认聚焦 **取消**，取消后两把都保留。重开并点 **删除**，只按目标指纹提交一次删除，列表只剩手动添加的钥匙。

第二条命令独立核对沙箱副作用。

- `inbound-elevation`：`elevation.test.mjs` 核对密码登录预览不提权，执行只调用一次模拟提权程序。读回 `GET /api/local` 应有 `passwordLogin=false`。模拟取消改端口和停服后，配置与状态文件字节、备份列表均不变。
- `inbound-acl`：`keys-acl.test.mjs` 核对增删预览有 `State=PLAN` 和 `Executed=false`。添加两把钥匙后读回两个指纹。删除第一把后文件只留第二把。两次 `icacls` 检查访问控制列表，都只有 SYSTEM 和 Administrators 完全控制。

## Gotchas

- Playwright 用测试构建和模拟接口。空实例缺双网卡、钥匙或失败项时，不能据此判定相应流程通过。
- 不要清空真实授权文件。沙箱文件权限可以实测。
- 真实管理员弹窗、服务启停、防火墙生效、远端撤权后拒绝登录、Mac 系统设置都要真机验证。
- 网页排序不能证明本机路由选择。`npm.cmd --prefix ssh-easy-link run test:go` 里的 `TestClassifyNICAddrsWithRouteAndWorstCaseBootstrapBudget` 用构造数据验证出站物理地址排首位且 `preferred=true`。
- 只留脱敏结果。不要附原始剪贴板或浏览器 trace 文件。
