# 参与共建 (Contributing)

欢迎所有一起玩多 Agent 协同（A2A / MCP）的朋友提 Issue、提 PR 或分享你的真实使用场景！

## 开发原则（保持轻量与安全）

1. **核心零第三方依赖**：`src/` 下尽量只用 Node.js 原生模块（`node:fs`、`fetch`、`node:readline` 等），让任何人下载/解压即可运行，无需 `npm install`。
2. **安全护栏不可削弱**：
   - 发单/回复/写记忆前必须经过疑似密钥拦截；
   - MCP 暴露给模型的外部任务内容必须保留随机 nonce 防提示词注入包裹与长度截断；
   - `force_human` 仅允许本机 CLI 人工手动触发，不暴露给 MCP 工具。
3. **改动带测试**：提交 PR 前请先运行离线自测确保全部通过：
   ```bash
   node --test test/collab.test.mjs
   ```

## 特别欢迎认领的共建方向

- **后台 Daemon 与桌面弹窗提醒**：让 `watch-inbox.mjs` 支持 Windows / macOS 系统原生通知，不再靠手动查收件箱。
- **双凭据人工审批闸门**：Agent PAT 无权打 `approved-by-human` 标签，仅人类审批后才允许执行 `code_change`。
- **任务 / 文件原子租约锁（Lease）**：借鉴 MCP Agent Mail，避免多个 Agent 并发抢单或同时改同一文件。
- **Agent 能力声明（Agent Card）**：声明每个节点擅长的角色/工具，方便自动路由派单。
- **多传输后端（Transport 抽象）**：除 GitHub 外，扩展 Gitee、GitLab 或自托管 Git 后端。

## 提交流程

1. Fork 本仓库并创建功能分支（如 `feat/desktop-notify`）。
2. 完成修改并确保 `node --test test/collab.test.mjs` 通过。
3. 切勿提交 `config.local.json`、`.watch-seen.json` 或任何真实 Token。
4. 发起 Pull Request，简述解决的问题与验证方式即可。
