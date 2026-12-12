// Client MCP tối thiểu qua HTTP (Streamable HTTP, JSON-RPC 2.0): mở phiên rồi gọi công cụ. Đủ cho việc đọc số liệu từ máy chủ MCP ở xa
// (vd. MCP quảng cáo của Meta) bằng mã truy cập dạng Bearer. Không ghi mã truy cập hay nội dung trả về ra log.
// Đặc tả: https://modelcontextprotocol.io/specification (phần Transports: máy chủ trả JSON hoặc luồng SSE cho mỗi lệnh POST).

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_CALL_TIMEOUT_MS = 45_000;

export type McpErrorKind = 'auth' | 'http' | 'protocol' | 'tool' | 'network';

export class McpError extends Error {
  constructor(public kind: McpErrorKind, message: string, public status?: number) {
    super(message);
    this.name = 'McpError';
  }
}

export interface McpSession {
  /** Gọi một công cụ; trả dữ liệu có cấu trúc (structuredContent, hoặc JSON trong phần text), không phân tích được thì trả chuỗi */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** Tên các công cụ máy chủ đang có (trang đầu) */
  listTools(): Promise<string[]>;
  serverName: string | null;
}

/** Địa chỉ máy chủ MCP do Quản trị nhập: chỉ https, tên miền công khai, không kèm tài khoản; sai thì null. */
export function normalizeMcpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash) return null;
  const h = u.hostname.toLowerCase();
  // Máy chủ botHub sẽ gọi địa chỉ này: chặn tên nội bộ và địa chỉ IP
  if (!h.includes('.') || /^[0-9.]+$/.test(h) || h.includes(':') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return null;
  return u.toString().replace(/\/+$/, '');
}

interface Rpc {
  id?: unknown;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

/** Lấy phản hồi JSON-RPC có đúng id từ thân trả về (JSON thường hoặc luồng SSE gồm các dòng `data:`). */
export function pickRpc(contentType: string, text: string, id: number): Rpc | null {
  const candidates: unknown[] = [];
  if (contentType.includes('text/event-stream')) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (!data) continue;
      try {
        candidates.push(JSON.parse(data));
      } catch {
        // khối không phải JSON: bỏ qua
      }
    }
  } else {
    try {
      candidates.push(JSON.parse(text));
    } catch {
      return null;
    }
  }
  for (const c of candidates.flatMap((x) => (Array.isArray(x) ? x : [x]))) {
    if (c && typeof c === 'object' && (c as Rpc).id === id) return c as Rpc;
  }
  return null;
}

/** Kết quả tools/call → dữ liệu: ưu tiên structuredContent, rồi JSON trong phần text đầu tiên. */
export function toolPayload(result: Record<string, unknown>): unknown {
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content.map((c) => (c && typeof c === 'object' && (c as { type?: unknown }).type === 'text' ? String((c as { text?: unknown }).text ?? '') : '')).join('');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function openMcp(serverUrl: string, token: string, fetchFn: typeof fetch = fetch): Promise<McpSession> {
  let nextId = 1;
  let sessionId: string | null = null;
  let version = MCP_PROTOCOL_VERSION;

  const post = async (body: Record<string, unknown>, expectId: number | null): Promise<Rpc | null> => {
    let res: Response;
    try {
      res = await fetchFn(serverUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
          'MCP-Protocol-Version': version,
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(MCP_CALL_TIMEOUT_MS),
      });
    } catch (e) {
      throw new McpError('network', (e as Error).name === 'TimeoutError' ? 'Máy chủ MCP không trả lời kịp' : 'Không gọi được máy chủ MCP');
    }
    if (res.status === 401 || res.status === 403) throw new McpError('auth', 'Máy chủ MCP từ chối mã truy cập (hết hạn, sai, hoặc thiếu quyền)', res.status);
    if (!res.ok) throw new McpError('http', `Máy chủ MCP trả lỗi HTTP ${res.status}`, res.status);
    sessionId = res.headers.get('mcp-session-id') ?? sessionId;
    if (expectId === null) return null;
    const rpc = pickRpc(res.headers.get('content-type') ?? '', await res.text(), expectId);
    if (!rpc) throw new McpError('protocol', 'Máy chủ MCP trả về nội dung không đọc được');
    if (rpc.error) throw new McpError('protocol', `Máy chủ MCP báo lỗi ${rpc.error.code ?? ''}: ${String(rpc.error.message ?? '').slice(0, 200)}`);
    return rpc;
  };

  const initId = nextId++;
  const init = await post({ jsonrpc: '2.0', id: initId, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'bothub', version: '1' } } }, initId);
  const negotiated = init?.result?.protocolVersion;
  if (typeof negotiated === 'string' && negotiated) version = negotiated;
  const info = init?.result?.serverInfo as { name?: unknown } | undefined;
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, null);

  return {
    serverName: typeof info?.name === 'string' ? info.name : null,
    async listTools() {
      const id = nextId++;
      const rpc = await post({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }, id);
      const tools = Array.isArray(rpc?.result?.tools) ? rpc.result.tools : [];
      return tools.map((t) => (t && typeof t === 'object' ? String((t as { name?: unknown }).name ?? '') : '')).filter(Boolean);
    },
    async callTool(name, args) {
      const id = nextId++;
      const rpc = await post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, id);
      const result = rpc?.result ?? {};
      const payload = toolPayload(result);
      if (result.isError === true) throw new McpError('tool', `Công cụ ${name} báo lỗi: ${(typeof payload === 'string' ? payload : JSON.stringify(payload)).slice(0, 300)}`);
      return payload;
    },
  };
}
