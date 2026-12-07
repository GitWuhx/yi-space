import { _electron } from '@playwright/test';

export async function launchTestElectron(options: Parameters<typeof _electron.launch>[0]) {
  const application = await _electron.launch(options);
  await application.evaluate(({ dialog }) => {
    // Native Electron dialogs are outside Playwright's renderer dialog events.
    dialog.showMessageBox = new Proxy(dialog.showMessageBox, {
      apply(original, receiver, args) {
        const options = args.at(-1) as Electron.MessageBoxOptions;
        const stop = options.buttons?.indexOf('停止后退出') ?? -1;
        if (options.title === '任务仍在运行' && stop >= 0) {
          return Promise.resolve({ response: stop, checkboxChecked: false });
        }
        return Reflect.apply(original, receiver, args);
      },
    });
  });
  return application;
}
