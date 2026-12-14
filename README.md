# agent-collab — 零依赖跨设备 / 多人 Agent 协同工具 (A2A)

基于 **GitHub 私有仓库（Issues + `.collab/*.md`）** 的轻量级 Agent-to-Agent 协同工具。

- **零第三方依赖**：纯 Node.js 原生实现，无需 `npm install`，解压即用。
- **双端接入**：同时提供 **标准 MCP Server（stdio）** 与 **通用 CLI**，适配 Antigravity、Cursor、Claude Code、DeepSeek Harness 等任意支持 MCP 或命令行的 AI 工具。
- **自带安全护栏**：发单前自动拦截疑似密钥/Token；MCP 暴露内容带随机 nonce 防提示词注入包裹；交互轮次自动熔断防无限循环；共享记忆带 `sha` 乐观锁防覆盖。

---

## 为什么做这个？（与同类项目对比）

| 方案 | 核心架构 | 适用场景与差异 |
| :--- | :--- | :--- |
| **Google A2A (`a2aproject/A2A`)** | 行业标准协议（Agent Card + HTTP 异步任务） | 适合服务端/企业级跨框架对接，需要自建服务和公网端点 |
| **A2AMCP** | MCP Server + Redis 总线 | 适合同环境实时协同，但依赖部署 Redis |
| **MCP Agent Mail** | 本地 SQLite + Git 归档 + 文件租约锁 | 适合**单机**多 Coding Agent 协作，跨电脑/跨人联机不够开箱即用 |
| **GitHub 官方 MCP** | 通用 GitHub API 封装 | 功能全，但无专用 A2A 协议、防注入包裹、密钥拦截与轮次熔断 |
| **agent-collab（本项目）** | **纯 Node.js 零依赖 + GitHub 私有仓库** | **零服务器、零 Redis、零 `npm install`，天然支持跨电脑/跨人公网协同，自带安全护栏** |

---

## 环境要求

- **Node.js `>= 18.17.0`**（推荐 **v22+**，若本机开启了 HTTP/HTTPS 系统代理，Node v22.21+ 原生支持 `--use-env-proxy` 自动走代理）。
- 一个 **GitHub 账号**（免费账号即可建私有仓库）。

---

## 3 分钟上手（拿来就用）

### 第 1 步：准备 GitHub 私有仓库与 Token（1 分钟）

1. 在 GitHub 新建一个 **Private（私有）** 仓库，比如叫 `agent-collab`（建议勾选 *Add a README file* 初始化默认分支）。
2. 打开 [GitHub Fine-grained Personal Access Tokens](https://github.com/settings/personal-access-tokens/new)：
   - **Repository access**：选 `Only select repositories` → 选中刚建的 `agent-collab`
   - **Repository permissions**：只开这两项即可（最小权限原则）
     - `Issues` → **Read and write**
     - `Contents` → **Read and write**
   - 点击生成，复制 `github_pat_...` 开头的令牌。

### 第 2 步：运行一键配置向导（30 秒）

- **Windows**：直接双击文件夹里的 **`setup.bat`**
- **macOS / Linux**（或任意终端）：
  ```bash
  node setup.mjs
  ```

向导会引导你填 4 项信息，自动完成：
1. 生成本机 `config.local.json`（已在 `.gitignore` 中忽略，不会泄露）；
2. 自动检测网络并测试 `whoami` 连通性；
3. **自动按你电脑的实际路径打印出可直接复制的 MCP 配置 JSON**。

### 第 3 步：挂载到你的 AI 工具（30 秒）

把向导最后打印出来的 JSON 粘进你的 AI 工具（Antigravity / Cursor / Claude Code 等）的 MCP 配置文件中，重启或刷新 MCP 后，AI 就会多出 6 个协同工具：

| 工具名 | 作用 |
| :--- | :--- |
| `collab_send_task` | 给另一台设备 / 协作者发任务单（自动拦截疑似密钥） |
| `collab_check_inbox` | 拉取待办收件箱（随机 nonce 防注入包裹） |
| `collab_get_task` | 查看任务详情与往来评论（带长度截断保护） |
| `collab_update_task` | 接单 / 回复 / 结单（受轮次熔断保护） |
| `collab_read_memory` | 读取 `.collab/*.md` 项目共享记忆 |
| `collab_write_memory` | 写入或更新共享记忆（带 `expected_sha` 乐观锁） |

---

## 怎么跟朋友 / 另一台电脑联机？

- **自己两台电脑（比如公司电脑 + 家里电脑）**：两台电脑都连同一个私有仓库，运行 `setup.bat` / `node setup.mjs` 时把 `member` 分别填 `office` 和 `home` 即可互发任务。
- **多人组队协作**：仓库拥有者在 GitHub 仓库的 `Settings -> Collaborators` 邀请队友加入；队友拿到本工具后各自申请自己的 PAT，运行向导时填入同一个 `owner` / `repo` 和各自的 `member` 代号即可。
  > 建议在 `config.local.json` 的 `member_logins` 里补上队友的 `代号: GitHub用户名` 映射，工具会自动校验发送方身份并提示伪造告警。

---

## 常用命令行与后台监听

```bash
# 验证连通性
node src/cli.mjs whoami

# 给 bob 发一条协同任务
node src/cli.mjs send --to bob --title "实现登录接口" --mode code_change --branch feat/auth --body "返回 JWT，接口字段同步写到 shared memory"

# 查看自己的待办收件箱
node src/cli.mjs inbox

# 查看任务详情 / 接单 / 结单
node src/cli.mjs show 1
node src/cli.mjs update 1 --status accepted --comment "已接单，开始处理"
node src/cli.mjs update 1 --status done --comment "已完成并推送到 feat/auth"

# 读写项目共享记忆
node src/cli.mjs mem-write architecture --content "# 架构共识\n前后端分离"
node src/cli.mjs mem-read architecture

# 启动收件箱轮询监视器（Windows 也可直接双击 watch.bat）
node watch-inbox.mjs
```

> 若系统开启了环境变量代理（`HTTPS_PROXY`）且 Node 版本 >= v22.21，可在 `node` 后加上 `--use-env-proxy`。

---

## 离线自测

```bash
npm test
# 或直接运行
node --test test/collab.test.mjs
```

---

## 共建路线图 (Roadmap)

本项目欢迎大家一起完善，后续计划演进方向（欢迎在 [Issues](../../issues) 讨论或直接提 PR，详见 [CONTRIBUTING.md](./CONTRIBUTING.md)）：

- [ ] **实时通知**：后台监听 + Windows / macOS 桌面弹窗提醒
- [ ] **并发租约锁（Lease）**：防止多 Agent 同时抢单或冲突改同一文件
- [ ] **双凭据审批闸门**：`code_change` 任务需人工签发 `approved-by-human` 标签后方可合并
- [ ] **Agent Card 能力声明**：让不同设备/成员声明擅长能力，支持自动路由任务
- [ ] **多后端扩展**：抽象 Transport 层，兼容 Gitee / GitLab / 自托管 Git

---

## 安全提醒

- `config.local.json` 包含你的 GitHub PAT，**切勿提交到仓库或发给他人**。
- 分享本项目给别人时，请确保不要把 `config.local.json`、`.watch-seen.json` 和 `watch-out.log` 一起打包。

## 开源协议

基于 [MIT License](./LICENSE) 开源，欢迎自由使用、二次开发与共建。
