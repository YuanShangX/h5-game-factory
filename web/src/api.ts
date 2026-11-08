export type Row = Record<string, any>;

const base = '/api';

export async function request<T = any>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || `请求失败 (${response.status})`);
  return body as T;
}

export function rows<T extends Row = Row>(value: any): T[] {
  if (Array.isArray(value)) return value;
  for (const key of ['items', 'data', 'results', 'batches', 'tasks', 'workers', 'logs', 'activity', 'events']) {
    if (Array.isArray(value?.[key])) return value[key];
  }
  return [];
}

export function object<T extends Row = Row>(value: any): T {
  for (const key of ['data', 'settings', 'batch', 'task']) {
    if (value?.[key] && !Array.isArray(value[key])) return value[key] as T;
  }
  return (value || {}) as T;
}

export const field = (row: Row | undefined, ...keys: string[]) => {
  for (const key of keys) if (row?.[key] !== undefined && row[key] !== null) return row[key];
  for (const key of keys) {
    const nestedBatchCode = row?.batch && typeof row.batch === 'object' ? row.batch.code : undefined;
    const nestedGameNumber = row?.task && typeof row.task === 'object' ? row.task.gameNumber : undefined;
    const aliases: Record<string, unknown> = {
      name: row?.code,
      title: row?.ideaDescription ?? row?.idea_description,
      batchName: row?.batchCode ?? row?.batch_code ?? nestedBatchCode,
      workerName: row?.workerNumber != null ? `Worker ${row.workerNumber}` : row?.worker_number != null ? `Worker ${row.worker_number}` : undefined,
      phase: row?.stage ?? row?.currentStage ?? row?.current_stage,
      repairCount: row?.repairAttempts ?? row?.repair_attempts,
      gameName: nestedGameNumber != null ? `Game-${String(nestedGameNumber).padStart(3, '0')}` : undefined,
    };
    if (aliases[key] !== undefined && aliases[key] !== null) return aliases[key];
  }
  return undefined;
};

export const asText = (value: unknown, fallback = '—') =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;

export function ideaTitle(value: unknown, fallback = '未命名创意') {
  const text = asText(value, '').trim();
  if (!text) return fallback;
  return text.split(/\s+(?:核心动作|核心操作|玩法描述|UI设计?|标志性文案)[:：]/, 1)[0].split(/\r?\n/, 1)[0].trim() || fallback;
}

export const formatDate = (value: unknown) => {
  if (!value) return '—';
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
};
