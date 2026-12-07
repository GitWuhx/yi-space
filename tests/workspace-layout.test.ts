import { expect, it } from 'vitest';
import { dockTab, emptyLayout, groups, resizeSplit, syncLayout } from '../src/renderer/workspace-layout';

it('nests splits, resizes the target split and collapses empty groups when tabs are combined', () => {
  const initial = syncLayout(emptyLayout(), ['a', 'b', 'c'], 'a');
  const right = dockTab(initial, 'b', 'main', 'right');
  const bottom = dockTab(right, 'c', right.focus, 'bottom');
  expect(groups(bottom.root).map(group => group.tabs)).toEqual([['a'], ['b'], ['c']]);
  if ('tabs' in bottom.root || 'tabs' in bottom.root.second) throw Error('Expected nested splits');
  expect(bottom.root.axis).toBe('row');
  expect(bottom.root.second.axis).toBe('column');
  const resized = resizeSplit(bottom.root, bottom.root.second.id, 0.65);
  expect(resized).toMatchObject({ ratio: 0.5, second: { ratio: 0.65 } });
  const combined = dockTab(bottom, 'c', right.focus, 'center', 'b');
  expect(groups(combined.root).map(group => group.tabs)).toEqual([['a'], ['c', 'b']]);
  const closed = syncLayout(combined, ['a'], 'a');
  expect(closed.root).toMatchObject({ tabs: ['a'], active: 'a' });
  expect(dockTab(closed, 'a', closed.focus, 'left')).toBe(closed);
});

it('restores only open tabs, retaining the selection in each group and opening new tabs in the focused group', () => {
  const initial = syncLayout(emptyLayout(), ['one', 'two', 'file'], 'one');
  const split = dockTab(initial, 'two', 'main', 'left');
  const sessions = syncLayout(split, ['one', 'two']);
  const restored = syncLayout(JSON.parse(JSON.stringify(sessions)), ['one', 'two', 'three'], 'three');
  expect(groups(restored.root).map(group => [group.tabs, group.active])).toEqual([
    [['two', 'three'], 'three'], [['one'], 'one'],
  ]);
});

it('docks at a workspace edge around the remaining layout and removes an empty source pane', () => {
  const initial = syncLayout(emptyLayout(), ['a', 'b', 'c', 'd'], 'a');
  const right = dockTab(initial, 'b', 'main', 'right');
  const nested = dockTab(right, 'c', right.focus, 'bottom');
  const outer = dockTab(nested, 'c', undefined, 'bottom');
  expect(outer.root).toMatchObject({
    axis: 'column',
    first: { axis: 'row', first: { tabs: ['a', 'd'] }, second: { tabs: ['b'] } },
    second: { tabs: ['c'], active: 'c', id: outer.focus },
  });
  const only = syncLayout(initial, ['a']);
  expect(dockTab(only, 'a', undefined, 'left')).toBe(only);
});
