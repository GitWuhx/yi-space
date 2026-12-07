import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store, id, queueId, systemMessage } from './store';
import { CodexRuntime, yispaceDynamicTools } from './runtime/codex-runtime';
import { toolInfo, fileChangeDetail } from './runtime/tool-info';
import type { Thread } from './runtime/protocol/v2/Thread';
import type { Turn } from './runtime/protocol/v2/Turn';
import type { ThreadItem } from './runtime/protocol/v2/ThreadItem';
import type { ThreadTurnsListResponse } from './runtime/protocol/v2/ThreadTurnsListResponse';
import type { ThreadItemsListResponse } from './runtime/protocol/v2/ThreadItemsListResponse';
import type { Agent, AppState, Conversation, Message, Run, Trace } from '../shared/types';
import type { CodexSessionList, CodexSessionPreview, CodexSessionSummary } from '../shared/codex-import';
import { DEFAULT_REASONING_EFFORT } from '../shared/reasoning';
import { userProfile } from '../shared/profile';
import { BUILTIN_DEFAULT_MODEL } from '../shared/provider';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE = 128 * 1024 * 1024;
const MAX_TOTAL = 256 * 1024 * 1024;
type Entry = CodexSessionSummary & { path: string; meta: Record<string, any> };
type Prepared = { runtime: CodexRuntime; thread: Thread; turns: Turn[]; home: string };

export function codexSourceHome(environment: NodeJS.ProcessEnv) {
  const value = Object.entries(environment).find(([k]) => k.toUpperCase() === 'CODEX_HOME')?.[1];
  if (value && !isAbsolute(value)) throw new Error('CODEX_HOME 必须是绝对路径');
  return resolve(value || join(homedir(), '.codex'));
}
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../');
};
const compact = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 100);
function messageText(item: ThreadItem) {
  if (item.type === 'agentMessage') return item.text;
  if (item.type !== 'userMessage') return '';
  return item.content
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'localImage') return `[图片：${part.path}]`;
      if (part.type === 'image') return '[历史图片]';
      if (part.type === 'skill' || part.type === 'mention') return `@${part.name} (${part.path})`;
      return '[历史音频]';
    })
    .join('\n');
}

/** Read source files only; all Codex indexing and forking happens inside YiSpace's own copy. */
export class CodexImport {
  private source: string;
  private entries = new Map<string, Entry>();
  private indexed = false;
  private scan?: Promise<void>;
  private notice = '';
  private importing = false;
  private previews = new Map<string, Promise<CodexSessionPreview>>();
  private runtimes = new Set<CodexRuntime>();
  private disposed = false;
  constructor(
    private store: Store,
    private executable: string,
    environment: NodeJS.ProcessEnv,
    private fingerprint: (c: string, a: string, state: AppState) => string,
  ) {
    this.source = codexSourceHome(environment);
  }
  get busy() {
    return this.importing;
  }
  get directory() {
    return this.source;
  }
  async location(path: string) {
    if (this.importing || this.previews.size) throw new Error('请等待当前读取或导入完成');
    const source = await fs.realpath(path);
    if (!(await fs.stat(source)).isDirectory()) throw new Error('请选择 Codex 数据文件夹');
    this.source = source;
    this.entries.clear();
    this.indexed = false;
  }
  private summary(e: Entry): CodexSessionSummary {
    const imported = this.store.state.conversations.find((c) => c.codexImport?.sourceKey === e.key);
    return {
      key: e.key,
      id: e.id,
      title: e.title,
      cwd: e.cwd,
      updatedAt: e.updatedAt,
      archived: e.archived,
      importedConversationId: imported?.id,
      importedArchived: !!imported?.archivedAt,
    };
  }
  async list(query = '', offset = 0, refresh = false, workspace?: string): Promise<CodexSessionList> {
    if (!this.indexed || refresh) {
      if (!this.scan)
        this.scan = this.scanSource().finally(() => {
          this.scan = undefined;
        });
      await this.scan;
    }
    const term = query.trim().toLocaleLowerCase();
    const entries = [...this.entries.values()]
      .filter(
        (e) =>
          typeof e.meta.source !== 'object' &&
          (!workspace || (!!e.cwd && !relative(workspace, e.cwd))) &&
          `${e.title}\n${e.cwd}\n${e.id}`.toLocaleLowerCase().includes(term),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      directory: this.source,
      sessions: entries.slice(offset, offset + 40).map((e) => this.summary(e)),
      total: entries.length,
      nextOffset: offset + 40 < entries.length ? offset + 40 : undefined,
      notice: this.notice || undefined,
    };
  }
  private async scanSource() {
    const entries = new Map<string, Entry>();
    this.notice = '';
    let root: string;
    try {
      root = await fs.realpath(this.source);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('无法读取 Codex 数据目录，请检查访问权限');
      this.entries = entries;
      this.indexed = true;
      this.notice = '未找到本机 Codex 数据，可选择其他数据文件夹。';
      return;
    }
    this.source = root;
    const titles = new Map<string, string>();
    const children = await fs.readdir(root, { withFileTypes: true });
    // New and older Codex versions may index titles in different places. Both are read-only.
    for (const file of children
      .filter((f) => /^state(?:_\d+)?\.sqlite$/.test(f.name) && f.isFile())
      .reverse()) {
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(join(root, file.name), { readOnly: true });
        db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=100;');
        for (const row of db.prepare('SELECT id,title FROM threads').all())
          if (
            typeof row.id === 'string' &&
            typeof row.title === 'string' &&
            row.title.trim() &&
            !titles.has(row.id)
          )
            titles.set(row.id, compact(row.title));
      } catch {
        /* Rollouts remain readable without an index. */
      } finally {
        db?.close();
      }
    }
    try {
      const index = join(root, 'session_index.jsonl');
      if ((await fs.stat(index)).size <= 16 * 1024 * 1024)
        for (const line of (await fs.readFile(index, 'utf8')).split('\n')) {
          try {
            const r = JSON.parse(line);
            if (UUID.test(r.id) && typeof r.thread_name === 'string')
              titles.set(r.id, compact(r.thread_name));
          } catch {
            /* Partial index entry. */
          }
        }
    } catch {
      /* Optional index. */
    }
    const paths: { path: string; archived: boolean }[] = [];
    let skipped = 0;
    const walk = async (dir: string, archived: boolean, depth: number) => {
      if (depth > 5) return;
      let files;
      try {
        if ((await fs.lstat(dir)).isSymbolicLink()) return;
        files = await fs.readdir(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') skipped++;
        return;
      }
      for (const f of files) {
        if (paths.length >= 30000) throw new Error('会话数量超过 30000，请选择范围更小的 Codex 数据目录');
        if (f.isSymbolicLink()) continue;
        if (f.isDirectory()) await walk(join(dir, f.name), archived, depth + 1);
        else if (f.isFile() && /^rollout-.*\.jsonl$/.test(f.name))
          paths.push({ path: join(dir, f.name), archived });
      }
    };
    await walk(join(root, 'sessions'), false, 0);
    await walk(join(root, 'archived_sessions'), true, 0);
    let next = 0;
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        while (next < paths.length) {
          const { path, archived } = paths[next++];
          try {
            const actual = await fs.realpath(path);
            if (!inside(root, actual)) continue;
            const file = await fs.open(actual, 'r');
            let head: string, updatedAt: number;
            try {
              const stat = await file.stat();
              updatedAt = stat.mtimeMs;
              const b = Buffer.alloc(Math.min(stat.size, 1024 * 1024));
              const { bytesRead } = await file.read(b, 0, b.length, 0);
              head = b.subarray(0, bytesRead).toString('utf8');
            } finally {
              await file.close();
            }
            const first = JSON.parse(head.split('\n')[0].replace(/^\uFEFF/, ''));
            const meta = first.payload;
            if (first.type !== 'session_meta' || !UUID.test(meta?.id) || typeof meta.cwd !== 'string') {
              skipped++;
              continue;
            }
            let title = titles.get(meta.id) || '';
            if (!title)
              for (const line of head.split('\n').slice(1)) {
                try {
                  const r = JSON.parse(line),
                    p = r.payload;
                  if (r.type === 'event_msg' && p?.type === 'user_message' && p.message)
                    title = compact(p.message);
                  else if (
                    r.type === 'event_msg' &&
                    p?.type === 'item_completed' &&
                    p.item?.type === 'userMessage'
                  )
                    title = compact(messageText(p.item));
                  else if (r.type === 'response_item' && p?.type === 'message' && p.role === 'user') {
                    const text =
                      p.content
                        ?.filter((v: any) => v.type === 'input_text')
                        .map((v: any) => v.text)
                        .join('\n') || '';
                    if (
                      text &&
                      !/^(?:# AGENTS\.md|<environment_context>|<permissions instructions>|<turn_aborted>)/.test(
                        text.trim(),
                      )
                    )
                      title = compact(text);
                  }
                  if (title) break;
                } catch {
                  /* Prefix may end mid-record. */
                }
              }
            const key = createHash('sha256')
              .update(root.toLowerCase() + '\0' + meta.id)
              .digest('hex');
            const entry = {
              key,
              id: meta.id,
              title: title || `Codex 会话 ${meta.id.slice(0, 8)}`,
              cwd: meta.cwd,
              updatedAt,
              archived,
              path: actual,
              meta,
            };
            if (!entries.has(key) || entries.get(key)!.updatedAt < updatedAt) entries.set(key, entry);
          } catch {
            skipped++;
          }
        }
      }),
    );
    this.entries = entries;
    this.indexed = true;
    if (skipped) this.notice = `有 ${skipped} 项记录无法读取或格式不受支持，已跳过。`;
  }
  private entry(key: string) {
    const entry = this.entries.get(key);
    if (!entry) throw new Error('会话列表已变化，请刷新后重新选择');
    return entry;
  }
  private async snapshot(entry: Entry, home: string) {
    const copied = new Set<string>();
    const ancestors: Entry[] = [];
    let total = 0;
    const copy = async (e: Entry, selected: boolean, depth = 0): Promise<void> => {
      if (copied.has(e.id)) throw new Error('会话包含循环历史引用，无法导入');
      if (depth > 64) throw new Error('会话分支层级过深，无法导入');
      copied.add(e.id);
      const actual = await fs.realpath(e.path);
      if (!inside(this.source, actual)) throw new Error('会话文件已移出所选 Codex 目录，请刷新');
      const file = await fs.open(actual, 'r');
      let bytes: Buffer;
      try {
        const stat = await file.stat();
        total += stat.size;
        if (!stat.isFile() || stat.size > MAX_FILE || total > MAX_TOTAL)
          throw new Error('会话记录过大：单文件最多 128 MB，关联历史合计最多 256 MB');
        bytes = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < bytes.length) {
          const r = await file.read(bytes, offset, bytes.length - offset, offset);
          if (!r.bytesRead) throw new Error('会话文件正在变化，请稍后重试');
          offset += r.bytesRead;
        }
      } finally {
        await file.close();
      }
      // Ignore only an incomplete final line while another Codex is appending it.
      const end = bytes.lastIndexOf(10);
      if (end < 0) throw new Error('会话没有完整记录');
      if (end !== bytes.length - 1) {
        try {
          JSON.parse(bytes.subarray(end + 1).toString('utf8'));
          bytes = Buffer.concat([bytes, Buffer.from('\n')]);
        } catch {
          bytes = bytes.subarray(0, end + 1);
        }
      }
      const split = bytes.indexOf(10),
        first = JSON.parse(
          bytes
            .subarray(0, split)
            .toString('utf8')
            .replace(/^\uFEFF/, ''),
        );
      if (first.type !== 'session_meta' || first.payload?.id !== e.id)
        throw new Error('会话标识已变化，请刷新');
      try {
        for (const line of bytes
          .subarray(split + 1)
          .toString('utf8')
          .split('\n'))
          if (line.trim()) JSON.parse(line);
      } catch {
        throw new Error('会话包含损坏的历史记录，无法完整导入');
      }
      const base = first.payload.history_base?.thread_id;
      if (base) {
        const parent = [...this.entries.values()].find((p) => p.id === base);
        if (!parent) throw new Error('此会话依赖的原始分支记录缺失，无法完整导入');
        await copy(parent, false, depth + 1);
      }
      if (selected) {
        first.payload.dynamic_tools = yispaceDynamicTools;
        bytes = Buffer.concat([Buffer.from(JSON.stringify(first) + '\n'), bytes.subarray(split + 1)]);
      }
      // Keep ancestor bytes exactly intact: paginated history contains byte-offset references.
      await fs.writeFile(join(home, 'sessions', basename(e.path)), bytes, { flag: 'wx' });
      if (!selected) ancestors.push(e);
    };
    await fs.mkdir(join(home, 'sessions'), { recursive: true });
    await copy(entry, true);
    return ancestors;
  }
  private async prepare(entry: Entry, home: string, cwd: string, model: string): Promise<Prepared> {
    const ancestors = await this.snapshot(entry, home);
    const runtime = new CodexRuntime({
      executable: this.executable,
      home,
      cwd,
      model,
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: 'local-import-only',
      instructions: 'Imported conversation. Wait for the next explicit user message.',
    });
    this.runtimes.add(runtime);
    try {
      await runtime.initialize();
      // Populate only the isolated copy's index, including imported ancestor rollouts.
      await runtime.request('thread/list', { modelProviders: [], limit: 100 });
      for (const ancestor of ancestors) {
        // Listing repairs metadata only. Materialize each ancestor's turn index in
        // the isolated copy before forking its descendant; otherwise older turns disappear.
        await runtime.request('thread/fork', {
          threadId: ancestor.id,
          path: join(home, 'sessions', basename(ancestor.path)),
          cwd,
          model,
          modelProvider: 'yibot',
          excludeTurns: true,
          deferGoalContinuation: true,
        });
      }
      const result = await runtime.request<{ thread: Thread }>('thread/fork', {
        threadId: entry.id,
        path: join(home, 'sessions', basename(entry.path)),
        cwd,
        model,
        modelProvider: 'yibot',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        excludeTurns: true,
        deferGoalContinuation: true,
      });
      const turns: Turn[] = [];
      let cursor: string | null = null;
      let count = 0;
      const seen = new Set<string>();
      do {
        const page: ThreadTurnsListResponse = await runtime.request<ThreadTurnsListResponse>(
          'thread/turns/list',
          {
            threadId: result.thread.id,
            cursor,
            limit: 20,
            sortDirection: 'asc',
            itemsView: 'full',
          },
        );
        for (const turn of page.data) {
          if (turn.itemsView !== 'full') {
            turn.items = [];
            let itemCursor: string | null = null;
            const itemSeen = new Set<string>();
            do {
              const items: ThreadItemsListResponse = await runtime.request<ThreadItemsListResponse>(
                'thread/items/list',
                {
                  threadId: result.thread.id,
                  turnId: turn.id,
                  cursor: itemCursor,
                  limit: 100,
                  sortDirection: 'asc',
                },
              );
              turn.items.push(...items.data.map((e) => e.item));
              itemCursor = items.nextCursor;
              if (itemCursor && itemSeen.has(itemCursor)) throw new Error('读取会话分页失败');
              if (itemCursor) itemSeen.add(itemCursor);
              if (turn.items.length > 20000) throw new Error('会话记录过多，暂不支持导入');
            } while (itemCursor);
          }
          count += turn.items.length;
          if (count > 30000 || turns.length >= 10000) throw new Error('会话记录过多，暂不支持导入');
          turns.push(turn);
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error('读取会话分页失败');
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (this.disposed) throw new Error('应用正在退出');
      return { runtime, home, thread: result.thread, turns };
    } catch (error) {
      await runtime.close();
      this.runtimes.delete(runtime);
      throw error;
    }
  }
  private async close(prepared: Prepared | undefined) {
    if (prepared) {
      await prepared.runtime.close();
      this.runtimes.delete(prepared.runtime);
    }
  }
  private async cleanup(home: string) {
    if (!inside(this.store.root, home) || home === resolve(this.store.root))
      throw new Error('无效的导入缓存路径');
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
  preview(key: string): Promise<CodexSessionPreview> {
    const current = this.previews.get(key);
    if (current) return current;
    if (this.previews.size >= 2) throw new Error('正在读取会话，请稍后再选择');
    const promise = this.makePreview(key).finally(() => this.previews.delete(key));
    this.previews.set(key, promise);
    return promise;
  }
  private async makePreview(key: string): Promise<CodexSessionPreview> {
    const entry = this.entry(key);
    const home = join(this.store.root, 'import-staging', id());
    let prepared: Prepared | undefined;
    try {
      const cwd = join(home, 'workspace');
      await fs.mkdir(cwd, { recursive: true });
      prepared = await this.prepare(
        entry,
        home,
        cwd,
        this.store.state.provider.defaultModel || BUILTIN_DEFAULT_MODEL,
      );
      const items = prepared.turns.flatMap((t) => t.items);
      const messages = items
        .filter((i) => i.type === 'userMessage' || i.type === 'agentMessage')
        .map((i) => ({
          role: i.type === 'userMessage' ? ('user' as const) : ('assistant' as const),
          text: messageText(i),
        }))
        .filter((m) => m.text.trim());
      const workspaceExists =
        isAbsolute(entry.cwd) &&
        (await fs.stat(entry.cwd).then(
          (s) => s.isDirectory(),
          () => false,
        ));
      return {
        session: this.summary(entry),
        messageCount: messages.length,
        toolCount: items.filter((i) => !['userMessage', 'agentMessage', 'reasoning'].includes(i.type)).length,
        messages: messages.slice(-20).map((m) => ({
          ...m,
          text: m.text.length > 4000 ? m.text.slice(0, 4000) + '\n…（预览已省略，导入保留全文）' : m.text,
        })),
        workspaceExists,
        notice: items.some((i) => i.type === 'userMessage' && i.content.some((p) => p.type !== 'text'))
          ? '历史图片、文件等非文本内容在聊天记录中显示标记，原会话中已保存的上下文会一并保留。'
          : undefined,
      };
    } finally {
      await this.close(prepared);
      await this.cleanup(home);
    }
  }
  async import(
    key: string,
    agentId: string,
    workspace?: string,
    group?: Conversation,
  ): Promise<Conversation> {
    if (this.importing) throw new Error('正在导入会话，请稍候');
    const entry = this.entry(key);
    const existing = this.store.state.conversations.find((c) => c.codexImport?.sourceKey === key);
    if (!group && existing) {
      if (existing.archivedAt)
        this.store.mutate((s) => {
          const c = s.conversations.find((c) => c.id === existing.id)!;
          delete c.archivedAt;
          c.updatedAt = Date.now();
        });
      return this.store.state.conversations.find((c) => c.id === existing.id)!;
    }
    const agent = this.store.state.agents.find((a) => a.id === agentId && !a.deleted);
    if (!agent) throw new Error('请选择接续会话的 AI 伙伴');
    const sourceWorkspaceAvailable =
      group &&
      !workspace &&
      isAbsolute(entry.cwd) &&
      (await fs.stat(entry.cwd).then(
        (s) => s.isDirectory(),
        () => false,
      ));
    const requested = workspace || (!group || sourceWorkspaceAvailable ? entry.cwd : agent.workspace);
    if (
      !isAbsolute(requested) ||
      !(await fs.stat(requested).then(
        (s) => s.isDirectory(),
        () => false,
      ))
    )
      throw new Error('原工作目录已不存在，请选择可用的工作目录');
    const cwd = await fs.realpath(requested),
      conversationId = group?.id ?? id();
    const home = join(this.store.root, 'runtime', conversationId, agent.id);
    let prepared: Prepared | undefined,
      committed = false;
    if (this.importing) throw new Error('正在导入会话，请稍候');
    this.importing = true;
    try {
      prepared = await this.prepare(
        entry,
        home,
        cwd,
        agent.model || this.store.state.provider.defaultModel || BUILTIN_DEFAULT_MODEL,
      );
      const history = convertHistory(prepared.turns, conversationId, agent, cwd, this.store.state);
      if (!history.messages.length) throw new Error('此会话没有可导入的聊天消息');
      await this.close(prepared);
      const threadId = prepared.thread.id;
      const result = this.store.mutate((s) => {
        if ((group?.members ?? [agentId]).some((id) => !s.agents.some((a) => a.id === id && !a.deleted)))
          throw new Error('所选 AI 伙伴已被删除');
        const c: Conversation = {
          id: conversationId,
          kind: 'direct',
          name: entry.title,
          avatar: agent.avatar,
          members: [agent.id],
          leaderId: agent.id,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          readSeq: history.messages.length,
          ...group,
          workspace: group && !workspace && !sourceWorkspaceAvailable ? undefined : cwd,
          codexImport: { sourceKey: key, sourceId: entry.id, agentId: agent.id, importedAt: Date.now() },
        };
        s.conversations.push(c);
        s.messages.push(...history.messages);
        s.runs.push(...history.runs);
        s.traces.push(...history.traces);
        const info = systemMessage(
          s,
          c.id,
          `已从 Codex 导入 ${history.messages.length} 条历史消息。原会话保留，此处独立继续；工作目录：${cwd}。历史图片与附件显示为标记。`,
        );
        c.readSeq = info.seq;
        s.mappings.push({
          id: queueId(c.id, agent.id),
          conversationId: c.id,
          agentId: agent.id,
          threadId,
          fingerprint: this.fingerprint(c.id, agent.id, s),
          lastSeq: info.seq,
        });
        return c;
      });
      committed = true;
      return result;
    } finally {
      await this.close(prepared);
      if (!committed) await this.cleanup(home);
      this.importing = false;
    }
  }
  dispose() {
    this.disposed = true;
    for (const runtime of this.runtimes) void runtime.close();
  }
}

export function convertHistory(
  turns: Turn[],
  conversationId: string,
  agent: Agent,
  cwd: string,
  state: AppState,
) {
  const messages: Message[] = [],
    runs: Run[] = [],
    traces: Trace[] = [];
  const profile = userProfile(state.settings);
  let seq = 0;
  for (const turn of turns) {
    const runId = id(),
      at = turn.startedAt ? turn.startedAt * 1000 : Date.now();
    runs.push({
      id: runId,
      conversationId,
      agentId: agent.id,
      status: turn.status === 'failed' ? 'failed' : turn.status === 'completed' ? 'completed' : 'interrupted',
      model: agent.model,
      reasoningEffort: agent.reasoningEffort || DEFAULT_REASONING_EFFORT,
      workspace: cwd,
      turnId: turn.id,
      startedAt: at,
      updatedAt: turn.completedAt ? turn.completedAt * 1000 : at,
      activeTools: [],
      permissionMode: 'full',
    });
    for (const item of turn.items) {
      if (item.type === 'userMessage' || item.type === 'agentMessage') {
        const text = messageText(item);
        if (!text.trim()) continue;
        const user = item.type === 'userMessage';
        messages.push({
          id: id(),
          conversationId,
          seq: ++seq,
          sender: user ? 'user' : 'agent',
          senderId: user ? 'user' : agent.id,
          senderName: user ? profile.name : agent.name,
          avatar: user ? profile.avatar : agent.avatar,
          text,
          createdAt: item.startedAtMs || at,
          kind: 'text',
          attachments: [],
          mentions: [],
          runId: user ? undefined : runId,
          runtimeItemId: user ? undefined : item.id,
        });
      } else {
        const reasoning = item.type === 'reasoning';
        const detail = reasoning
          ? item.summary.join('\n')
          : item.type === 'commandExecution'
            ? `${item.command}\n${item.aggregatedOutput || ''}\n${item.exitCode !== null ? `exitCode: ${item.exitCode}` : ''}`
            : item.type === 'fileChange'
              ? fileChangeDetail(item)
              : item.type === 'plan'
                ? item.text
                : JSON.stringify(item, null, 2);
        if (!detail) continue;
        traces.push({
          id: id(),
          runId,
          at: item.startedAtMs || at,
          afterMessageSeq: seq,
          kind: reasoning ? 'reasoning' : 'tool',
          title: item.type,
          detail:
            detail.length > 24000
              ? detail.slice(0, 24000) + '\n…（历史工具输出过长，已折叠保留前 24000 字符）'
              : detail,
          itemId: item.id,
          status:
            'status' in item && ['failed', 'declined'].includes(String(item.status)) ? 'failed' : 'completed',
          toolInfo: toolInfo(item, cwd),
          imported: true,
        });
      }
    }
  }
  return { messages, runs, traces };
}
