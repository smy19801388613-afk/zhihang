import { z } from 'zod';
import type { ResumeDocument } from '../shared/types.ts';

export function resumeBrief(pageGoal: 1 | 2 | 'auto' = 'auto') {
  return {
    pageGoal: pageGoal === 2 ? 2 : 1,
    maxItems: pageGoal === 2 ? 8 : 5,
    maxBodyChars: pageGoal === 2 ? 1050 : 540,
    maxSummaryChars: 66,
    maxParagraphChars: 76,
    maxParagraphsPerItem: pageGoal === 2 ? 3 : 2,
  };
}

type Brief = ReturnType<typeof resumeBrief>;

export function exceedsResumeBrief(document: ResumeDocument, brief: Brief): boolean {
  const items = document.sections.flatMap(s => s.items);
  const paragraphs = items.map(i => i.content.split(/\n+/u).map(p => p.trim()).filter(Boolean));
  return items.length > brief.maxItems || document.summary.length > brief.maxSummaryChars
    || document.summary.length + items.reduce((n, i) => n + i.content.length, 0) > brief.maxBodyChars
    || paragraphs.some(lines => lines.length > brief.maxParagraphsPerItem || lines.some(p => p.length > brief.maxParagraphChars));
}

// The second pass can cut or reorder existing items, never move evidence between experiences.
export const briefEditSchema = z.strictObject({
  summary: z.string().trim().max(66),
  sections: z.array(z.strictObject({
    sectionId: z.string(), items: z.array(z.strictObject({
      itemId: z.string(), content: z.string().trim().min(1).max(1000), factIds: z.array(z.string()).min(1),
    })).min(1),
  })).min(1),
});

export function applyBriefEdit(original: ResumeDocument, edit: z.infer<typeof briefEditSchema>, brief: Brief): ResumeDocument {
  const source = new Map(original.sections.map(section => [section.id, section]));
  const used = new Set<string>();
  const sections = edit.sections.map(({ sectionId, items }) => {
    const section = source.get(sectionId);
    if (!section || used.has(sectionId)) throw new Error('精简结果章节引用无效');
    used.add(sectionId);
    const originals = new Map(section.items.map(item => [item.id, item]));
    return { ...section, items: items.map(({ itemId, content, factIds }) => {
      const item = originals.get(itemId);
      if (!item || used.has(itemId) || factIds.some(id => !item.factIds.includes(id))) throw new Error('精简结果条目引用无效');
      used.add(itemId);
      return { ...item, content, factIds };
    }) };
  });
  const document = { ...original, summary: edit.summary, sections };
  if (exceedsResumeBrief(document, brief)) throw new Error('精简稿仍超出篇幅');
  return document;
}
