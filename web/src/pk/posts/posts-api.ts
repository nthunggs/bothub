// Tải CSV của bài: gọi bằng fetch để báo được lỗi quyền (403/404) thay vì mở trang JSON.
export async function downloadPostCsv(pageId: number, ref: string, kind: 'phones' | 'comments'): Promise<void> {
  const qs = new URLSearchParams({ page_id: String(pageId), ref, kind });
  const res = await fetch(`/api/pk/posts/export?${qs.toString()}`, { headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' });
  if (!res.ok) {
    let msg = 'Có lỗi, thử lại sau';
    try {
      const d = (await res.json()) as { error?: unknown };
      if (typeof d.error === 'string') msg = d.error;
    } catch {
      // Không phải JSON
    }
    throw new Error(msg);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `${kind}.csv`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
