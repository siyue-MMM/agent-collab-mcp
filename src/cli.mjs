#!/usr/bin/env node
import fs from 'node:fs';
import { createGitHubAdapter, loadConfig } from './github-adapter.mjs';
import { MODES, STATUSES } from './protocol.mjs';

const HELP_TEXT = `
agent-collab CLI — 跨设备/多人 Agent 协同工具 (方案 1: GitHub 私有仓库版)

用法:
  node [--use-env-proxy] src/cli.mjs <子命令> [选项]

退出码:
  0  成功（包含“收件箱为空”）
  1  参数、配置、权限、密钥拦截或业务错误
  2  网络超时或连接失败（已自动重试后仍失败）

子命令:
  whoami                     验证仓库连接、Token 权限与当前成员身份
  send                       发送任务给协作者
    --to <成员代号>          接收方代号 (如 alice、bob) [必填]
    --title <标题>           任务标题 [必填]
    --body <内容>            任务说明
    --mode <模式>            discuss | read_only | code_change (默认 discuss)
    --branch <分支名>        关联 Git 分支
  inbox                      查看收件箱任务
    --status <状态>          ${STATUSES.join(' | ')} | all (默认 pending)
    --to <成员代号>          筛选接收方 (默认当前成员; 传 all 看全部)
  show <任务编号>            查看任务详情与往来评论
  update <任务编号>          更新任务状态或追加回复
    --status <状态>          新状态 (${STATUSES.join(' | ')})
    --comment <评论>         回复内容
    --branch <分支名>        更新关联 Git 分支
    --force-human            人工强行介入，忽略最大交互轮次熔断 (仅 CLI 可用)
  mem-list                   列出所有项目共享记忆 (.collab/*.md)
  mem-read <key>             读取指定共享记忆及其 sha 版本号
  mem-write <key>            写入/更新共享记忆 (乐观锁防覆盖)
    --content <文本>         直接传入内容 (与 --file 二选一)
    --file <路径>            从本地文件读取内容
    --sha <expected_sha>     更新已有记忆时必填，防止覆盖他人更改
    --message <提交说明>     可选 Git commit message
  help                       显示本帮助

全局选项:
  --config <路径>            指定本地配置文件路径 (默认 config.local.json)
  --json                     以纯 JSON 格式输出结果 (方便脚本解析)
`.trim();

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eqIndex = arg.indexOf('=');
    if (eqIndex !== -1) {
      flags[arg.slice(2, eqIndex)] = arg.slice(eqIndex + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags };
}

function printOutput(data, asJson, formatter) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(formatter(data));
}

function formatIdentityTag(t) {
  if (t.identity_verified === false) {
    return `🚨 冒充告警(@${t.author_login} != ${t.from})`;
  }
  return `@${t.author_login}`;
}

function formatApprovalTag(t) {
  return t.human_approved ? '✅ 已人工审批' : '⛔ 未人工审批';
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const command = positionals[0] || 'help';
  const asJson = Boolean(flags.json);

  if (command === 'help' || flags.help) {
    console.log(HELP_TEXT);
    return;
  }

  const config = loadConfig(typeof flags.config === 'string' ? flags.config : undefined);
  const adapter = createGitHubAdapter(config);

  switch (command) {
    case 'whoami': {
      const info = await adapter.whoami();
      printOutput(info, asJson, (d) =>
        [
          `连接成功: ${d.full_name} (${d.private ? '私有仓库' : '公开仓库'})`,
          `当前身份: ${d.member} | 最大轮次熔断: ${d.max_hops}`,
          ...(d.identity_mapping_configured
            ? [`身份映射: 已配置 ${d.identity_mapping.length} 个 (${d.identity_mapping.join(', ')})`]
            : ['⚠️ 身份映射未配置 (member_logins 为空)：当前不会校验发送方是否冒充，建议在 config.local.json 补 member_logins 映射']),
        ].join('\n')
      );
      break;
    }

    case 'send': {
      const task = await adapter.sendTask({
        to: flags.to,
        title: flags.title,
        body: typeof flags.body === 'string' ? flags.body : '',
        mode: typeof flags.mode === 'string' ? flags.mode : 'discuss',
        git_branch: typeof flags.branch === 'string' ? flags.branch : '',
      });
      printOutput(task, asJson, (t) => `已发送任务 #${t.id}: [${t.status}] ${t.from} -> ${t.to} | ${t.title}\n${t.url}`);
      break;
    }

    case 'inbox': {
      const tasks = await adapter.checkInbox({
        status: typeof flags.status === 'string' ? flags.status : 'pending',
        to: typeof flags.to === 'string' ? flags.to : config.member,
      });
      printOutput(tasks, asJson, (list) => {
        if (!list.length) return '收件箱为空。';
        const lines = list.map(
          (t) =>
            `#${t.id} [${t.status}] (${t.mode}) ${t.from} (${formatIdentityTag(t)}) -> ${t.to} | 轮次 ${t.hop_count}/${t.max_hops} | ${formatApprovalTag(t)} | ${t.title}`
        );
        if (list.has_more) {
          lines.push('提示：当前已达单页上限（30 条），可能还有更多未显示任务，请收窄 --status 筛选或去 GitHub 网页查看。');
        }
        return lines.join('\n');
      });
      break;
    }

    case 'show': {
      const id = positionals[1] || flags.id;
      const task = await adapter.getTask(id);
      printOutput(task, asJson, (t) => {
        const lines = [
          `#${t.id} ${t.title}`,
          ...(t.identity_verified === false ? [`🚨 [身份校验失败] ${t.identity_warning}`] : []),
          `状态: ${t.status} (${t.state}) | 模式: ${t.mode} | 发送方: ${t.from} (GitHub: @${t.author_login}) -> ${t.to} | 分支: ${t.git_branch || '(无)'} | 轮次: ${t.hop_count}/${t.max_hops} | 人工审批: ${formatApprovalTag(t)}`,
          '--- 正文 ---',
          t.body || '(空)',
        ];
        if (t.comments.length) {
          lines.push('--- 评论 ---');
          for (const c of t.comments) {
            lines.push(`[@${c.author}] ${c.body}`);
          }
        }
        return lines.join('\n');
      });
      break;
    }

    case 'update': {
      const id = positionals[1] || flags.id;
      const task = await adapter.updateTask(id, {
        status: typeof flags.status === 'string' ? flags.status : undefined,
        comment: typeof flags.comment === 'string' ? flags.comment : undefined,
        git_branch: typeof flags.branch === 'string' ? flags.branch : undefined,
        force_human: Boolean(flags['force-human']),
      });
      printOutput(task, asJson, (t) => `已更新任务 #${t.id}: [${t.status}] 轮次 ${t.hop_count}/${t.max_hops}`);
      break;
    }

    case 'mem-list': {
      const items = await adapter.listMemories();
      printOutput(items, asJson, (list) => {
        if (!list.length) return '暂无项目共享记忆 (.collab/ 为空)。';
        return list.map((m) => `${m.key} (sha: ${m.sha}, ${m.size} bytes)`).join('\n');
      });
      break;
    }

    case 'mem-read': {
      const key = positionals[1] || flags.key;
      const item = await adapter.readMemory(key);
      if (!item) {
        printOutput(null, asJson, () => `共享记忆 "${key}" 尚不存在。`);
        break;
      }
      printOutput(item, asJson, (m) => `key: ${m.key}\nsha: ${m.sha}\n---\n${m.content}`);
      break;
    }

    case 'mem-write': {
      const key = positionals[1] || flags.key;
      let content = typeof flags.content === 'string' ? flags.content : null;
      if (typeof flags.file === 'string') {
        content = fs.readFileSync(flags.file, 'utf8');
      }
      if (content === null) {
        throw new Error('请通过 --content 或 --file 提供要写入的内容');
      }
      const res = await adapter.writeMemory(key, content, {
        expected_sha: typeof flags.sha === 'string' ? flags.sha : undefined,
        message: typeof flags.message === 'string' ? flags.message : undefined,
      });
      printOutput(res, asJson, (r) => `已写入共享记忆 "${r.key}" (新 sha: ${r.sha})`);
      break;
    }

    default:
      throw new Error(`未知子命令 "${command}"，请运行 help 查看用法 (可选 mode: ${MODES.join(', ')})`);
  }
}

main().catch((err) => {
  const exitCode = Number.isInteger(err.exitCode) ? err.exitCode : 1;
  const tag = exitCode === 2 ? 'agent-collab 网络错误' : 'agent-collab 错误';
  console.error(`[${tag}] ${err.message}`);
  process.exit(exitCode);
});
