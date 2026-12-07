/** Actual local NSIS upgrade, isolated product identity and data. Never a production update claim. */
import { launchTestElectron } from '../tests/e2e/launch-electron.ts';
import { generate } from 'selfsigned';
import { createServer } from 'node:https';
import { spawn } from 'node:child_process';
import { createReadStream, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { CodexRuntime } from '../dist-test/codex-runtime.cjs';

const root = resolve('.local/升级 验证');
mkdirSync(root, { recursive: true });
const oldDir = join(root, 'old');
const newDir = join(root, 'new');
const installDir = join(root, '安装 YiSpace');
const dataDir = join(root, '用户 数据');
const env = { ...process.env, YISPACE_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;
function run(executable, args, extra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: 'pipe', windowsHide: true, env, ...extra });
    let output = '';
    child.stdout?.on('data', (data) => {
      output += data.toString();
      if (output.length > 12000) output = output.slice(-12000);
    });
    child.stderr?.on('data', (data) => {
      output += data.toString();
    });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve(output) : reject(new Error(`${basename(executable)} exited ${code}\n${output}`)),
    );
  });
}
async function build(version, destination) {
  const installer = join(destination, `YiSpace-${version}-x64-setup.exe`);
  if (process.argv.includes('--reuse') && existsSync(installer)) return installer;
  console.log(`Building isolated upgrade fixture ${version}`);
  await run(process.execPath, [
    'node_modules/electron-builder/out/cli/cli.js',
    '--win',
    'nsis',
    '--x64',
    '--publish',
    'never',
    `--config.extraMetadata.version=${version}`,
    '--config.extraMetadata.name=yispace-upgrade-fixture',
    '--config.appId=cn.yispace.upgrade-fixture',
    '--config.nsis.guid=b65a17f7-fc7f-5e69-942c-7e2969a7a39f',
    '--config.productName=YiSpaceUpgradeTest',
    '--config.nsis.shortcutName=YiSpaceUpgradeTest',
    `--config.nsis.uninstallDisplayName=YiSpaceUpgradeTest ${version}`,
    `--config.directories.output=${destination}`,
    '--config.nsis.createDesktopShortcut=false',
    '--config.nsis.createStartMenuShortcut=false',
  ]);
  return installer;
}
const waitFor = async (predicate, timeout = 60000) => {
  const at = Date.now();
  while (!(await predicate())) {
    if (Date.now() - at > timeout) throw new Error('Upgrade fixture timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
};
let application;
let server;
let runtime;
try {
  const oldInstaller = await build('0.0.9', oldDir);
  const newInstaller = await build('0.1.0', newDir);
  const certificate = generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    algorithm: 'sha256',
    days: 1,
    extensions: [
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
        ],
      },
    ],
  });
  let broken = false;
  let corrupt = false;
  let requests = 0;
  const manifest = readFileSync(join(newDir, 'latest.yml'), 'utf8');
  server = createServer({ key: certificate.private, cert: certificate.cert }, (req, res) => {
    requests++;
    const path = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
    if (broken) {
      res.writeHead(503);
      res.end('fixture unavailable');
      return;
    }
    if (path.endsWith('/releases.atom')) {
      res.setHeader('Content-Type', 'application/atom+xml');
      res.end(
        '<feed><entry><title>Upgrade fixture</title><link href="https://github.com/ccnetcore/yi-space/releases/tag/v0.1.0"/><content>Isolated upgrade fixture.</content></entry></feed>',
      );
      return;
    }
    if (path.endsWith('/releases/latest')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tag_name: 'v0.1.0' }));
      return;
    }
    if (basename(path) === 'latest.yml') {
      res.setHeader('Content-Type', 'text/yaml');
      res.end(
        corrupt
          ? manifest.replace(/sha512: .*/g, `sha512: ${Buffer.alloc(64).toString('base64')}`)
          : manifest,
      );
      return;
    }
    const file = join(newDir, basename(path));
    if (!existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader('Content-Length', statSync(file).size);
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://127.0.0.1:${server.address().port}`;
  console.log('Installing old fixture in Chinese + space path');
  // NSIS requires /D last and unquoted in its raw command line. The validated test directory has no quotes.
  if (installDir.includes('"')) throw new Error('Invalid fixture path');
  await run(oldInstaller, ['/S', `/D=${installDir}`], { windowsVerbatimArguments: true });
  const exe = join(installDir, 'YiSpaceUpgradeTest.exe');
  await waitFor(() => existsSync(exe));
  application = await launchTestElectron({ executablePath: exe, args: ['--ignore-certificate-errors'], env });
  let page = await application.firstWindow();
  await page.waitForSelector('.onboarding, .app-shell');
  const call = (method, input) =>
    page.evaluate(({ method, input }) => window.yispace.call(method, input), { method, input });
  let snapshot = await call('snapshot');
  if (snapshot.appVersion !== '0.0.9') throw new Error('Old fixture version not installed');
  await call('data.clear', { confirmation: '清除 YiSpace 本地记录' });
  await call('onboard.skip');
  const agent = await call('agent.save', {
    name: '升级保留联系人',
    avatar: '🌿',
    description: 'upgrade fixture',
    personality: '保留此记录',
    model: '',
    workspace: '',
    memoryEnabled: true,
  });
  const conversation = await call('conversation.direct', agent.id);
  await call('memory.save', {
    agentId: agent.id,
    conversationId: conversation.id,
    text: '升级应保留这条记忆',
    source: 'upgrade fixture',
    enabled: true,
  });
  writeFileSync(join(agent.workspace, '用户工作.txt'), 'must survive upgrade');
  // Redirect only this isolated fixture's GitHub requests. Production has no source override.
  await application.evaluate(({ session }, fixtureUrl) => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['https://github.com/ccnetcore/yi-space/*'] },
      (details, callback) => {
        const request = new URL(details.url);
        callback({ redirectURL: `${fixtureUrl}${request.pathname}${request.search}` });
      },
    );
  }, url);
  broken = true;
  let downloadFailure = false;
  try {
    const result = await call('update.check');
    downloadFailure = result.status === 'error';
  } catch {
    downloadFailure = true;
  }
  if (!downloadFailure || (await call('snapshot')).agents.length !== 1)
    throw new Error('Unavailable source broke the old application');
  broken = false;
  corrupt = true;
  await call('update.check');
  let checksumRejected = false;
  try {
    const result = await call('update.download');
    checksumRejected = result.status === 'error';
  } catch {
    checksumRejected = true;
  }
  if (!checksumRejected) throw new Error('Corrupt SHA512 metadata was not rejected');
  corrupt = false;
  await call('update.check');
  await call('update.download');
  snapshot = await call('snapshot');
  if (snapshot.update.status !== 'downloaded') throw new Error('Update did not download and validate');
  console.log('HTTPS download + SHA512 passed; installing update through actual updater');
  // Prevent the updater's new process from competing for Playwright's debug port; relaunch below after replacement.
  await call('update.install');
  await new Promise((r) => setTimeout(r, 10000));
  await application.close().catch(() => {});
  application = undefined;
  // quitAndInstall starts the replacement. Close only this exact installed fixture process before the verification launch.
  const psPath = join(root, 'close-fixture.ps1');
  writeFileSync(
    psPath,
    `\uFEFFGet-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${exe.replaceAll("'", "''")}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }\n`,
    'utf16le',
  );
  await run('powershell.exe', ['-NoProfile', '-File', psPath]);
  application = await launchTestElectron({ executablePath: exe, args: ['--ignore-certificate-errors'], env });
  page = await application.firstWindow();
  await page.waitForSelector('.onboarding, .app-shell');
  snapshot = await call('snapshot');
  if (
    snapshot.appVersion !== '0.1.0' ||
    snapshot.agents.length !== 1 ||
    snapshot.memories.length !== 1 ||
    readFileSync(join(agent.workspace, '用户工作.txt'), 'utf8') !== 'must survive upgrade'
  )
    throw new Error('Version/data preservation check failed');
  runtime = new CodexRuntime({
    executable: join(installDir, 'resources/codex/x86_64-pc-windows-msvc/bin/codex.exe'),
    home: join(root, '打包 运行时'),
    cwd: join(root, '打包 工作目录'),
    model: 'fixture',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'fixture-only',
    instructions: 'Do not request a model.',
  });
  await runtime.initialize();
  await runtime.close();
  runtime = undefined;
  const versions = await application.evaluate(() => process.versions);
  const report = {
    at: new Date().toISOString(),
    fixture: true,
    productionUpdateVerified: false,
    oldVersion: '0.0.9',
    newVersion: snapshot.appVersion,
    https: true,
    requests,
    checksumRejected,
    unavailableSourceHandled: downloadFailure,
    downloadAndInstall: true,
    contactsPreserved: true,
    memoriesPreserved: true,
    workFilesPreserved: true,
    bundledRuntimeStarts: true,
    chineseAndSpaceInstallPath: true,
    versions,
    installerSha256: createHash('sha256').update(readFileSync(newInstaller)).digest('hex'),
  };
  mkdirSync('docs/verification', { recursive: true });
  writeFileSync('docs/verification/upgrade.json', JSON.stringify(report, null, 2));
  console.log(report);
  await call('app.quit');
  await application.close().catch(() => {});
  application = undefined;
  const uninstaller = join(installDir, 'Uninstall YiSpaceUpgradeTest.exe');
  if (existsSync(uninstaller)) await run(uninstaller, ['/S']);
} finally {
  await runtime?.close();
  await application?.close().catch(() => {});
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
