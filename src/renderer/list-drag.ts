import type { DragEvent } from 'react';

export function listDrag(group: string, id: string, move: (id: string, targetId: string) => void) {
  const type = `application/x-yispace-${group}`;
  return {
    draggable: true,
    onDragStart(event: DragEvent) {
      event.dataTransfer.setData(type, id);
      event.dataTransfer.effectAllowed = 'move';
    },
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes(type)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    },
    onDrop(event: DragEvent) {
      const dragged = event.dataTransfer.getData(type);
      if (!dragged) return;
      event.preventDefault();
      if (dragged !== id) move(dragged, id);
    },
  };
}
