// Nhập sổ tay mẫu vào DB: npm run seed:kb -- <Thương hiệu> [đường dẫn file json]
// Tạo bot theo thương hiệu nếu chưa có. Dòng đã tồn tại (cùng bot, mục, tiêu đề) được giữ nguyên, không ghi đè bản đã sửa.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { KB_SECTIONS, type KbSection } from '../shared/types.js';
import { closeDb, one, query } from './index.js';

const SeedSchema = z.object({
  brand: z.string().min(1),
  items: z.array(
    z.object({
      section: z.enum(KB_SECTIONS as [KbSection, ...KbSection[]]),
      title: z.string().min(1),
      body: z.string(),
      keywords: z.array(z.string()).default([]),
      source_note: z.string().optional(),
    }),
  ),
});

export async function seedKb(brand: string, file?: string): Promise<{ botId: number; inserted: number; kept: number }> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const p = file ?? path.resolve(here, '../../kb/seed', `${brand.toLowerCase().replace(/\s+/g, '-')}.json`);
  const seed = SeedSchema.parse(JSON.parse(await readFile(p, 'utf8')));

  let bot = await one<{ id: string }>('SELECT id FROM bots WHERE brand=$1 ORDER BY id LIMIT 1', [brand]);
  if (!bot) bot = await one<{ id: string }>('INSERT INTO bots (name, brand) VALUES ($1,$2) RETURNING id', [`Bot ${brand}`, brand]);
  const botId = Number(bot!.id);

  let inserted = 0;
  let kept = 0;
  for (const it of seed.items) {
    const exists = await one('SELECT 1 FROM kb_items WHERE bot_id=$1 AND section=$2 AND title=$3', [botId, it.section, it.title]);
    if (exists) {
      kept++;
      continue;
    }
    await query('INSERT INTO kb_items (bot_id, section, title, body, keywords, source_note) VALUES ($1,$2,$3,$4,$5,$6)', [
      botId, it.section, it.title, it.body, it.keywords, it.source_note ?? null,
    ]);
    inserted++;
  }
  return { botId, inserted, kept };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const [brand, file] = process.argv.slice(2);
  if (!brand) {
    console.error('Dùng: npm run seed:kb -- <Thương hiệu> [file.json]');
    process.exit(2);
  }
  seedKb(brand, file)
    .then((r) => {
      console.log(`Bot #${r.botId}: thêm ${r.inserted} dòng, giữ nguyên ${r.kept} dòng đã có`);
      return closeDb();
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
