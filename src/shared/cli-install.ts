export const cliInstallArgs = {
  tmeet: ['install', '-g', '@tencentcloud/tmeet@latest'],
  cli: ['install', '-g', '@larksuite/cli'],
  im: ['exec', '--yes', '--package=skills', '--', 'skills', 'add', 'https://open.feishu.cn', '-g', '--skill', 'lark-im', 'lark-shared', '-y'],
};
