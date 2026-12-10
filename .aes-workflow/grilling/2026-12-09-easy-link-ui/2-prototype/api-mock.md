<!-- 确认版 v3.3 · 锁定 | 用户确认 2026-12-10T03:27+08:00
     执行 Agent 改的是产品，不是这份对照物。
     用户意见：同步 v3.3 列表实时快速检测、并行双卡配对探测/取消、重新配对、多网卡本机地址、零钥匙拦截与脱敏示例数据
     状态：confirmed -->
# 接口报文对: 网页 ↔ 本地引擎

**确认版·锁定（v3.3）。** 执行 Agent 改的是产品，不是这份报文。

只监听 `127.0.0.1`。每个请求带请求头 `X-Token: <一次性令牌>`，令牌只出现在启动时打开的 URL 片段 `#t=` 里，页面读出后从地址栏抹掉。
所有「做事」的接口都返回与 CLI `--json` 相同的 `Report`（SchemaVersion=2）。网页不另造一套结果格式。

## 1. 令牌错误 / 断连（所有接口通用）

```http
GET /api/hosts            （无 X-Token 或令牌不对）
→ 403
{"error":{"code":"BAD_TOKEN","message":"令牌无效。"}}
```

当 `fetch` 网络断连或收到 `403 BAD_TOKEN` 时，页面切到 `S1`（「本机服务已退出，重新双击程序即可」）。

## 2. 已连电脑列表与打开时自动快速检查

```http
GET /api/hosts
→ 200
{"hosts":[
  {"alias":"win-192-168-1-220","ip":"192.168.1.220","port":22,"user":"Administrator","os":"windows","managed":true,
   "lastTest":{"time":"2026-12-09T14:02:11+08:00","success":true}},
  {"alias":"办公室电脑","ip":"192.168.1.31","port":22,"user":"admin","os":"windows","managed":true,
   "lastTest":{"time":"2026-12-09T09:40:03+08:00","success":false,"firstFail":{"Stage":"TCP","Detail":"192.168.1.31:22 连接超时。"}}},
  {"alias":"设计部三楼渲染主机-mac-studio","ip":"192.168.1.77","port":22,"user":"design","os":"macos","managed":true,
   "lastTest":{"time":"2026-12-09T14:00:00+08:00","success":false,"firstFail":{"Stage":"公钥认证","Detail":"对方电脑不认这台电脑的钥匙了。"}}},
  {"alias":"build-server","ip":"192.168.1.50","port":2222,"user":"ci","os":null,"managed":false,"lastTest":null}
]}
```

空列表：`{"hosts":[]}`。列出 `~/.ssh/config` 里全部具体 `Host`（不含 `*`、通配符、`!` 否定）；`managed:false` 为手写条目，`os` 未知为 `null`。

**打开列表页自动并发检查（新增）：**

```http
POST /api/hosts/quick-check
{}
→ 200
{"results":[
  {"alias":"win-192-168-1-220","mode":"pubkey","state":"ok"},
  {"alias":"办公室电脑","mode":"pubkey","state":"unreachable","why":"连不上：可能关机或换了 IP"},
  {"alias":"设计部三楼渲染主机-mac-studio","mode":"pubkey","state":"auth_failed","why":"对方不认钥匙了"},
  {"alias":"build-server","mode":"tcp","state":"port_open"}
]}
```

- `mode:"pubkey"`（受管主机）：并发执行 TCP 探活 + 严格 `known_hosts` 校验 + `ssh -o BatchMode=yes -o ConnectTimeout=3`（禁用 ProxyJump），`state` 闭集：`ok` / `unreachable` / `hostkey_changed` / `auth_failed`。
- `mode:"tcp"`（手写原有配置）：仅做 TCP 端口探活（3 秒超时），不触发口令或 ProxyJump，`state` 闭集：`port_open` / `unreachable`。

## 3. 完整测试一台

```http
POST /api/hosts/办公室电脑/test        （路径段 URL 编码）
→ 200   与 `ssh-easy-link connect test --alias 办公室电脑 --json` 逐字段相同
{"SchemaVersion":2,"Version":"3.0.0","Role":"connect","Action":"test","Executed":true,"Success":false,
 "Rows":[{"Stage":"ssh -G","State":"PASS","Detail":"…"},
         {"Stage":"TCP","State":"FAIL","Detail":"192.168.1.31:22 连接超时。","Remedy":"确认对方电脑开机、IP 没变。"}],"Meta":{}}
```

别名不存在：`404 {"error":{"code":"NO_SUCH_HOST","message":"没有这个别名。"}}`

## 4. 写剪贴板与获取引导命令

```http
GET /api/pair/bootstrap?os=windows&port=22
→ 200
{"kind":"command","shell":"windows","text":"powershell -nop -ep Bypass -c \"…\"","length":1976}
```

- `os=macos` 时返回 `{"kind":"manual","shell":"macos"}`。
- Windows 命令使用 `(gip|? IPv4DefaultGateway)`（无网关回退 `gip`）与 `[Environment]::UserName` 同步输出局域网 IPv4 和账号名，总长严格 `< 2000` 字符且不含 `$`/`%`/`` ` ``/内嵌 `"`。

```http
POST /api/clipboard
{"text":"ssh 办公室电脑","purpose":"final"}
→ 200 {"ok":true}
```

`purpose` 闭集：`bootstrap`（带 `CanIncludeInClipboardHistory=0`、`CanUploadToCloudClipboard=0`）/ `final`（带 `ExcludeClipboardContentFromMonitorProcessing`）。
`bootstrap` 时请求体传 `{"purpose":"bootstrap","os":"windows","port":22}`，不含 `text`，由引擎自己填入引导命令；页面不能写任意文本进「引导」格式。
写失败：`200 {"ok":false,"message":"剪贴板被其他程序占用。"}`——页面退回让用户手动选中命令复制。

## 5. 配对工作台：填地址后自动探测与轮询就绪

用户在右/左卡填完 IP（或 `IP:端口`）后触发探测；未就绪时每 1.5 秒轮询同一接口，就绪后自动收起对方电脑准备卡片（`P2`）：

```http
GET /api/pair/ready?ip=192.168.1.220&port=22
```

| 结局 | 报文 |
| --- | --- |
| 尚未就绪 | `200 {"ready":false,"reason":"PORT_CLOSED"}`（`reason` 闭集：`PORT_CLOSED` / `NOT_SSH` / `PASSWORD_DISABLED`） |
| 已就绪 | `200 {"ready":true,"detectedOs":"windows","hostKey":{"fingerprint":"SHA256:q3Vb…1kU"}}` |
| 非法地址/本机 IP | `400 {"error":{"code":"INVALID_FIELD","fields":{"ip":"这是本机地址，请填对方电脑的。"}}}` |

`detectedOs` 与用户所选系统不同时，页面自动纠正。

## 6. 配对提交、取消与重新配对

```http
POST /api/pair/link
{"ip":"192.168.1.220","port":22,"user":"Administrator","alias":"win-192-168-1-220","os":"windows",
 "fingerprint":"SHA256:q3Vb…1kU","password":"<用户输入>"}
```

- `fingerprint` 可省略（用户未等轮询直接点「开始连接」时，引擎先测 TCP 连通——不通则立刻返回 `PORT_CLOSED` 且明确不触发 askpass/不发送密码；连通则 `ssh-keyscan` 首次信任 TOFU 后再继续）。

| 结局 | 报文 |
| --- | --- |
| 成功 | `200` Report，`"Action":"link","Executed":true,"Success":true`，Rows 含 `whoami`/`hostname`/`恢复密码登录` 均 PASS；`Meta.alias`、`Meta.clipboard:"written"` |
| 端口不通（未发密码） | `200` Report，`Success:false`，第一个 FAIL 行 `{"Stage":"TCP","State":"FAIL","Detail":"连不上 192.168.1.220:22（密码未发送）。"}`；`Meta.retry:"bootstrap"` |
| 密码错 | `200` Report，`Success:false`，第一个 FAIL 行 `{"Stage":"密码认证","State":"FAIL","Detail":"密码不对，或者账号不存在。"}`；`Meta.retry:"password"` |
| 其他 FAIL | `200` Report，`Success:false`，第一个 FAIL 行即页面红框内容；`Meta.retry:"all"`；`Meta.rolledBack:true` |
| 已有配对进行中 | `409 {"error":{"code":"BUSY","message":"上一次配对还没结束。"}}` |
| 意外错误 | `500 {"error":{"code":"INTERNAL","message":"…","report":<截至出错时的 Report>}}` |

**取消进行中的配对（`P5`「取消」按钮）：**

```http
POST /api/pair/cancel
{}
→ 200 {"cancelled":true}
```

**免密失效后重新配对（`O14`）：**

```http
POST /api/hosts/设计部三楼渲染主机-mac-studio/repair
{"password":"<用户输入>","apply":false}   // 先出计划（不传密码）；点开始时带 password + apply:true
→ 200 Report（同 link 形态，不改 alias/host，仅重放公钥、修权限、免密复测、关回临时密码登录）
```

## 7. 改动类接口的统一形态：先计划，再执行（G1）

所有改文件、服务、防火墙的接口都收 `"apply": false | true`，与 CLI 有无 `--apply` 一一对应。

```http
POST /api/hosts/win-192-168-1-220/rename
{"newAlias":"办公室电脑","apply":false}
→ 200 Report
{"SchemaVersion":2,"Action":"rename","Executed":false,"Success":true,
 "Rows":[{"Stage":"变更计划","State":"PLAN","Detail":"~/.ssh/config：受管区块 win-192-168-1-220 改名为 办公室电脑"},
         {"Stage":"变更计划","State":"PLAN","Detail":"改之前备份 ~/.ssh/config"}],
 "Meta":{"needsAdmin":false}}
```

确认框逐行显示 `State=PLAN` 的 `Detail`；`Meta.needsAdmin=true` 时显示盾牌提示。用户点确定后，同一请求体带 `"apply":true` 再发一次：

```http
POST /api/hosts/win-192-168-1-220/rename
{"newAlias":"办公室电脑","apply":true}
→ 200 Report  "Executed":true,"Success":true,"Backup":"<备份清单路径>"
```

字段错误（`newAlias` 重名、非法字符）在 `apply:false` 阶段即返回 `400 INVALID_FIELD`。

## 8. 改动类接口清单（网页 ↔ CLI 一一对应）

| 接口 | 请求体（除 `apply`） | 对应 CLI（新增标 ★） | 需要管理员 |
| --- | --- | --- | --- |
| `POST /api/hosts/{alias}/rename` | `newAlias` | ★ `connect rename --alias A --new-alias B` | 否 |
| `POST /api/hosts/{alias}/edit` | `ip?` `port?` `user?` `fingerprint?` | ★ `connect edit --alias A [--host] [--port] [--user] [--fingerprint]` | 否 |
| `POST /api/hosts/{alias}/retrust` | `fingerprint`（用户在框里看到的新指纹） | ★ `connect retrust --alias A --fingerprint F` | 否 |
| `POST /api/hosts/{alias}/repair` | `password`（仅 `apply:true`） | ★ `connect repair --alias A`（CLI 走原 AC-7 控制台输密码） | 否 |
| `POST /api/hosts/{alias}/remove` | `revokeRemote: bool` | ★ `connect remove --alias A [--revoke-remote]` | 否 |
| `POST /api/hosts/{alias}/adopt` | — | ★ `connect adopt --alias A` | 否 |
| `POST /api/pair/link` | 见第 6 节 | `connect link`（不变） | 否 |
| `POST /api/local/service` | `enabled: bool` | `accept serve`（开）/ ★ `accept stop`（关） | 是 |
| `POST /api/local/autostart` | `enabled: bool` | ★ `accept autostart --enabled true\|false` | 是 |
| `POST /api/local/password-login` | `enabled: bool` | ★ `accept password-login --enabled true\|false`（零钥匙拦截返回 FAIL） | 是 |
| `POST /api/local/peers` | `peers: ["192.168.1.27"]` 或 `[]`（= 任何电脑） | ★ `accept firewall [--peer-ip a,b]` | 是 |
| `POST /api/local/port` | `port` | ★ `accept port --port N` | 是 |
| `POST /api/local/keys` | `publicKey`（一整行） | `accept setup --public-key-file`（复用） | 是 |
| `DELETE /api/local/keys/{fingerprint}` | — | ★ `accept revoke --fingerprint F` | 是 |
| `POST /api/backups/{id}/restore` | — | `restore --manifest`（不变） | 视备份内容 |

只读接口：`GET /api/hosts`、`POST /api/hosts/quick-check`、`POST /api/hosts/{alias}/test`、`GET /api/pair/bootstrap`、`GET /api/pair/ready`、`GET /api/local`、`POST /api/local/check`（= `accept check`）、`GET /api/backups`、`GET /api/me/key`（`{"name":"id_ed25519","publicKey":"ssh-ed25519 AAAA… xiaoming@DESKTOP-HOME"}`）。

需要管理员时，引擎以提权方式启动自身一次：`ssh-easy-link accept <action> … --apply --json`，读回它的 Report 原样返回。用户在系统提权框点「否」：

```http
→ 200 Report  "Executed":false,"Success":false,
  "Rows":[{"Stage":"提权","State":"FAIL","Detail":"你取消了管理员确认，什么都没有改。"}]
```

## 9. 本机状态（含多网卡地址）

```http
GET /api/local
→ 200
{"platform":"windows","computer":"DESKTOP-HOME","user":"xiaoming",
 "ips":[{"addr":"192.168.1.27","label":"局域网 · 推荐","preferred":true},
        {"addr":"10.8.0.14","label":"VPN / 虚拟网卡","preferred":false}],
 "service":{"installed":true,"running":true,"autostart":true,"port":22},
 "passwordLogin":true,
 "peers":[],
 "keys":[{"comment":"xiaoming@LAPTOP-2","source":"pair","added":"2026-12-08","fingerprint":"SHA256:Xb2…9QwM","file":"administrators_authorized_keys"},
         {"comment":"ci@build-server","source":"manual","added":"2026-11-20","fingerprint":"SHA256:p0L…hT1c","file":"administrators_authorized_keys"}]}
```

macOS：`"platform":"macos","service":{"installed":true,"running":false,"managedBy":"system-settings"}`。`peers: []` 表示任何电脑。当 `keys.length === 0` 且请求 `password-login {enabled:false}` 时返回 `200` Report `Success:false`（`Meta.reason:"NO_AUTHORIZED_KEYS"`），对应界面 `I3b`。

## 10. 备份列表

```http
GET /api/backups
→ 200 {"backups":[
  {"id":"20261209-140102","time":"2026-12-09T14:01:02+08:00","what":"配对「win-192-168-1-220」","format":2,
   "files":["~/.ssh/config","~/.ssh/known_hosts"],"restorable":true},
  {"id":"20261130-180511","time":"2026-11-30T18:05:11+08:00","what":null,"format":1,"files":["sshd_config"],"restorable":false}]}
```

## 已锁定的约定

- 密码字段只出现在 `/api/pair/link` 与 `/api/hosts/{alias}/repair`（`apply:true`）请求体里；任何响应、Report、日志、备份都不含它。
- 页面能请求写入的剪贴板文本只有 `final` 一类；`bootstrap` 文本由引擎自填。
- 「做事」接口的结果一律是 SchemaVersion=2 Report，与 CLI `--json` 逐字段相同；「复制问题详情」复制的就是它。
- 改动类接口一律两段：`apply:false` 出计划（`Executed=false`），`apply:true` 才执行；网页不存在「一步直接改」的接口。
- 计划为每步一行 `State=PLAN`。SchemaVersion 仍为 2，但只读 `Rows[0]` 的旧调用方会看不全计划——在 CLI 重写时于 `SKILL.md` 写明。
- 业务失败用 `200 + Success:false`；4xx 只给用法错（含 `INVALID_FIELD`、`NO_SUCH_HOST`、`BUSY`、`BAD_TOKEN`、`NOT_MANAGED`），5xx 只给意外错误。
- 手写条目（`managed:false`）调用 rename/edit/remove/repair 返回 `409 {"error":{"code":"NOT_MANAGED","message":"先交给本程序管理。"}}`。
- `link`、`edit`、`retrust` 若携带指纹则引擎比对后才写 `known_hosts`，防止确认与写入之间被换机。
- 网页上的每个改动都有对应的 CLI 命令（第 8 节），AI 不需要网页也能做完全部管理。
