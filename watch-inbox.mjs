#!/usr/bin/env node
/**
 * 协同收件箱监视器（给协作者或本机后台轮询用）
 *
 * 用法（在 agent-collab 目录下）：
 *   node watch-inbox.mjs                  # 每 60 秒查一次，有新单就打印
 *   node watch-inbox.mjs --interval 120   # 改间隔
 *   node watch-inbox.mjs --once           # 只查一次（适合配系统计划任务）
 *   node watch-inbox.mjs --to alice       # 指定看谁的收件箱（默认按 config 里的 member）
 *
 * 说明：
 * - 只读，不会改动任何任务状态。
 * - 用本机 config.local.json 的身份访问；token 不会被打印。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, 'src', 'cli.mjs');           // 本脚本放在 agent-collab/ 根目录
const statePath = join(here, '.watch-seen.json');
const logPath = join(here, 'watch-out.log');

const argv = process.argv.slice(2);
const once = argv.includes('--once');
const flag = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const intervalSec = Number(flag('--interval', '60'));
const target = flag('--to', '');

const seen = existsSync(statePath)
  ? new Set(JSON.parse(readFileSync(statePath, 'utf8')))
  : new Set();

const supportsEnvProxy =
  spawnSync(process.execPath, ['--use-env-proxy', '-e', ''], { stdio: 'ignore' }).status === 0;

function fetchPending() {
  const args = supportsEnvProxy ? ['--use-env-proxy', cli, 'inbox', '--status', 'pending', '--json'] : [cli, 'inbox', '--status', 'pending', '--json'];
  if (target) args.push('--to', target);
  // 网络不稳时 CLI 会重试，最终失败给退出码 2
  const out = execFileSync(process.execPath, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const start = out.indexOf('[');
  if (start < 0) return [];
  return JSON.parse(out.slice(start));
}

function tick() {
  let list;
  try {
    list = fetchPending();
  } catch (e) {
    console.log(`[${new Date().toLocaleTimeString()}] 拉取失败（网络/代理？）：${String(e.message).slice(0, 120)}`);
    return;
  }
  const fresh = list.filter((t) => !seen.has(t.id));
  for (const t of fresh) {
    seen.add(t.id);
    const who = t.from || '?';
    const mode = t.mode || 'discuss';
    const approve = t.human_approved ? ' [已人工审批]' : '';
    const hop = `${t.hop_count ?? '?'}/${t.max_hops ?? '?'}`;
    const line = `新任务 #${t.id} 来自 ${who} ｜ ${mode}${approve} ｜ 轮次 ${hop}\n  ${t.title}`;
    console.log('\n' + '='.repeat(56) + '\n' + line + '\n' + '='.repeat(56));
    try {
      appendFileSync(logPath, `[${new Date().toISOString()}] #${t.id} ${who} ${mode} ${t.title}\n`);
    } catch {}
  }
  // 已关闭的任务从 seen 里剔除，避免 #id 复用时漏报
  const alive = new Set(list.map((t) => t.id));
  for (const id of [...seen]) if (!alive.has(id) && list.length === 0) seen.delete(id);
  try {
    writeFileSync(statePath, JSON.stringify([...seen]));
  } catch {}
  if (fresh.length === 0) {
    process.stdout.write(`[${new Date().toLocaleTimeString()}] 无新单\n`);
  }
}

if (once) {
  tick();
} else {
  console.log(`监听中：每 ${intervalSec}s 查一次${target ? `（收件人 ${target}）` : ''}，Ctrl+C 退出`);
  tick();
  setInterval(tick, intervalSec * 1000);
}
