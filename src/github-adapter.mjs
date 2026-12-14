import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_HOPS,
  MAX_BODY_LEN,
  MAX_BRANCH_LEN,
  MAX_TITLE_LEN,
  TASK_LABEL,
  assertHopLimit,
  assertNoSecrets,
  formatTaskIssueBody,
  parseTaskIssue,
  sanitizeSingleLine,
  validateMember,
  validateMemoryKey,
  validateMode,
  validateStatus,
} from './protocol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_CONFIG_PATH = path.join(PROJECT_ROOT, 'config.local.json');
export const DEFAULT_TIMEOUT_MS = 15000;

export class NetworkError extends Error {
  constructor(message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = 'NetworkError';
    this.code = 'NETWORK_ERROR';
    this.exitCode = 2;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isConnectionOrTimeoutError(err) {
  if (!err) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (err instanceof TypeError) return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('fetch failed') || msg.includes('econnreset') || msg.includes('etimedout');
}

function getProxyHint() {
  const hasProxy = Boolean(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy);
  if (hasProxy && process.env.NODE_USE_ENV_PROXY !== '1') {
    return '（检测到代理环境变量，如直连不稳定请使用 `node --use-env-proxy` 或设置 `NODE_USE_ENV_PROXY=1`）';
  }
  return '';
}

/**
 * Load config from env vars (COLLAB_*) with fallback to config.local.json.
 */
export function loadConfig(configPath = process.env.COLLAB_CONFIG || DEFAULT_CONFIG_PATH) {
  let fileCfg = {};
  if (configPath && fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8');
    try {
      fileCfg = JSON.parse(raw);
    } catch (err) {
      throw new Error(`配置文件 JSON 格式错误 (${configPath}): ${err.message}`);
    }
  }

  const owner = (process.env.COLLAB_OWNER || fileCfg.owner || '').trim();
  const repo = (process.env.COLLAB_REPO || fileCfg.repo || '').trim();
  const member = (process.env.COLLAB_MEMBER || fileCfg.member || 'me').trim();
  const token = (process.env.COLLAB_TOKEN || fileCfg.token || '').trim();
  const rawMaxHops = process.env.COLLAB_MAX_HOPS || fileCfg.max_hops || DEFAULT_MAX_HOPS;
  const max_hops = Number(rawMaxHops);
  const rawTimeout = process.env.COLLAB_TIMEOUT_MS || fileCfg.timeout_ms || DEFAULT_TIMEOUT_MS;
  const timeout_ms = Number(rawTimeout);

  if (!owner || !repo) {
    throw new Error(
      `缺少仓库配置 (owner / repo)。请复制 config.example.json 为 ${DEFAULT_CONFIG_PATH} 并填写相关信息。`
    );
  }
  if (!token || token === 'PASTE_YOUR_GITHUB_PAT_HERE') {
    throw new Error(
      `未配置有效的 GitHub Token。请在 ${configPath || DEFAULT_CONFIG_PATH} 的 "token" 字段填入你的 github_pat_...，或设置环境变量 COLLAB_TOKEN。`
    );
  }
  if (!Number.isInteger(max_hops) || max_hops <= 0) {
    throw new Error(`无效的 max_hops 配置: ${rawMaxHops}`);
  }
  if (!Number.isFinite(timeout_ms) || timeout_ms <= 0) {
    throw new Error(`无效的 timeout_ms 配置: ${rawTimeout}`);
  }

  const member_logins =
    fileCfg.member_logins && typeof fileCfg.member_logins === 'object' && !Array.isArray(fileCfg.member_logins)
      ? fileCfg.member_logins
      : {};

  return {
    owner,
    repo,
    member: validateMember(member, 'member'),
    peers: Array.isArray(fileCfg.peers) ? fileCfg.peers : [],
    member_logins,
    token,
    max_hops,
    timeout_ms,
    apiBase: (process.env.COLLAB_API_BASE || fileCfg.api_base || 'https://api.github.com').replace(/\/+$/, ''),
  };
}

/**
 * Create a GitHub Issues + Contents adapter implementing the Phase 1 collaboration contract.
 */
export function createGitHubAdapter(config, { fetchImpl = globalThis.fetch, retryDelayMs = 400 } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前运行环境缺少 fetch 实现');
  }

  const owner = config.owner;
  const repo = config.repo;
  const member = validateMember(config.member || 'me', 'member');
  const defaultMaxHops = config.max_hops || DEFAULT_MAX_HOPS;
  const timeoutMs = config.timeout_ms || DEFAULT_TIMEOUT_MS;
  const memberLogins = config.member_logins || {};
  const apiBase = (config.apiBase || 'https://api.github.com').replace(/\/+$/, '');

  async function requestWithMeta(method, apiPath, body) {
    const url = `${apiBase}${apiPath}`;
    const headers = {
      Authorization: `Bearer ${config.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'agent-collab/0.1.0',
    };
    const bodyStr = body !== undefined ? JSON.stringify(body) : undefined;
    if (bodyStr !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const maxRetries = method === 'POST' ? 1 : 2;
    let lastErr;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      let res;
      try {
        res = await fetchImpl(url, {
          method,
          headers,
          ...(bodyStr !== undefined ? { body: bodyStr } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        lastErr = err;
        if (attempt < maxRetries && isConnectionOrTimeoutError(err)) {
          await sleep(retryDelayMs * (attempt === 0 ? 1 : 3));
          continue;
        }
        throw new NetworkError(
          `网络请求失败 (${method} ${apiPath}): ${err.message}${getProxyHint()}`,
          err
        );
      }

      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { message: text };
        }
      }

      const isRetryableStatus = res.status === 429 || res.status >= 500;
      if (!res.ok && isRetryableStatus && method !== 'POST' && attempt < maxRetries) {
        await sleep(retryDelayMs * (attempt === 0 ? 1 : 3));
        continue;
      }

      if (!res.ok) {
        const msg = data?.message || res.statusText || 'Unknown error';
        const err = new Error(`GitHub API 请求失败 (${res.status} ${method} ${apiPath}): ${msg}`);
        err.status = res.status;
        err.response = data;
        throw err;
      }

      return { data, headers: res.headers };
    }

    throw new NetworkError(
      `网络请求重试耗尽 (${method} ${apiPath}): ${lastErr?.message || '未知错误'}${getProxyHint()}`,
      lastErr
    );
  }

  async function request(method, apiPath, body) {
    const { data } = await requestWithMeta(method, apiPath, body);
    return data;
  }

  function repoPath(suffix) {
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${suffix}`;
  }

  return {
    async whoami() {
      const repoInfo = await request('GET', repoPath(''));
      return {
        member,
        owner: repoInfo.owner?.login || owner,
        repo: repoInfo.name || repo,
        full_name: repoInfo.full_name || `${owner}/${repo}`,
        private: Boolean(repoInfo.private),
        permissions: repoInfo.permissions || null,
        max_hops: defaultMaxHops,
        identity_mapping: Object.keys(memberLogins),
        identity_mapping_configured: Object.keys(memberLogins).length > 0,
      };
    },

    async sendTask({ to, title, body = '', mode = 'discuss', git_branch = '', max_hops = defaultMaxHops }) {
      const cleanTo = validateMember(to, 'to');
      const cleanMode = validateMode(mode);
      const cleanTitle = sanitizeSingleLine(title, 'title', MAX_TITLE_LEN);
      if (!cleanTitle) {
        throw new Error('任务标题 title 不能为空');
      }
      const cleanBranch = git_branch ? sanitizeSingleLine(git_branch, 'git_branch', MAX_BRANCH_LEN) : '';
      if (typeof body !== 'string') {
        throw new Error('任务正文 body 必须是字符串');
      }
      if (body.length > MAX_BODY_LEN) {
        throw new Error(`任务正文 body 长度不能超过 ${MAX_BODY_LEN} 个字符`);
      }

      assertNoSecrets(cleanTitle, '任务标题');
      assertNoSecrets(body, '任务正文');

      const hopLimit = Number.isInteger(max_hops) && max_hops > 0 ? max_hops : defaultMaxHops;
      const issueBody = formatTaskIssueBody(
        {
          from: member,
          to: cleanTo,
          mode: cleanMode,
          git_branch: cleanBranch,
          hop_count: 1,
          max_hops: hopLimit,
        },
        body
      );

      const labels = [TASK_LABEL, `from:${member}`, `to:${cleanTo}`, 'status:pending', `mode:${cleanMode}`];
      if (cleanBranch) {
        labels.push(`branch:${cleanBranch}`);
      }

      const issue = await request('POST', repoPath('/issues'), {
        title: cleanTitle,
        body: issueBody,
        labels,
      });

      return parseTaskIssue(issue, [], { memberLogins });
    },

    async checkInbox({ status = 'pending', to = member } = {}) {
      const labels = [TASK_LABEL];
      if (to && to !== 'all') {
        labels.push(`to:${validateMember(to, 'to')}`);
      }
      let state = 'open';
      if (status && status !== 'all') {
        validateStatus(status);
        labels.push(`status:${status}`);
        if (status === 'done' || status === 'rejected') {
          state = 'closed';
        }
      } else {
        state = 'all';
      }

      const qs = new URLSearchParams({
        labels: labels.join(','),
        state,
        per_page: '30',
        sort: 'updated',
        direction: 'desc',
      });

      const { data: items, headers } = await requestWithMeta('GET', repoPath(`/issues?${qs.toString()}`));
      const tasks = (items || [])
        .filter((item) => !item.pull_request)
        .map((issue) => parseTaskIssue(issue, [], { memberLogins }));

      const linkHeader = headers?.get ? headers.get('link') || '' : '';
      tasks.has_more = (items || []).length >= 30 || /rel="next"/i.test(linkHeader);
      return tasks;
    },

    async getTask(issueNumber) {
      const num = Number(issueNumber);
      if (!Number.isInteger(num) || num <= 0) {
        throw new Error(`无效的任务编号: ${issueNumber}`);
      }
      const [issue, comments] = await Promise.all([
        request('GET', repoPath(`/issues/${num}`)),
        request('GET', repoPath(`/issues/${num}/comments?per_page=100`)),
      ]);
      return parseTaskIssue(issue, comments, { memberLogins });
    },

    async updateTask(issueNumber, { status, comment, git_branch, force_human = false } = {}) {
      const num = Number(issueNumber);
      if (!Number.isInteger(num) || num <= 0) {
        throw new Error(`无效的任务编号: ${issueNumber}`);
      }
      if (status !== undefined) {
        validateStatus(status);
      }
      const cleanBranch =
        typeof git_branch === 'string' && git_branch.trim()
          ? sanitizeSingleLine(git_branch, 'git_branch', MAX_BRANCH_LEN)
          : undefined;
      if (typeof comment === 'string') {
        if (comment.length > MAX_BODY_LEN) {
          throw new Error(`评论长度不能超过 ${MAX_BODY_LEN} 个字符`);
        }
        assertNoSecrets(comment, '任务评论');
      }

      const issue = await request('GET', repoPath(`/issues/${num}`));
      const current = parseTaskIssue(issue, [], { memberLogins });

      if (!force_human) {
        assertHopLimit(current.hop_count, current.max_hops);
      }

      const nextStatus = status || current.status;
      const branchNote = cleanBranch ? ` | 分支: \`${cleanBranch}\`` : '';
      const commentBody =
        typeof comment === 'string' && comment.trim()
          ? `**[from:${member}]**\n\n${comment.trim()}`
          : `**[from:${member}]** 状态更新: \`${current.status}\` → \`${nextStatus}\`${branchNote}`;

      // Append-only audit comment ensures hop_count cannot be spoofed or reset
      await request('POST', repoPath(`/issues/${num}/comments`), { body: commentBody });

      const existingLabels = (issue.labels || [])
        .map((l) => (typeof l === 'string' ? l : l?.name))
        .filter((name) => {
          if (typeof name !== 'string') return false;
          if (name.startsWith('status:')) return false;
          if (cleanBranch !== undefined && name.startsWith('branch:')) return false;
          return true;
        });

      const nextLabels = Array.from(
        new Set([
          ...existingLabels,
          TASK_LABEL,
          `status:${nextStatus}`,
          ...(cleanBranch ? [`branch:${cleanBranch}`] : []),
        ])
      );

      const nextState = nextStatus === 'done' || nextStatus === 'rejected' ? 'closed' : 'open';
      // Never rewrite issue.body so human edits in GitHub web UI are always preserved
      const updatedIssue = await request('PATCH', repoPath(`/issues/${num}`), {
        labels: nextLabels,
        state: nextState,
      });

      const comments = await request('GET', repoPath(`/issues/${num}/comments?per_page=100`));
      return parseTaskIssue(updatedIssue, comments, { memberLogins });
    },

    async listMemories() {
      try {
        const items = await request('GET', repoPath('/contents/.collab'));
        if (!Array.isArray(items)) return [];
        return items
          .filter((item) => item.type === 'file' && item.name.endsWith('.md'))
          .map((item) => ({
            key: item.name.slice(0, -3),
            name: item.name,
            sha: item.sha,
            size: item.size,
            url: item.html_url || '',
          }));
      } catch (err) {
        if (err.status === 404) return [];
        throw err;
      }
    },

    async readMemory(key) {
      const cleanKey = validateMemoryKey(key);
      try {
        const file = await request('GET', repoPath(`/contents/.collab/${encodeURIComponent(cleanKey)}.md`));
        const rawBase64 = (file.content || '').replace(/\n/g, '');
        const content = Buffer.from(rawBase64, 'base64').toString('utf8');
        return {
          key: cleanKey,
          content,
          sha: file.sha,
          url: file.html_url || '',
        };
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },

    async writeMemory(key, content, { expected_sha, message } = {}) {
      const cleanKey = validateMemoryKey(key);
      if (typeof content !== 'string') {
        throw new Error('共享记忆 content 必须是字符串');
      }
      assertNoSecrets(content, `共享记忆(${cleanKey})`);

      if (!expected_sha) {
        const existing = await this.readMemory(cleanKey);
        if (existing) {
          throw new Error(
            `共享记忆 "${cleanKey}" 已存在 (sha: ${existing.sha})。为防止覆盖他人修改，请先读取最新版本并传入 expected_sha。`
          );
        }
      }

      const payload = {
        message: message || `[agent-collab] update memory ${cleanKey} by ${member}`,
        content: Buffer.from(content, 'utf8').toString('base64'),
      };
      if (expected_sha) {
        payload.sha = expected_sha;
      }

      try {
        const res = await request('PUT', repoPath(`/contents/.collab/${encodeURIComponent(cleanKey)}.md`), payload);
        return {
          key: cleanKey,
          sha: res.content?.sha || '',
          url: res.content?.html_url || '',
        };
      } catch (err) {
        if (err.status === 409 || err.status === 422) {
          throw new Error(
            `共享记忆 "${cleanKey}" 版本冲突 (expected_sha=${expected_sha || 'none'} 已过期)，请重新 readMemory 获取最新 sha 后合并写入。`
          );
        }
        throw err;
      }
    },
  };
}
