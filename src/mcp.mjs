#!/usr/bin/env node
import readline from 'node:readline';
import { createGitHubAdapter, loadConfig } from './github-adapter.mjs';
import { MODES, STATUSES, wrapUntrustedTask } from './protocol.mjs';

const SERVER_INFO = {
  name: 'agent-collab',
  version: '0.1.0',
};

const TOOLS = [
  {
    name: 'collab_send_task',
    description: '发送协同任务单给另一台设备或协作者（如 alice、bob）。自动拦截疑似密钥。',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: '接收方成员代号，例如 alice 或 bob' },
        title: { type: 'string', description: '任务简短标题（单行，不超过 200 字）' },
        body: { type: 'string', description: '任务详细说明、输入输出约定或预期产物' },
        mode: {
          type: 'string',
          enum: [...MODES],
          description: '任务模式：discuss（讨论）、read_only（只读查询）、code_change（改代码）',
        },
        git_branch: { type: 'string', description: '关联的 Git 分支名（可选，单行）' },
      },
      required: ['to', 'title'],
    },
  },
  {
    name: 'collab_check_inbox',
    description: '拉取发给当前成员（或指定成员）的任务收件箱，返回经过随机 nonce 防注入包裹的任务列表。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [...STATUSES, 'all'],
          description: '按状态筛选，默认 pending',
        },
        to: {
          type: 'string',
          description: '接收方成员代号，默认当前配置成员；传 all 查看全部',
        },
      },
    },
  },
  {
    name: 'collab_get_task',
    description: '获取指定任务编号的完整正文与往来评论（经过随机 nonce 防注入包裹与长度截断保护）。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'integer', description: '任务编号（GitHub Issue 编号）' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'collab_update_task',
    description: '更新任务状态、追加评论或关联分支；受不可篡改的评论数轮次熔断保护（人工强制结单仅允许在本地 CLI 进行）。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'integer', description: '任务编号' },
        status: { type: 'string', enum: [...STATUSES], description: '更新后的任务状态' },
        comment: { type: 'string', description: '追加回复或执行汇报内容' },
        git_branch: { type: 'string', description: '更新关联 Git 分支名' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'collab_read_memory',
    description: '读取项目共享记忆 (.collab/<key>.md)；不传 key 时列出全部共享记忆及其 sha 版本号。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '共享记忆 key（如 architecture、api_contract）；省略则列出全部' },
      },
    },
  },
  {
    name: 'collab_write_memory',
    description: '写入或更新项目共享记忆（更新已有文件时必须传入 expected_sha 乐观锁防止互相覆盖；自动拦截疑似密钥）。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '共享记忆 key，仅允许字母/数字/_/-' },
        content: { type: 'string', description: '完整的 Markdown 记忆内容' },
        expected_sha: { type: 'string', description: '更新已有记忆时必填，从 collab_read_memory 获取' },
        message: { type: 'string', description: '可选提交说明' },
      },
      required: ['key', 'content'],
    },
  },
];

let cachedAdapter = null;
function getAdapter() {
  if (!cachedAdapter) {
    cachedAdapter = createGitHubAdapter(loadConfig());
  }
  return cachedAdapter;
}

function sendJsonRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function textResult(text, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

async function handleToolCall(name, args = {}) {
  const adapter = getAdapter();

  switch (name) {
    case 'collab_send_task': {
      const task = await adapter.sendTask({
        to: args.to,
        title: args.title,
        body: args.body || '',
        mode: args.mode || 'discuss',
        git_branch: args.git_branch || '',
      });
      return textResult(`已发送任务 #${task.id}: [${task.status}] ${task.from} -> ${task.to}\n标题: ${task.title}\n链接: ${task.url}`);
    }

    case 'collab_check_inbox': {
      const tasks = await adapter.checkInbox({
        status: args.status || 'pending',
        to: args.to,
      });
      if (!tasks.length) {
        return textResult('收件箱为空，当前没有符合条件的待处理任务。');
      }
      const text = tasks.map((t) => wrapUntrustedTask(t)).join('\n\n');
      const suffix = tasks.has_more
        ? '\n\n提示：当前已达单页上限（30 条），可能还有更多未显示任务，请收窄 status 筛选或去 GitHub 网页查看。'
        : '';
      return textResult(`${text}${suffix}`);
    }

    case 'collab_get_task': {
      const task = await adapter.getTask(args.task_id);
      return textResult(wrapUntrustedTask(task));
    }

    case 'collab_update_task': {
      // Never allow LLM/MCP callers to bypass hop-limit circuit breaker
      const task = await adapter.updateTask(args.task_id, {
        status: args.status,
        comment: args.comment,
        git_branch: args.git_branch,
        force_human: false,
      });
      return textResult(`已更新任务 #${task.id}: 当前状态 [${task.status}]，交互轮次 ${task.hop_count}/${task.max_hops}`);
    }

    case 'collab_read_memory': {
      if (!args.key) {
        const list = await adapter.listMemories();
        if (!list.length) return textResult('当前暂无共享记忆 (.collab/ 为空)。');
        return textResult(JSON.stringify(list, null, 2));
      }
      const mem = await adapter.readMemory(args.key);
      if (!mem) return textResult(`共享记忆 "${args.key}" 尚不存在，可直接新建。`);
      return textResult(`key: ${mem.key}\nsha: ${mem.sha}\n---\n${mem.content}`);
    }

    case 'collab_write_memory': {
      const res = await adapter.writeMemory(args.key, args.content, {
        expected_sha: args.expected_sha,
        message: args.message,
      });
      return textResult(`已写入共享记忆 "${res.key}"，最新 sha: ${res.sha}`);
    }

    default:
      return textResult(`未知工具: ${name}`, true);
  }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (id === undefined || id === null) {
    return;
  }

  try {
    switch (method) {
      case 'initialize':
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        });
        break;

      case 'ping':
        sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
        break;

      case 'tools/list':
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: { tools: TOOLS },
        });
        break;

      case 'tools/call': {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const result = await handleToolCall(toolName, toolArgs);
          sendJsonRpc({ jsonrpc: '2.0', id, result });
        } catch (err) {
          sendJsonRpc({
            jsonrpc: '2.0',
            id,
            result: textResult(err.message || String(err), true),
          });
        }
        break;
      }

      default:
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
    }
  } catch (err) {
    process.stderr.write(`[agent-collab mcp error] ${err.stack || err.message}\n`);
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err.message || 'Internal error' },
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[agent-collab mcp parse error] ${err.message}\n`);
    return;
  }
  void handleMessage(parsed);
});
