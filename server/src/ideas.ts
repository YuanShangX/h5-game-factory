import { readFile } from "node:fs/promises";
import iconv from "iconv-lite";
import { parse } from "csv-parse/sync";

export type Idea = { id: string; description: string; callCount: string; sourceRow: number };

export async function readIdeasCsv(file: string): Promise<Idea[]> {
  const raw = await readFile(file);
  const candidates = ["utf8", "gb18030"];
  let text: string | undefined;
  let records: Record<string, string>[] | undefined;
  let lastError: unknown;
  for (const encoding of candidates) {
    const decoded = iconv.decode(raw, encoding).replace(/^\uFEFF/, "");
    try {
      const rows = parse(decoded, { columns: true, bom: true, skip_empty_lines: true, trim: false }) as Record<string, string>[];
      if (rows.length && ["序号", "创意描述", "调用次数"].every((key) => Object.hasOwn(rows[0]!, key))) {
        text = decoded;
        records = rows;
        break;
      }
    } catch (error) {
      lastError = error;
    }
  }
  if (!text || !records) throw new Error(`CSV must contain 序号, 创意描述, 调用次数 columns${lastError ? `: ${String(lastError)}` : ""}`);
  const found: Idea[] = [];
  const seenIds = new Set<string>();
  const seenDescriptions = new Set<string>();
  for (let index = 0; index < records.length; index += 1) {
    const row = records[index]!;
    const id = String(row["序号"] ?? "").trim();
    const description = String(row["创意描述"] ?? "").trim();
    const callCount = String(row["调用次数"] ?? "").trim();
    if (!id || !description || seenIds.has(id) || seenDescriptions.has(description)) continue;
    seenIds.add(id);
    seenDescriptions.add(description);
    found.push({ id, description, callCount, sourceRow: index + 2 });
  }
  return found;
}

export function eligibleIdeas(ideas: Idea[], reservedIds: Iterable<string>, count: number): Idea[] {
  const reserved = new Set(reservedIds);
  const selected: Idea[] = [];
  for (const idea of ideas) {
    if (idea.callCount !== "0" || reserved.has(idea.id)) continue;
    selected.push(idea);
    if (selected.length === count) break;
  }
  return selected;
}
