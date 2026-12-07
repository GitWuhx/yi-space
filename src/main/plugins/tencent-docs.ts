import { z } from 'zod';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { DynamicToolFunctionSpec } from '../runtime/protocol/v2/DynamicToolFunctionSpec';
import { toolResult, type PluginTools } from './plugin-tools';

const endpoint = 'https://docs.qq.com/openapi/mcp';
export class DocsTools implements PluginTools {
  private client = new Client({ name: 'YiSpace', version: '0.4' });
  private catalog = new Map<string, Tool>();
  constructor(
    private token: () => string,
    private url = endpoint,
  ) {}
  async open(signal?: AbortSignal) {
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      fetch: async (input, init) => {
        if (String(input) !== this.url) throw new Error('腾讯文档 MCP 地址无效。');
        const headers = new Headers(init?.headers);
        headers.set('Authorization', this.token());
        return fetch(input, { ...init, headers, redirect: 'error' });
      },
    });
    await this.client.connect(transport, { signal, timeout: 15000 });
    this.catalog.clear();
    let cursor: string | undefined;
    do {
      const page = await this.client.listTools({ cursor }, { signal, timeout: 15000 });
      for (const tool of page.tools) this.catalog.set(tool.name, tool);
      cursor = page.nextCursor;
    } while (cursor);
    if (!this.catalog.size) throw new Error('腾讯文档没有返回可用工具。');
    const specs: (DynamicToolFunctionSpec & { type: 'function' })[] = [
      {
        type: 'function',
        name: 'tencent_docs_find_tools',
        description:
          '按关键词或官方工具名查找腾讯文档 MCP 工具，返回精确名称和参数 schema。空关键词分页浏览。',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
          required: ['query'],
          additionalProperties: false,
        },
      },
      {
        type: 'function',
        name: 'tencent_docs_call_tool',
        description: '按查到的官方工具名及其参数调用腾讯文档 MCP。',
        inputSchema: {
          type: 'object',
          properties: { tool: { type: 'string' }, arguments: { type: 'object', additionalProperties: true } },
          required: ['tool', 'arguments'],
          additionalProperties: false,
        },
      },
    ];
    return specs;
  }
  async call(name: string, args: Record<string, unknown>) {
    this.token(); // Selection or credentials may have changed after discovery.
    if (name === 'tencent_docs_find_tools') {
      const { query, offset } = z
        .object({ query: z.string().max(256), offset: z.number().int().nonnegative().default(0) })
        .parse(args);
      const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
      const matches = [...this.catalog.values()]
        .filter((t) => words.every((w) => (t.name + ' ' + (t.description ?? '')).toLowerCase().includes(w)))
        .sort((a, b) => Number(b.name === query) - Number(a.name === query));
      return toolResult({
        total: matches.length,
        nextOffset: matches.length > offset + 8 ? offset + 8 : null,
        tools: matches
          .slice(offset, offset + 8)
          .map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    }
    const data = z.object({ tool: z.string(), arguments: z.record(z.string(), z.unknown()) }).parse(args);
    if (name !== 'tencent_docs_call_tool' || !this.catalog.has(data.tool))
      throw new Error('未找到此腾讯文档工具。');
    const result = await this.client.callTool({ name: data.tool, arguments: data.arguments });
    return toolResult(result, !result.isError);
  }
  close() {
    return this.client.close();
  }
}
export class TencentDocs {
  constructor(
    private read: () => string,
    private save: (value: string) => void,
  ) {}
  async configure(token: string, signal: AbortSignal) {
    await this.verify(signal, token);
    signal.throwIfAborted();
    this.save(token);
  }
  async verify(signal: AbortSignal, token = this.read()) {
    if (!token) throw new Error('请填写腾讯文档个人 Token。');
    const session = new DocsTools(() => token);
    try {
      await session.open(signal);
    } catch {
      throw new Error('无法连接腾讯文档，请核对个人 Token 和网络连接。');
    } finally {
      await session.close().catch(() => {});
    }
  }
  tools(check: () => void) {
    return new DocsTools(() => {
      check();
      return this.read();
    });
  }
  clear() {
    this.save('');
  }
}
