// Giao diện chung cho mọi nhà cung cấp AI.
import { AiReplySchema, AI_REPLY_JSON_SCHEMA, type AiReply } from '../../shared/types.js';

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema của tham số (additionalProperties:false, mọi trường required để dùng strict) */
  input_schema: Record<string, unknown>;
}

export interface OutputSchema<T> {
  name: string;
  json: Record<string, unknown>;
  /** Ném lỗi nếu sai mẫu */
  parse(v: unknown): T;
}

export const AI_REPLY_OUTPUT: OutputSchema<AiReply> = {
  name: 'reply',
  json: AI_REPLY_JSON_SCHEMA as unknown as Record<string, unknown>,
  parse: (v) => AiReplySchema.parse(v),
};

/** Ảnh khách gửi trong lượt, đưa cho AI xem cùng tin user cuối */
export interface AiImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  base64: string;
}

export interface GenerateInput<T = AiReply> {
  system: string;
  /** Trần token trả lời (Anthropic); mặc định 1500. Chấm gộp nhiều hội thoại một lượt cần cao hơn. */
  maxTokens?: number;
  /** Khối system ổn định, đặt cache_control (mặc định true) */
  cachedSystem?: boolean;
  messages: { role: 'user' | 'assistant'; content: string }[];
  /** Ảnh gắn vào tin user cuối cùng (ảnh khách gửi trong lượt) */
  images?: AiImage[];
  tools: ToolDef[];
  toolHandler: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  maxToolRounds: number;
  /**
   * Hết maxToolRounds vòng công cụ thì gọi thêm một vòng cấm dùng công cụ (tool_choice none) để AI phải trả lời,
   * thay vì báo lỗi "quá số vòng". Mặc định tắt (giữ cách cũ).
   */
  forceFinalRound?: boolean;
  /**
   * Router gọi trước mỗi lần thử một AI (kể cả AI dự phòng). Bên gọi dùng để dựng lại trạng thái công cụ của lượt
   * (đếm lần gọi, giá đã tra) để AI dự phòng không thừa hưởng số liệu của lần thử hỏng.
   */
  onAttempt?: () => void;
  /** Mặc định là mẫu trả lời khách (AiReply) */
  schema?: OutputSchema<T>;
  /** Ghi đè model (vd học hằng tuần dùng Sonnet) */
  modelOverride?: string;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
}

export interface GenerateResult<T = AiReply> {
  reply: T;
  usage: Usage;
  /** Bản JSON thô của câu trả lời cuối (đã parse), để ghi turns.ai_raw */
  raw: unknown;
  model: string;
}

export interface AiProvider {
  readonly kind: 'anthropic' | 'openai_compatible';
  readonly model: string;
  generate<T = AiReply>(input: GenerateInput<T>): Promise<GenerateResult<T>>;
}

/** AI từ chối trả lời (stop_reason refusal, content_filter) */
export class AiRefusal extends Error {
  constructor(message = 'AI từ chối trả lời') {
    super(message);
    this.name = 'AiRefusal';
  }
}

/** AI trả sai mẫu JSON hoặc vòng công cụ không kết thúc */
export class AiSchemaInvalid extends Error {
  constructor(message = 'AI trả sai mẫu JSON') {
    super(message);
    this.name = 'AiSchemaInvalid';
  }
}

export class AllProvidersFailed extends Error {
  constructor(public readonly attempts: { providerId: number; name: string; error: string }[]) {
    super(`Mọi AI đều lỗi (${attempts.length} lần thử)${attempts.length ? `: ${attempts[attempts.length - 1]!.error.slice(0, 120)}` : ''}`);
    this.name = 'AllProvidersFailed';
  }
}

export function resolveSchema<T>(input: GenerateInput<T>): OutputSchema<T> {
  // Mẫu mặc định là AiReply; gọi không truyền schema thì T chính là AiReply
  return input.schema ?? (AI_REPLY_OUTPUT as unknown as OutputSchema<T>);
}

/** Phân tích chuỗi JSON của AI, kiểm theo schema. Lỗi thì ném AiSchemaInvalid. */
/** Một số AI qua cổng OpenAI (vd Gemini qua 9router) bọc JSON trong khối ```json … ```: bỏ đúng một lớp bọc đó, không đoán gì thêm. */
const FENCED_JSON = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/i;

export function parseJsonReply<T>(text: string, schema: OutputSchema<T>): { value: T; raw: unknown } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    const fenced = FENCED_JSON.exec(text);
    try {
      if (!fenced) throw new Error('không bọc');
      raw = JSON.parse(fenced[1]!);
    } catch {
      throw new AiSchemaInvalid('AI không trả JSON hợp lệ');
    }
  }
  try {
    return { value: schema.parse(raw), raw };
  } catch (e) {
    // Ghi trường nào sai (đường dẫn và loại lỗi, không ghi nội dung) để lần sau biết ngay model trả lệch ở đâu
    const issue = (e as { issues?: { path?: unknown[]; code?: string }[] }).issues?.[0];
    const where = issue ? `: ${(issue.path ?? []).join('.') || '(gốc)'} ${issue.code ?? ''}`.trimEnd() : '';
    throw new AiSchemaInvalid(`JSON của AI sai mẫu${where}`.slice(0, 120));
  }
}

/** Gọi công cụ, trả chuỗi JSON để đưa lại cho AI. Lỗi công cụ báo cho AI biết, không làm sập lượt. */
export async function runTool(handler: GenerateInput['toolHandler'], name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const out = await handler(name, args);
    return JSON.stringify(out ?? null);
  } catch (e) {
    return JSON.stringify({ loi: `Công cụ lỗi: ${(e as Error).message}` });
  }
}

/** Gắn token đã tốn vào lỗi để router tính tiền cả lần gọi hỏng (vd sai mẫu JSON sau khi AI đã trả lời). */
export function attachUsage<E>(err: E, usage: Usage, model: string): E {
  if (err && typeof err === 'object') Object.assign(err, { spentUsage: { ...usage }, spentModel: model });
  return err;
}

export function spentOf(err: unknown): { usage: Usage; model: string } | null {
  const o = err as { spentUsage?: Usage; spentModel?: string } | null;
  if (!o || !o.spentUsage || !o.spentModel) return null;
  const u = o.spentUsage;
  return u.input + u.output + u.cacheRead > 0 ? { usage: u, model: o.spentModel } : null;
}
