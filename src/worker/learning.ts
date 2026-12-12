// Học hằng tuần: gom lượt nhân viên sửa/bỏ nháp, nhờ AI đề xuất dòng sổ tay mới vào "Chờ duyệt".
import { z } from 'zod';
import { query } from '../db/index.js';
import { LEARNABLE_SECTIONS, type KbSection } from '../shared/types.js';
import { diceSimilarity } from '../lib/text.js';
import { generateWithFallback, type RouterResult } from '../lib/ai-providers/router.js';
import type { GenerateInput, OutputSchema } from '../lib/ai-providers/types.js';
import { upsertUsage } from './repo.js';

export const MAX_SUGGESTIONS_PER_WEEK = 20;
const SIMILAR = 0.5;
const MAX_GROUPS = 15;

const SuggestionsSchema = z.object({
  suggestions: z.array(z.object({ section: z.enum(LEARNABLE_SECTIONS as [KbSection, ...KbSection[]]), title: z.string().min(1), body: z.string().min(1), rationale: z.string() })),
});
type Suggestions = z.infer<typeof SuggestionsSchema>;

const OUTPUT: OutputSchema<Suggestions> = {
  name: 'kb_suggestions',
  json: {
    type: 'object',
    additionalProperties: false,
    required: ['suggestions'],
    properties: {
      suggestions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['section', 'title', 'body', 'rationale'],
          properties: { section: { type: 'string', enum: [...LEARNABLE_SECTIONS] }, title: { type: 'string' }, body: { type: 'string' }, rationale: { type: 'string' } },
        },
      },
    },
  },
  parse: (v) => SuggestionsSchema.parse(v),
};

export interface LearnTurn {
  id: number;
  bot_id: number;
  customer_message: string;
  draft_text: string | null;
  staff_final_text: string | null;
  staff_action: string;
}

/** Gom các lượt có câu khách giống nhau (Dice >= 0.5), nhóm lớn đứng trước. */
export function groupSimilar(turns: LearnTurn[]): LearnTurn[][] {
  const groups: LearnTurn[][] = [];
  for (const t of turns) {
    const g = groups.find((x) => diceSimilarity(x[0]!.customer_message, t.customer_message) >= SIMILAR);
    if (g) g.push(t);
    else groups.push([t]);
  }
  return groups.sort((a, b) => b.length - a.length);
}

function buildPrompt(groups: LearnTurn[][]): string {
  const blocks = groups.slice(0, MAX_GROUPS).map((g, n) => {
    const ex = g.slice(0, 3).map((t) => `  - Khách: ${t.customer_message}\n    Bot soạn: ${t.draft_text ?? '(không)'}\n    Nhân viên gửi: ${t.staff_final_text ?? '(bỏ nháp)'} [${t.staff_action}]`).join('\n');
    return `Nhóm ${n + 1} (${g.length} lượt):\n${ex}`;
  });
  return `Dưới đây là các lượt nhân viên đã sửa hoặc bỏ bản nháp của bot tuần qua. Đề xuất tối đa ${MAX_GROUPS} dòng sổ tay mới hoặc chỉnh sửa để bot trả lời đúng như nhân viên. Mỗi đề xuất: section (mission|template|policy|product|banned|handoff_rule|tone), title, body, rationale (1 câu nêu số lượt). Không ghi giá cụ thể, không ghi thông tin cá nhân của khách.\n\n${blocks.join('\n\n')}`;
}

/** Chạy một lần; trả số đề xuất đã thêm. */
export async function runLearning(): Promise<number> {
  const rows = await query<LearnTurn>(
    `SELECT t.id, p.bot_id, t.customer_message, t.draft_text, t.staff_final_text, t.staff_action
     FROM turns t JOIN pages p ON p.id = t.page_id
     WHERE t.created_at > now() - interval '7 days' AND t.staff_action IN ('edited','discarded') AND p.bot_id IS NOT NULL
     ORDER BY t.created_at`,
  );
  const byBot = new Map<number, LearnTurn[]>();
  for (const r of rows) {
    const t = { ...r, id: Number(r.id), bot_id: Number(r.bot_id) };
    byBot.set(t.bot_id, [...(byBot.get(t.bot_id) ?? []), t]);
  }

  let added = 0;
  for (const [botId, turns] of byBot) {
    if (added >= MAX_SUGGESTIONS_PER_WEEK) break;
    const groups = groupSimilar(turns);
    const input: GenerateInput<Suggestions> = {
      system: 'Bạn giúp cập nhật sổ tay chăm sóc khách hàng bằng tiếng Việt. Chỉ trả JSON đúng mẫu.',
      cachedSystem: false,
      messages: [{ role: 'user', content: buildPrompt(groups) }],
      tools: [],
      toolHandler: async () => null,
      maxToolRounds: 0,
      schema: OUTPUT,
    };
    // AI đầu tiên đang bật; loại anthropic thì dùng Sonnet cho việc học
    let res: RouterResult<Suggestions>;
    try {
      res = await generateWithFallback(input, { maxProviders: 1, modelByKind: { anthropic: 'claude-sonnet-5-5' } });
    } catch {
      continue; // AI lỗi: bỏ bot này tuần này, tuần sau thử lại
    }
    await upsertUsage(res.provider.id, res.usage, res.costVnd);
    const sourceIds = turns.map((t) => t.id);
    for (const s of res.reply.suggestions) {
      if (added >= MAX_SUGGESTIONS_PER_WEEK) break;
      await query(
        `INSERT INTO kb_suggestions (bot_id, section, title, body, rationale, source_turn_ids, status) VALUES ($1,$2,$3,$4,$5,$6,'pending')`,
        [botId, s.section, s.title, s.body, s.rationale, sourceIds],
      );
      added++;
    }
  }
  return added;
}
