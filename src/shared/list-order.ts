type ListEntry = { id: string; listOrder?: number };

export function compareListOrder(left: ListEntry, right: ListEntry) {
  return (left.listOrder ?? -1) - (right.listOrder ?? -1);
}

export function moveListEntry(entries: ListEntry[], id: string, targetId: string) {
  const from = entries.findIndex((entry) => entry.id === id);
  const to = entries.findIndex((entry) => entry.id === targetId);
  if (from < 0 || to < 0) throw new Error('列表已变更，请在同一分组内重新拖动');
  if (from === to) return;
  const ordered = entries.slice();
  ordered.splice(to, 0, ...ordered.splice(from, 1));
  ordered.forEach((entry, index) => {
    entry.listOrder = index;
  });
}
