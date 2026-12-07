export type DockSide = 'center' | 'left' | 'right' | 'top' | 'bottom';
export type TabGroup = { id: string; tabs: string[]; active?: string };
export type DockNode = TabGroup | {
  id: string; axis: 'row' | 'column'; ratio: number; first: DockNode; second: DockNode;
};
export type DockLayout = { root: DockNode; focus: string };

export function groups(node: DockNode): TabGroup[] {
  return 'tabs' in node ? [node] : [...groups(node.first), ...groups(node.second)];
}

function changeGroups(node: DockNode, change: (group: TabGroup) => DockNode | undefined): DockNode | undefined {
  if ('tabs' in node) return change(node);
  const first = changeGroups(node.first, change);
  const second = changeGroups(node.second, change);
  return first && second ? { ...node, first, second } : first ?? second;
}

export function emptyLayout(): DockLayout {
  return { root: { id: 'main', tabs: [] }, focus: 'main' };
}

// Keep each open tab in exactly one group. New tabs open beside the current tab.
export function syncLayout(layout: DockLayout, keys: string[], selected?: string): DockLayout {
  const live = new Set(keys);
  const seen = new Set<string>();
  const updated = changeGroups(layout.root, group => {
    const tabs = group.tabs.filter(key => live.has(key) && !seen.has(key));
    for (const key of tabs) seen.add(key);
    return { ...group, tabs, active: tabs.includes(group.active ?? '') ? group.active : tabs[0] };
  })!;
  const panes = groups(updated);
  const target = panes.find(g => g.id === layout.focus) ?? panes[0];
  for (const key of keys) if (!seen.has(key)) target.tabs.push(key);
  const owner = panes.find(g => selected && g.tabs.includes(selected));
  if (owner) owner.active = selected;
  const root = changeGroups(updated, g => g.tabs.length ? { ...g, active: g.active ?? g.tabs[0] } : undefined);
  if (!root) return emptyLayout();
  return { root, focus: owner?.id ?? groups(root).find(g => g.id === layout.focus)?.id ?? groups(root)[0].id };
}

function splitWithTab(remaining: DockNode, group: TabGroup, side: Exclude<DockSide, 'center'>): DockNode {
  const before = side === 'left' || side === 'top';
  return {
    id: crypto.randomUUID(), axis: side === 'top' || side === 'bottom' ? 'column' : 'row', ratio: 0.5,
    first: before ? group : remaining, second: before ? remaining : group,
  };
}

// An outer guide splits the entire remaining workspace after the source tab has been removed.
export function dockTab(layout: DockLayout, key: string, target: string | undefined, side: DockSide, at?: string): DockLayout {
  const panes = groups(layout.root);
  const source = panes.find(g => g.tabs.includes(key));
  const dest = panes.find(g => g.id === target);
  if (!source || key === at || (target !== undefined && !dest) || (!dest && side === 'center') ||
      (side !== 'center' && source === dest && source.tabs.length === 1)) return layout;

  const paneId = side === 'center' ? dest!.id : crypto.randomUUID();
  const added = { id: paneId, tabs: [key], active: key };
  const root = changeGroups(layout.root, group => {
    if (group !== source && group !== dest) return group;
    const tabs = group.tabs.filter(t => t !== key);
    if (group === dest && side === 'center') {
      const index = at ? group.tabs.indexOf(at) : -1;
      tabs.splice(index < 0 ? tabs.length : index, 0, key);
      return { ...group, tabs, active: key };
    }
    if (!tabs.length) return undefined;
    const remaining = { ...group, tabs, active: group.active === key ? tabs[0] : group.active };
    return group === dest && side !== 'center' ? splitWithTab(remaining, added, side) : remaining;
  });
  if (!root) return layout;
  if (!dest && side !== 'center') return { root: splitWithTab(root, added, side), focus: paneId };
  return { root, focus: paneId };
}

export function resizeSplit(node: DockNode, id: string, ratio: number): DockNode {
  if ('tabs' in node) return node;
  if (node.id === id) return { ...node, ratio: Math.max(0.12, Math.min(0.88, ratio)) };
  return { ...node, first: resizeSplit(node.first, id, ratio), second: resizeSplit(node.second, id, ratio) };
}
