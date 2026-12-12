// Chrome mới trả Promise từ scrollIntoView, scrollTo, scrollBy. Effect viết dạng `useEffect(() => el.scrollIntoView())` trả Promise đó cho React,
// React coi là hàm dọn dẹp và gọi ở lần chạy sau: "... is not a function", sập cả màn hình (lỗi mất trang ở màn tạo đơn 05/12/2026).
// Bài kiểm này quét mã giao diện: effect gọi hàm cuộn phải có thân trong ngoặc nhọn.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../web/src');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

describe('effect của giao diện', () => {
  it('không trả về kết quả của hàm cuộn (scrollIntoView, scrollTo, scrollBy)', () => {
    const bad: string[] = [];
    for (const f of files(root)) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (/use(Layout)?Effect\(\s*\(\)\s*=>\s*[^{(\s][^\n]*\.scroll(IntoView|To|By)\(/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
