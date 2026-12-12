// Nhà cung cấp Anthropic (Claude). Gọi qua SDK, vòng công cụ tối đa maxToolRounds.
import Anthropic from '@anthropic-ai/sdk';
import {
  AiRefusal,
  AiSchemaInvalid,
  parseJsonReply,
  resolveSchema,
  attachUsage,
  runTool,
  type AiProvider,
  type GenerateInput,
  type GenerateResult,
  type Usage,
} from './types.js';
import type { AiReply } from '../../shared/types.js';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-haiku-5-5';

// Kiểu tối thiểu của phản hồi. Khai báo riêng vì output_config và ttl 1h có thể chưa có trong kiểu của SDK;
// chỉ cast ở đúng một chỗ (client) để không dùng any rải rác.
interface Block {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}
interface AnthropicResponse {
  stop_reason: string | null;
  content: Block[];
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
}
interface LooseClient {
  messages: { create(body: Record<string, unknown>): Promise<AnthropicResponse> };
}

type Msg = { role: 'user' | 'assistant'; content: unknown };

export function createAnthropicProvider(opts: { apiKey: string; model?: string; client?: LooseClient }): AiProvider {
  const model = opts.model || DEFAULT_ANTHROPIC_MODEL;
  const client = opts.client ?? (new Anthropic({ apiKey: opts.apiKey, timeout: 30_000, maxRetries: 0 }) as unknown as LooseClient);

  return {
    kind: 'anthropic',
    model,
    async generate<T = AiReply>(input: GenerateInput<T>): Promise<GenerateResult<T>> {
      const schema = resolveSchema(input);
      const useModel = input.modelOverride || model;
      const usage: Usage = { input: 0, output: 0, cacheRead: 0 };
      // Ảnh khách gửi đi cùng tin user cuối, đặt trước phần chữ
      const lastUser = input.messages.map((m) => m.role).lastIndexOf('user');
      const messages: Msg[] = input.messages.map((m, idx) => ({
        role: m.role,
        content:
          idx === lastUser && input.images?.length
            ? [...input.images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.base64 } })), { type: 'text', text: m.content }]
            : m.content,
      }));
      const system = [
        input.cachedSystem === false
          ? { type: 'text', text: input.system }
          : { type: 'text', text: input.system, cache_control: { type: 'ephemeral', ttl: '1h' } },
      ];
      const tools = input.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, strict: true }));

      try {
      for (let round = 0; round <= input.maxToolRounds; round++) {
        // Vòng cuối khi forceFinalRound: vẫn khai báo công cụ (lịch sử có tool_use) nhưng cấm gọi, AI phải trả lời
        const noMoreTools = input.forceFinalRound === true && round === input.maxToolRounds;
        const res = await client.messages.create({
          model: useModel,
          max_tokens: input.maxTokens ?? 1500,
          system,
          messages,
          ...(tools.length ? { tools, ...(noMoreTools ? { tool_choice: { type: 'none' } } : {}) } : {}),
          output_config: { effort: 'low', format: { type: 'json_schema', schema: schema.json } },
        });
        usage.input += (res.usage?.input_tokens ?? 0) + (res.usage?.cache_creation_input_tokens ?? 0);
        usage.output += res.usage?.output_tokens ?? 0;
        usage.cacheRead += res.usage?.cache_read_input_tokens ?? 0;

        if (res.stop_reason === 'refusal') throw new AiRefusal();
        if (res.stop_reason === 'tool_use') {
          if (round === input.maxToolRounds) throw new AiSchemaInvalid('Quá số vòng gọi công cụ');
          messages.push({ role: 'assistant', content: res.content });
          const results = [];
          for (const b of res.content.filter((c) => c.type === 'tool_use')) {
            const args = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>;
            results.push({ type: 'tool_result', tool_use_id: b.id, content: await runTool(input.toolHandler, b.name ?? '', args) });
          }
          messages.push({ role: 'user', content: results });
          continue;
        }
        if (res.stop_reason === 'max_tokens') throw new AiSchemaInvalid('AI trả quá dài, bị cắt');
        const text = res.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
        const { value, raw } = parseJsonReply(text, schema);
        return { reply: value, usage, raw, model: useModel };
      }
      throw new AiSchemaInvalid('Quá số vòng gọi công cụ');
      } catch (e) {
        throw attachUsage(e, usage, useModel);
      }
    },
  };
}
