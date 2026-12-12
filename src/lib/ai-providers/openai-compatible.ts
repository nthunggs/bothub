// Nhà cung cấp kiểu OpenAI (OpenAI, Gemini cổng OpenAI, 9router...). Gọi công cụ + JSON schema nghiêm ngặt.
import OpenAI from 'openai';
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

// Kiểu tối thiểu của chat.completions, cast một chỗ để không phụ thuộc kiểu chi tiết của SDK.
interface ToolCall {
  id: string;
  function: { name: string; arguments: string };
}
interface Completion {
  choices: { finish_reason: string | null; message: { content: string | null; refusal?: string | null; tool_calls?: ToolCall[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}
interface LooseClient {
  chat: { completions: { create(body: Record<string, unknown>): Promise<Completion> } };
}

export function createOpenAiCompatibleProvider(opts: { apiKey: string; baseUrl?: string | null; model: string; client?: LooseClient }): AiProvider {
  const client =
    opts.client ?? (new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseUrl || undefined, timeout: 30_000, maxRetries: 0 }) as unknown as LooseClient);

  return {
    kind: 'openai_compatible',
    model: opts.model,
    async generate<T = AiReply>(input: GenerateInput<T>): Promise<GenerateResult<T>> {
      const schema = resolveSchema(input);
      const model = input.modelOverride || opts.model;
      const usage: Usage = { input: 0, output: 0, cacheRead: 0 };
      // Ảnh khách gửi đi cùng tin user cuối, dạng data URL
      const lastUser = input.messages.map((m) => m.role).lastIndexOf('user');
      const messages: Record<string, unknown>[] = [
        { role: 'system', content: input.system },
        ...input.messages.map((m, idx) =>
          idx === lastUser && input.images?.length
            ? { role: m.role, content: [{ type: 'text', text: m.content }, ...input.images.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mediaType};base64,${im.base64}` } }))] }
            : { ...m },
        ),
      ];
      const tools = input.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.input_schema, strict: true },
      }));

      try {
      for (let round = 0; round <= input.maxToolRounds; round++) {
        // Vòng cuối khi forceFinalRound: cấm gọi công cụ để AI phải trả lời
        const noMoreTools = input.forceFinalRound === true && round === input.maxToolRounds;
        const res = await client.chat.completions.create({
          model,
          messages,
          ...(tools.length ? { tools, ...(noMoreTools ? { tool_choice: 'none' } : {}) } : {}),
          response_format: { type: 'json_schema', json_schema: { name: schema.name, schema: schema.json, strict: true } },
        });
        const cached = res.usage?.prompt_tokens_details?.cached_tokens ?? 0;
        usage.input += Math.max(0, (res.usage?.prompt_tokens ?? 0) - cached);
        usage.cacheRead += cached;
        usage.output += res.usage?.completion_tokens ?? 0;

        const choice = res.choices[0];
        if (!choice) throw new AiSchemaInvalid('AI không trả lựa chọn nào');
        const msg = choice.message;
        if (msg.refusal || choice.finish_reason === 'content_filter') throw new AiRefusal();
        if (msg.tool_calls?.length) {
          if (round === input.maxToolRounds) throw new AiSchemaInvalid('Quá số vòng gọi công cụ');
          messages.push({ role: 'assistant', content: msg.content, tool_calls: msg.tool_calls });
          for (const call of msg.tool_calls) {
            let args: Record<string, unknown> = {};
            try {
              args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
            } catch {
              // tham số hỏng: gọi với rỗng, công cụ sẽ báo thiếu
            }
            messages.push({ role: 'tool', tool_call_id: call.id, content: await runTool(input.toolHandler, call.function.name, args) });
          }
          continue;
        }
        if (choice.finish_reason === 'length') throw new AiSchemaInvalid('AI trả quá dài, bị cắt');
        const { value, raw } = parseJsonReply(msg.content ?? '', schema);
        return { reply: value, usage, raw, model };
      }
      throw new AiSchemaInvalid('Quá số vòng gọi công cụ');
      } catch (e) {
        throw attachUsage(e, usage, model);
      }
    },
  };
}
