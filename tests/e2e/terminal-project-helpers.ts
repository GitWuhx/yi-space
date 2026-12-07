import type { Locator, Page } from '@playwright/test';
export async function createProject(page: Page, name: string, path: string) {
  await page.getByRole('button', { name: '新增项目', exact: true }).click();
  const form = page.getByRole('dialog', { name: '新增项目' });
  await form.getByLabel('项目名称').fill(name);
  await form.getByLabel('工作目录').fill(path);
  await form.getByRole('button', { name: '创建项目' }).click();
}
export async function projectChoice(page: Page, project: string, group: '终端' | '桌面端' | '从终端恢复', engine = 'Codex Cli') {
  await page.getByRole('button', { name: '在' + project + '中新增', exact: true }).click();
  await page
    .getByRole('menu', { name: '项目会话' })
    .getByRole('group', { name: group, exact: true })
    .getByRole('menuitem', { name: engine, exact: group !== '桌面端' })
    .click();
}

export async function hoverDockGuide(page: Page, tab: Locator, pane: Locator, side: string, scope: 'pane' | 'workspace' = 'pane') {
  const from = await tab.boundingBox();
  const surface = await pane.locator('.dock-surface').boundingBox();
  if (!from || !surface) throw Error('Missing drag source or destination pane');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  // Cross Chromium's drag threshold on the tab before entering the destination.
  await page.mouse.move(from.x + from.width / 2 + 9, from.y + from.height / 2, { steps: 3 });
  const x = surface.x + surface.width / 2;
  const y = surface.y + surface.height / 2;
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.move(x + 1, y);
  const container = scope === 'workspace' ? page.locator('.workspace-dock') : pane;
  const guide = container.locator(`.dock-guides-${scope} [data-dock-side="${side}"]`);
  await guide.waitFor();
  const bounds = await guide.boundingBox();
  if (!bounds) throw Error('Missing dock guide');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 3 });
  await page.mouse.move(bounds.x + bounds.width / 2 + 1, bounds.y + bounds.height / 2);
  return guide;
}
