// Gửi ảnh, tệp trong ô soạn: nhận dạng theo nội dung, địa chỉ ký, Meta (tải lên trực tiếp), cầu nối (phụ lục hợp đồng), cờ từng kênh.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-up-'));
process.env.UPLOAD_DIR = dir;
process.env.BRIDGE_SHOPEE_SECRET = 'test-shopee-bridge-secret-0123456789'; // config đọc một lần: đặt trước khi nạp mã

import { bridgeReply } from '../src/channels/bridge/client.js';
import { metaReply } from '../src/channels/meta/send.js';
import {
  cleanFileName, MAX_FILE_BYTES, MAX_IMAGE_BYTES, readStored, removeStored, signedFileUrl, sniffFile, storeFile, sweepOrphanFiles, verifyFileSig,
} from '../src/inbox/attachments.js';
import { attachmentsRefusal, sendErrorNote } from '../src/inbox/send.js';

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const GIF = Buffer.from('GIF89a' + '\0'.repeat(20), 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n', 'latin1');
/** Zip tối giản (không nén) có thư mục trung tâm và mục lục đúng chuẩn, đủ cho bộ đọc. */
function zip(...names: string[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const n of names) {
    const nb = Buffer.from(n);
    const local = Buffer.alloc(30 + nb.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(nb.length, 26);
    nb.copy(local, 30);
    const cen = Buffer.alloc(46 + nb.length);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(nb.length, 28);
    cen.writeUInt32LE(offset, 42);
    nb.copy(cen, 46);
    locals.push(local);
    centrals.push(cen);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const OLE = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
const DOCX = zip('[Content_Types].xml', 'word/document.xml');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 1)]);

describe('nhận dạng tệp theo nội dung', () => {
  it('nhận ảnh và tệp đúng loại, kèm loại và MIME do máy chủ quyết định', () => {
    expect(sniffFile(PNG, 'a.png')).toMatchObject({ ok: true, kind: 'image', mime: 'image/png' });
    expect(sniffFile(JPG, 'a.JPEG')).toMatchObject({ ok: true, kind: 'image', mime: 'image/jpeg' });
    expect(sniffFile(GIF, 'a.gif')).toMatchObject({ ok: true, kind: 'image', mime: 'image/gif' });
    expect(sniffFile(WEBP, 'a.webp')).toMatchObject({ ok: true, kind: 'image', mime: 'image/webp' });
    expect(sniffFile(PDF, 'bao-gia.pdf')).toMatchObject({ ok: true, kind: 'file', mime: 'application/pdf' });
    expect(sniffFile(DOCX, 'a.docx')).toMatchObject({ ok: true, kind: 'file' });
    expect(sniffFile(zip('[Content_Types].xml', 'xl/workbook.xml'), 'a.xlsx')).toMatchObject({ ok: true, kind: 'file', ext: 'xlsx' });
    expect(sniffFile(zip('[Content_Types].xml', 'ppt/slides/slide1.xml'), 'a.pptx')).toMatchObject({ ok: true, kind: 'file' });
    expect(sniffFile(Buffer.from('a,b\n1,2\nđ,ê\n'), 'a.csv')).toMatchObject({ ok: true, kind: 'file' });
  });
  it('từ chối nội dung không khớp đuôi: tệp chạy đổi đuôi, ảnh đổi đuôi pdf, docx đổi đuôi xlsx', () => {
    expect(sniffFile(EXE, 'a.pdf').ok).toBe(false);
    expect(sniffFile(EXE, 'a.png').ok).toBe(false);
    expect(sniffFile(PNG, 'a.pdf').ok).toBe(false);
    expect(sniffFile(DOCX, 'a.xlsx').ok).toBe(false);
    // Zip tuỳ ý có chữ "word/" ở đâu đó, hay thiếu [Content_Types].xml, không phải tài liệu Office
    expect(sniffFile(zip('word/document.xml'), 'a.docx').ok).toBe(false);
    expect(sniffFile(zip('evil.exe', 'x/word/document.xml'), 'a.docx').ok).toBe(false);
    expect(sniffFile(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('word/ xl/ ppt/'), Buffer.alloc(30)]), 'a.docx').ok).toBe(false);
    // Định dạng Office cũ (vỏ OLE, lẫn được với MSI) không nhận
    for (const n of ['a.doc', 'a.xls', 'a.ppt', 'a.msi']) expect(sniffFile(OLE, n).ok, n).toBe(false);
    expect(sniffFile(PDF, 'a.exe').ok).toBe(false);
    expect(sniffFile(Buffer.from('<svg onload=alert(1)>'), 'a.svg').ok).toBe(false);
    expect(sniffFile(Buffer.from('<svg/>'), 'a.png').ok).toBe(false);
    expect(sniffFile(Buffer.from([0x61, 0x00, 0x62]), 'a.txt').ok).toBe(false); // có byte 0
    expect(sniffFile(zip('evil.bin'), 'a.docx').ok).toBe(false);
    expect(sniffFile(Buffer.alloc(0), 'a.png').ok).toBe(false);
  });
  it('giới hạn dung lượng: ảnh 8 MB, tệp 25 MB', () => {
    expect(sniffFile(Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]), 'a.png')).toMatchObject({ ok: false, error: expect.stringContaining('8 MB') });
    expect(sniffFile(Buffer.concat([PDF, Buffer.alloc(MAX_FILE_BYTES)]), 'a.pdf')).toMatchObject({ ok: false, error: expect.stringContaining('25 MB') });
    expect(sniffFile(Buffer.concat([PDF, Buffer.alloc(MAX_IMAGE_BYTES + 1)]), 'a.pdf').ok).toBe(true);
  });
  it('tên hiển thị bỏ đường dẫn và ký tự điều khiển', () => {
    expect(cleanFileName('../../etc/passwd')).toBe('passwd');
    expect(cleanFileName('C:\\x\\báo giá "mới".pdf')).toBe('báo giá mới.pdf');
    expect(cleanFileName('a\r\nb.png')).toBe('ab.png');
    expect(cleanFileName('')).toBe('tep');
    // Ký tự đảo chiều chữ và ký tự vô hình: "photo\u202Egpj.exe" hiển thị như "photoexe.jpg"
    expect(cleanFileName('photo\u202Egpj.exe')).toBe('photogpj.exe');
    expect(cleanFileName('a\u2066b\u2069c\u200Bd\u0085e.png')).toBe('abcde.png');
    expect(cleanFileName(`${'x'.repeat(300)}.pdf`).length).toBeLessThanOrEqual(120);
    expect(cleanFileName(`${'x'.repeat(300)}.pdf`).endsWith('.pdf')).toBe(true);
  });
});

describe('lưu trên đĩa', () => {
  it('lưu, đọc lại đúng nội dung, tên trên đĩa không dùng tên người gửi; xoá được', async () => {
    const s = sniffFile(PNG, '../../x.png');
    if (!s.ok) throw new Error('sniff');
    const f = await storeFile(PNG, s, '../../x.png');
    expect(f.name).toBe('x.png');
    expect(f.path).toMatch(/^outgoing\/\d{6}\/[0-9a-f-]{36}\.png$/);
    expect(await readStored(f.path)).toEqual(PNG);
    await removeStored([f]);
    await expect(readStored(f.path)).rejects.toThrow();
  });
  it('đường dẫn thoát ra ngoài thư mục lưu trữ bị chặn', async () => {
    await expect(readStored('../../etc/passwd')).rejects.toThrow();
  });
});

describe('địa chỉ ký ngắn hạn', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const parts = (u: string) => {
    const x = new URL(u);
    return { exp: x.searchParams.get('exp')!, sig: x.searchParams.get('sig')! };
  };
  it('đúng chữ ký, còn hạn thì nhận; sai id, hết hạn, sửa hạn thì từ chối', () => {
    const now = Date.now();
    const url = signedFileUrl(id, now);
    expect(url).toContain(`/files/out/${id}?`);
    const { exp, sig } = parts(url);
    expect(verifyFileSig(id, exp, sig, now)).toBe(true);
    expect(verifyFileSig('11111111-2222-3333-4444-555555555556', exp, sig, now)).toBe(false);
    expect(verifyFileSig(id, exp, sig, now + 11 * 60_000)).toBe(false);
    expect(verifyFileSig(id, String(Number(exp) + 3600), sig, now)).toBe(false);
    expect(verifyFileSig(id, exp, undefined, now)).toBe(false);
    expect(verifyFileSig(id, exp, 'x'.repeat(64), now)).toBe(false);
  });
});

describe('gửi ảnh, tệp qua Meta', () => {
  const cred = { token: 'page-token', facebookPageId: '555' };
  const okFetch = (...bodies: { status?: number; body: unknown }[]) => {
    let i = 0;
    return vi.fn(async () => {
      const b = bodies[Math.min(i++, bodies.length - 1)]!;
      return new Response(JSON.stringify(b.body), { status: b.status ?? 200 });
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  };
  const req = (over: Record<string, unknown> = {}) => ({ platform: 'facebook', account: '100001', conversationExternalId: 'm:psid-9', text: '', ...over });
  const file = (kind: 'image' | 'file', name: string) => {
    const data = kind === 'image' ? PNG : PDF;
    return { kind, name, mime: kind === 'image' ? 'image/png' : 'application/pdf', size: data.length, stream: () => Readable.from([data]) };
  };
  const bodyOf = async (init: RequestInit): Promise<Buffer> => Buffer.from(await new Response(init.body as ReadableStream, { headers: { 'content-type': 'x' } }).arrayBuffer());

  it('chỉ ảnh: một lời gọi Send API dạng tải lên theo luồng (multipart có Content-Length), không gửi tin chữ trống', async () => {
    const f = okFetch({ body: { recipient_id: 'psid-9', message_id: 'm_img' } });
    expect(await metaReply(req({ files: [file('image', 'a.png')] }), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: true, messageId: 'm_img' });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]! as [string, RequestInit & { duplex?: string }];
    expect(url).toMatch(/\/555\/messages$/);
    expect(init.duplex).toBe('half');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer page-token');
    expect(headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=botcs[0-9a-f]{32}$/);
    const raw = await bodyOf(init);
    expect(Number(headers['Content-Length'])).toBe(raw.length);
    const text = raw.toString('latin1');
    expect(text).toContain('name="recipient"\r\n\r\n{"id":"psid-9"}');
    expect(text).toContain('name="message"\r\n\r\n{"attachment":{"type":"image","payload":{"is_reusable":false}}}');
    expect(text).toContain('name="filedata"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n');
    expect(raw.includes(PNG)).toBe(true);
    expect(text.endsWith(`--${headers['Content-Type'].split('boundary=')[1]}--\r\n`)).toBe(true);
  });
  it('chữ rồi từng tệp, mỗi tệp một lời gọi, trả id đầu và mọi id còn lại', async () => {
    const f = okFetch({ body: { message_id: 'm_1' } }, { body: { message_id: 'm_2' } }, { body: { message_id: 'm_3' } });
    expect(await metaReply(req({ text: 'Báo giá ạ', files: [file('image', 'a.png'), file('file', 'bg.pdf')] }), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: true, messageId: 'm_1', extraIds: ['m_2', 'm_3'] });
    expect(f).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String((f.mock.calls[0]![1] as RequestInit).body)).message).toEqual({ text: 'Báo giá ạ' });
    expect((await bodyOf(f.mock.calls[2]![1] as RequestInit)).toString('latin1')).toContain('{"attachment":{"type":"file"');
  });
  it('hỏng giữa chừng: không gửi lại cả tin, báo gửi một phần để nhân viên kiểm', async () => {
    const f = okFetch({ body: { message_id: 'm_1' } }, { status: 400, body: { error: { code: 100 } } });
    expect(await metaReply(req({ text: 'Báo giá', files: [file('file', 'bg.pdf')] }), { credentialFor: async () => cred, fetchFn: f })).toEqual({ ok: false, error: 'partial_sent', retryable: false, unknownOutcome: true });
  });
  it('tệp đầu bị Meta từ chối: lỗi rõ, chưa gửi gì nên không đánh dấu không rõ', async () => {
    const f = okFetch({ status: 400, body: { error: { code: 100 } } });
    expect(await metaReply(req({ files: [file('file', 'bg.pdf')] }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ ok: false, error: 'meta_attachment_rejected', unknownOutcome: false });
  });
  describe('nhóm ảnh', () => {
    const imgs = () => [file('image', 'a.png'), file('image', 'b.png'), file('image', 'c.png')];
    /** Gian đã chọn "Gửi nhóm ảnh" (mặc định của danh mục là gửi từng ảnh) */
    const grp = { ...cred, imageGroupSend: 'group' };
    const kinds = (f: ReturnType<typeof okFetch>) => f.mock.calls.map((c) => String(c[0]).replace(/^.*\/555\//, ''));
    /** Trả lời theo đường gọi: tải lên cấp mã a1, a2, …; gửi tin cấp m_n; `sendFail` làm lượt gửi nhóm (thân JSON có attachments) lỗi */
    const router = (opts: { sendFail?: { status: number; body: unknown }; singleFailAt?: number } = {}) => {
      let up = 0;
      let msg = 0;
      let singles = 0;
      return vi.fn(async (url: unknown, init: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/message_attachments')) return new Response(JSON.stringify({ attachment_id: `a${++up}` }));
        const isGroup = typeof init.body === 'string' && init.body.includes('"attachments"');
        if (isGroup && opts.sendFail) return new Response(JSON.stringify(opts.sendFail.body), { status: opts.sendFail.status });
        if (!isGroup && typeof init.body !== 'string' && opts.singleFailAt === ++singles) return new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 });
        return new Response(JSON.stringify({ message_id: `m_${++msg}` }));
      }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    };

    it('3 ảnh, gian chọn nhóm: 3 lượt tải lên rồi đúng 1 lượt gửi kèm mảng mã', async () => {
      const f = router();
      expect(await metaReply(req({ files: imgs() }), { credentialFor: async () => ({ ...cred, imageGroupSend: 'group' }), fetchFn: f })).toEqual({ ok: true, messageId: 'm_1' });
      expect(kinds(f)).toEqual(['message_attachments', 'message_attachments', 'message_attachments', 'messages']);
      const upBody = (await bodyOf(f.mock.calls[0]![1] as RequestInit)).toString('latin1');
      expect(upBody).toContain('{"attachment":{"type":"image","payload":{"is_reusable":true}}}');
      expect(upBody).toContain('name="filedata"; filename="a.png"');
      expect(JSON.parse(String((f.mock.calls[3]![1] as RequestInit).body))).toEqual({
        recipient: { id: 'psid-9' },
        messaging_type: 'RESPONSE',
        message: { attachments: [1, 2, 3].map((n) => ({ type: 'image', payload: { attachment_id: `a${n}` } })) },
      });
    });
    it('chưa lưu cài đặt (không có giá trị): gửi từng ảnh như mặc định của danh mục, không tải lên trước', async () => {
      const f = router();
      await metaReply(req({ files: imgs() }), { credentialFor: async () => cred, fetchFn: f });
      expect(kinds(f)).toEqual(['messages', 'messages', 'messages']);
    });
    it('gian chọn "Gửi từng ảnh": 3 lượt gửi như cũ, không tải lên trước', async () => {
      const f = router();
      expect(await metaReply(req({ files: imgs() }), { credentialFor: async () => ({ ...cred, imageGroupSend: 'single' }), fetchFn: f })).toEqual({ ok: true, messageId: 'm_1', extraIds: ['m_2', 'm_3'] });
      expect(kinds(f)).toEqual(['messages', 'messages', 'messages']);
      expect((await bodyOf(f.mock.calls[0]![1] as RequestInit)).toString('latin1')).toContain('"payload":{"is_reusable":false}');
    });
    it('1 ảnh, hoặc ảnh bị tệp khác ngắt quãng: không gộp, thứ tự giữ nguyên', async () => {
      const f1 = router();
      await metaReply(req({ files: [file('image', 'a.png')] }), { credentialFor: async () => grp, fetchFn: f1 });
      expect(kinds(f1)).toEqual(['messages']);
      const f2 = router();
      await metaReply(req({ files: [file('image', 'a.png'), file('file', 'bg.pdf'), file('image', 'b.png')] }), { credentialFor: async () => grp, fetchFn: f2 });
      expect(kinds(f2)).toEqual(['messages', 'messages', 'messages']);
    });
    it('chữ + 2 ảnh + 1 tệp: chữ, một tin nhóm, rồi tệp; trả đủ mã để nhận ra tin dội về', async () => {
      const f = router();
      const r = await metaReply(req({ text: 'Báo giá ạ', files: [file('image', 'a.png'), file('image', 'b.png'), file('file', 'bg.pdf')] }), { credentialFor: async () => grp, fetchFn: f });
      expect(r).toEqual({ ok: true, messageId: 'm_1', extraIds: ['m_2', 'm_3'] });
      expect(kinds(f)).toEqual(['messages', 'message_attachments', 'message_attachments', 'messages', 'messages']);
    });
    it('hơn 30 ảnh: chia thành các tin nhóm tối đa 30 ảnh', async () => {
      const f = router();
      const many = Array.from({ length: 32 }, (_, i) => file('image', `${i}.png`));
      await metaReply(req({ files: many }), { credentialFor: async () => grp, fetchFn: f, totalTimeoutMs: 20_000 });
      const sends = f.mock.calls.filter((c) => String(c[0]).endsWith('/messages') && typeof (c[1] as RequestInit).body === 'string').map((c) => JSON.parse(String((c[1] as RequestInit).body)).message.attachments.length);
      expect(sends).toEqual([30, 2]);
    });
    it('lượt gửi nhóm bị Meta từ chối: gửi lại từng ảnh, mỗi ảnh đúng một lần', async () => {
      const f = router({ sendFail: { status: 400, body: { error: { code: 100 } } } });
      expect(await metaReply(req({ files: imgs() }), { credentialFor: async () => grp, fetchFn: f })).toEqual({ ok: true, messageId: 'm_1', extraIds: ['m_2', 'm_3'] });
      expect(kinds(f)).toEqual(['message_attachments', 'message_attachments', 'message_attachments', 'messages', 'messages', 'messages', 'messages']);
      const singles = f.mock.calls.slice(4);
      const names = await Promise.all(singles.map(async (c) => /filename="([^"]+)"/.exec((await bodyOf(c[1] as RequestInit)).toString('latin1'))![1]));
      expect(names).toEqual(['a.png', 'b.png', 'c.png']);
    });
    it('tải lên hỏng: chưa gì tới khách nên gửi từng ảnh, không có lượt gửi nhóm', async () => {
      const f = vi.fn(async (url: unknown, init: RequestInit) => {
        if (String(url).endsWith('/message_attachments')) return new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 });
        expect(typeof init.body).not.toBe('string');
        return new Response(JSON.stringify({ message_id: `m_${f.mock.calls.length}` }));
      }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
      const r = await metaReply(req({ files: imgs() }), { credentialFor: async () => grp, fetchFn: f });
      expect(r.ok).toBe(true);
      expect(f.mock.calls.filter((c) => !String(c[0]).endsWith('/message_attachments'))).toHaveLength(3);
    });
    it('lượt gửi nhóm không rõ kết quả (Meta lỗi 5xx): không gửi lại từng ảnh, tránh khách nhận trùng', async () => {
      const f = router({ sendFail: { status: 500, body: { error: { code: 2 } } } });
      expect(await metaReply(req({ files: imgs() }), { credentialFor: async () => grp, fetchFn: f })).toMatchObject({ ok: false, error: 'meta_temporary', unknownOutcome: true });
      expect(kinds(f).filter((k) => k === 'messages')).toHaveLength(1);
    });
    it('gửi từng ảnh lúc dự phòng hỏng giữa chừng: báo gửi một phần, ảnh đã tới không gửi lại', async () => {
      const f = router({ sendFail: { status: 400, body: { error: { code: 100 } } }, singleFailAt: 2 });
      expect(await metaReply(req({ files: imgs() }), { credentialFor: async () => grp, fetchFn: f })).toEqual({ ok: false, error: 'partial_sent', retryable: false, unknownOutcome: true });
      expect(kinds(f).filter((k) => k === 'messages')).toHaveLength(3); // 1 nhóm + ảnh 1 (tới) + ảnh 2 (lỗi), ảnh 3 không gọi
    });
    it('app khác giữ hội thoại: xin giữ về rồi gửi nhóm lại một lần, không tải lên lại', async () => {
      let sends = 0;
      let uploads = 0;
      const f = vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith('/message_attachments')) return new Response(JSON.stringify({ attachment_id: `a${++uploads}` }));
        if (u.endsWith('/take_thread_control')) return new Response(JSON.stringify({ success: true }));
        return ++sends === 1 ? new Response(JSON.stringify({ error: { code: 100, error_subcode: 2534037 } }), { status: 400 }) : new Response(JSON.stringify({ message_id: 'm_g' }));
      }) as unknown as typeof fetch;
      expect(await metaReply(req({ files: imgs() }), { credentialFor: async () => grp, fetchFn: f })).toEqual({ ok: true, messageId: 'm_g' });
      expect(uploads).toBe(3);
      expect(sends).toBe(2);
    });
  });
  it('hạn chung cho cả lần gửi: hết hạn giữa chừng thì dừng, báo gửi một phần; gọi đang treo cũng bị cắt', async () => {
    const slow = vi.fn(async (_u: unknown, init: RequestInit) => {
      if (slow.mock.calls.length === 1) {
        await new Promise((r) => setTimeout(r, 80));
        return new Response(JSON.stringify({ message_id: 'm_1' }));
      }
      return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const t0 = Date.now();
    expect(await metaReply(req({ text: 'Báo giá', files: [file('file', 'a.pdf'), file('file', 'b.pdf')] }), { credentialFor: async () => cred, fetchFn: slow, totalTimeoutMs: 40 })).toEqual({ ok: false, error: 'partial_sent', retryable: false, unknownOutcome: true });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(slow).toHaveBeenCalledTimes(1); // phần sau không được gọi vì đã quá hạn
  });
  it('quá hạn 24 giờ báo như tin chữ', async () => {
    const f = okFetch({ status: 400, body: { error: { code: 10, error_subcode: 2018278 } } });
    expect(await metaReply(req({ files: [file('image', 'a.png')] }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ ok: false, error: 'meta_outside_window' });
  });
  it('Instagram và bình luận không nhận tệp: lỗi rõ, không gọi Meta', async () => {
    const f = okFetch({ body: {} });
    expect(await metaReply(req({ platform: 'instagram', files: [file('image', 'a.png')] }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ ok: false, error: 'attachments_not_supported' });
    expect(await metaReply(req({ conversationExternalId: 'c:1_2', files: [file('image', 'a.png')] }), { credentialFor: async () => cred, fetchFn: f })).toMatchObject({ ok: false, error: 'attachments_not_supported' });
    expect(f).not.toHaveBeenCalled();
  });
  it('tin chữ thường không đổi: JSON như cũ', async () => {
    const f = okFetch({ body: { message_id: 'm_t' } });
    await metaReply(req({ text: 'Dạ còn ạ' }), { credentialFor: async () => cred, fetchFn: f });
    expect(JSON.parse(String((f.mock.calls[0]![1] as RequestInit).body))).toEqual({ recipient: { id: 'psid-9' }, messaging_type: 'RESPONSE', message: { text: 'Dạ còn ạ' } });
  });
});

describe('cầu nối và cờ từng kênh', () => {
  const base = { source: 'shopee', account: 'shopee_x', conversationId: 'c1', replyToMessageId: null, text: 'Dạ', idempotencyKey: 'k1', sentBy: 'staff' } as const;
  const resp = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('lời gọi có tệp mang trường attachments; không có tệp thì không có trường này', async () => {
    const f = vi.fn(resp(200, { ok: true, message_id: 's1' }));
    await bridgeReply({ ...base }, f as unknown as typeof fetch);
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body))).not.toHaveProperty('attachments');
    const att = [{ type: 'image' as const, name: 'a.png', mime: 'image/png', size: 40, sha256: 'ab', url: 'https://bot.example/files/out/x?exp=1&sig=2' }];
    await bridgeReply({ ...base, attachments: att }, f as unknown as typeof fetch);
    expect(JSON.parse(String((f.mock.calls[1] as unknown as [string, RequestInit])[1].body)).attachments).toEqual(att);
  });
  it('app sàn trả attachments_not_supported thì giữ nguyên mã lỗi', async () => {
    expect(await bridgeReply({ ...base, attachments: [] }, resp(200, { ok: false, error: 'attachments_not_supported', retryable: false }))).toMatchObject({ ok: false, error: 'attachments_not_supported' });
  });
  it('mặc định kênh sàn và Zalo chưa nhận; bật từng nguồn bằng BRIDGE_ATTACHMENTS; Facebook nhận tin nhắn, Instagram và bình luận thì không', () => {
    delete process.env.BRIDGE_ATTACHMENTS;
    expect(attachmentsRefusal('shopee', 'shopee', 'c1')).toBe('Kênh này chưa nhận ảnh, tệp');
    expect(attachmentsRefusal('zalo', 'zalo_oa', 'c1')).toBe('Kênh này chưa nhận ảnh, tệp');
    expect(attachmentsRefusal('tiktok', 'tiktok_shop', 'c1')).toBe('Kênh này chưa nhận ảnh, tệp');
    expect(attachmentsRefusal('meta', 'facebook', 'm:1')).toBeNull();
    expect(attachmentsRefusal('meta', 'facebook', 'c:1_2')).not.toBeNull();
    expect(attachmentsRefusal('meta', 'instagram', 'm:1')).not.toBeNull();
    process.env.BRIDGE_ATTACHMENTS = 'shopee, zalo_oa';
    expect(attachmentsRefusal('shopee', 'shopee', 'c1')).toBeNull();
    expect(attachmentsRefusal('zalo', 'zalo_oa', 'c1')).toBeNull();
    expect(attachmentsRefusal('zalo', 'zalo_personal', 'c1')).not.toBeNull();
    delete process.env.BRIDGE_ATTACHMENTS;
  });
  it('lời nhắn cho nhân viên', () => {
    expect(sendErrorNote('attachments_not_supported')).toBe('kênh này chưa nhận ảnh, tệp');
    expect(sendErrorNote('partial_sent')).toContain('một phần');
  });
});

describe('dọn tệp mồ côi', () => {
  it('xoá tệp cũ không còn dòng nào trỏ tới; giữ tệp còn dùng, tệp mới và tệp lạ', async () => {
    const d = path.join(dir, 'outgoing', '202612');
    mkdirSync(d, { recursive: true });
    const ids = ['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000003'];
    const old = Date.now() / 1000 - 7200;
    for (const id of ids.slice(0, 2)) {
      writeFileSync(path.join(d, `${id}.png`), PNG);
      utimesSync(path.join(d, `${id}.png`), old, old);
    }
    writeFileSync(path.join(d, `${ids[2]}.png`), PNG); // mới ghi: có thể đang chờ dòng DB
    writeFileSync(path.join(d, 'ghi-chu.txt'), 'x');
    utimesSync(path.join(d, 'ghi-chu.txt'), old, old);
    const removed = await sweepOrphanFiles(async (batch) => new Set(batch.filter((i) => i === ids[0])));
    expect(removed).toBe(1);
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(d).sort()).toEqual([`${ids[0]}.png`, `${ids[2]}.png`, 'ghi-chu.txt']);
  });

  it('không theo liên kết (symlink) ra ngoài thư mục lưu tệp: tệp lạ ngoài thư mục không bị đụng', async () => {
    const { mkdtempSync, symlinkSync, readdirSync, rmSync } = await import('node:fs');
    const outside = mkdtempSync(path.join(os.tmpdir(), 'botcs-outside-'));
    try {
      const old = Date.now() / 1000 - 7200;
      const victim = path.join(outside, 'aaaaaaaa-0000-0000-0000-0000000000ff.png');
      writeFileSync(victim, PNG);
      utimesSync(victim, old, old);
      mkdirSync(path.join(dir, 'outgoing'), { recursive: true });
      symlinkSync(outside, path.join(dir, 'outgoing', '209901'));
      await sweepOrphanFiles(async () => new Set());
      expect(readdirSync(outside)).toHaveLength(1);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
