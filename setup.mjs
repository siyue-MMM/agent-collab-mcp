#!/usr/bin/env node
/**
 * agent-collab 一键配置向导（零依赖，兼容 Windows / macOS / Linux）
 * 用法：Windows 双击 setup.bat；macOS/Linux 终端运行 node setup.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(fileURLToPath(import.meta.url));
const configPath = join(rootDir, 'config.local.json');
const cliPath = join(rootDir, 'src', 'cli.mjs');
const mcpPath = resolve(rootDir, 'src', 'mcp.mjs').replaceAll('\\', '/');

function checkNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 18 || (major === 18 && minor < 17)) {
    console.error(`❌ 当前 Node.js 版本为 v${process.versions.node}，需要 >= v18.17.0（推荐 v22+）。`);
    process.exit(1);
  }
}

function detectEnvProxyFlag() {
  const res = spawnSync(process.execPath, ['--use-env-proxy', '-e', ''], { stdio: 'ignore' });
  return res.status === 0;
}

function readExistingConfig() {
  if (!existsSync(configPath)) return {};
  try {
    return JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    return {};
  }
}

async function ask(rl, label, fallback = '') {
  const suffix = fallback ? ` [默认: ${fallback}]` : '';
  const answer = (await rl.question(`${label}${suffix}: `)).trim();
  return answer || fallback;
}

async function main() {
  checkNodeVersion();
  const supportsEnvProxy = detectEnvProxyFlag();
  const existing = readExistingConfig();

  console.log('\n================================================');
  console.log('   agent-collab (A2A) 一键配置向导');
  console.log('================================================');
  console.log('前置准备（1 分钟）：');
  console.log('  1. 在 GitHub 建一个私有仓库（例如 agent-collab）');
  console.log('  2. 生成一个 Fine-grained PAT，只勾该仓库的：');
  console.log('     - Issues: Read and write');
  console.log('     - Contents: Read and write');
  console.log('  3. 仅保存到本机 config.local.json，不会上传任何地方。\n');

  const rl = readline.createInterface({ input, output });
  try {
    const owner = await ask(rl, '1) GitHub 用户名 (owner)', existing.owner || '');
    if (!owner) {
      console.error('❌ owner 不能为空。');
      process.exit(1);
    }

    const repo = await ask(rl, '2) 私有仓库名 (repo)', existing.repo || 'agent-collab');
    const member = await ask(rl, '3) 本机/本人代号 (英文字母，如 alice / laptop)', existing.member || 'alice');
    const peersRaw = await ask(
      rl,
      '4) 协作者代号列表 (英文逗号分隔，可留空，如 bob,desktop)',
      Array.isArray(existing.peers) ? existing.peers.join(',') : 'bob',
    );
    const peers = peersRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== member);

    const hasOldToken = existing.token && existing.token !== 'PASTE_YOUR_GITHUB_PAT_HERE';
    const tokenHint = hasOldToken ? '直接回车沿用当前已保存 Token' : '';
    const tokenInput = await ask(rl, '5) GitHub PAT (github_pat_...)', tokenHint);
    const token = tokenInput === tokenHint && hasOldToken ? existing.token : tokenInput;

    if (!token || token === 'PASTE_YOUR_GITHUB_PAT_HERE') {
      console.error('❌ 未填写有效的 GitHub PAT。');
      process.exit(1);
    }

    const memberLogins = { ...(existing.member_logins || {}) };
    memberLogins[member] = owner;

    const nextConfig = {
      owner,
      repo,
      member,
      peers,
      member_logins: memberLogins,
      token,
      max_hops: existing.max_hops || 5,
      timeout_ms: existing.timeout_ms || 15000,
    };

    writeFileSync(configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, 'utf8');
    console.log(`\n✅ 已写入本地配置: ${configPath}`);

    console.log('\n正在测试 GitHub 仓库连通性 (whoami)...');
    const nodeArgs = supportsEnvProxy ? ['--use-env-proxy', cliPath, 'whoami'] : [cliPath, 'whoami'];
    const check = spawnSync(process.execPath, nodeArgs, { stdio: 'inherit' });

    if (check.status !== 0) {
      console.log('\n⚠️  连通性测试未通过，常见原因：');
      console.log('   - 仓库名拼错，或仓库尚未创建');
      console.log('   - PAT 没勾选该仓库的 Issues / Contents (Read and write)');
      console.log('   - 开启了系统代理但 Node 版本低于 v22.21（不支持 --use-env-proxy）');
      console.log('   修好后可再次运行本向导重试。\n');
    }

    const mcpArgs = supportsEnvProxy ? ['--use-env-proxy', mcpPath] : [mcpPath];
    const mcpSnippet = {
      mcpServers: {
        'agent-collab': {
          command: 'node',
          args: mcpArgs,
        },
      },
    };

    console.log('\n------------------------------------------------');
    console.log('下一步：把下面这段粘贴到你的 AI 工具 MCP 配置中');
    console.log('（支持 Antigravity / Cursor / Claude Code / Windsurf 等）：');
    console.log('------------------------------------------------');
    console.log(JSON.stringify(mcpSnippet, null, 2));
    console.log('------------------------------------------------');
    console.log('\n快捷命令行测试：');
    const prefix = supportsEnvProxy ? 'node --use-env-proxy' : 'node';
    console.log(`  发任务: ${prefix} src/cli.mjs send --to ${peers[0] || member} --title "测试协同任务" --body "Hello A2A"`);
    console.log(`  查收件箱: ${prefix} src/cli.mjs inbox`);
    console.log(`  后台监听: node watch-inbox.mjs\n`);
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(`❌ 配置失败: ${err.message}`);
  process.exit(1);
});
