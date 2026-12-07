import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CodexRuntime } from '../src/main/runtime/codex-runtime';
import { CODEX_RUNTIME_VERSION } from '../src/shared/client-identity';
async function main() {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 中文 空格 '));
  const runtime = new CodexRuntime({
    executable: resolve('node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'),
    home: join(root, '运行时 状态'),
    cwd: join(root, '工作 目录'),
    model: 'unconfigured-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'local-smoke-placeholder',
    instructions: 'Local protocol smoke test. Do not perform network/model requests.',
  });
  try {
    runtime.onEvent = (event) => console.log('runtime event', event);
    await runtime.initialize();
    const thread = await runtime.request('thread/start', {
      cwd: join(root, '工作 目录'),
      model: 'unconfigured-model',
      modelProvider: 'yibot',
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    });
    const turn = await runtime.request('turn/start', {
      threadId: thread.thread.id,
      input: [{ type: 'text', text: 'Local unavailable-endpoint probe.', text_elements: [] }],
    });
    try {
      await runtime.request('turn/interrupt', { threadId: thread.thread.id, turnId: turn.turn.id });
    } catch (error) {
      console.log('Cancel boundary:', String(error));
    }
    await new Promise((r) => setTimeout(r, 300));
    const resumed = await runtime.request('thread/resume', {
      threadId: thread.thread.id,
      excludeTurns: true,
    });
    const report = {
      at: new Date().toISOString(),
      runtime: CODEX_RUNTIME_VERSION,
      initialize: true,
      startThread: !!thread.thread.id,
      resume: resumed.thread.id === thread.thread.id,
      chineseAndSpacePaths: true,
      realModelRequest: 'NOT VERIFIED: no API key/model supplied',
    };
    mkdirSync('docs/verification', { recursive: true });
    writeFileSync('docs/verification/runtime-smoke.json', JSON.stringify(report, null, 2));
    console.log(report);
  } finally {
    await runtime.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
