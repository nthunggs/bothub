// Kéo thả đổi chỗ trong danh sách: trả danh sách mới sau khi thả phần tử `from` lên vị trí của `to`.
export function reorder<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}
