import { asText } from '../api';

export type StatusTone = 'success' | 'active' | 'warning' | 'danger' | 'neutral';

export type StatusMeta = {
  raw: string;
  label: string;
  tone: StatusTone;
  pulse: boolean;
};

const STATUS_LABELS: Record<string, string> = {
  queued: '排队等待',
  pending: '排队等待',
  waiting: '排队等待',
  allocated: '已分配',
  waiting_for_worker: '等待 Worker',
  waiting_development: '等待开发',
  developing: '开发中',
  running: '运行中',
  in_progress: '执行中',
  asset_generation: '生成素材',
  generating_assets: '生成素材',
  building: '构建检查',
  ready_for_review: '待整批审核',
  auditing: '统一审核中',
  reviewing: '统一审核中',
  repairing: '自动修复中',
  retrying: '重试修复中',
  passed: '审核通过',
  approved: '审核通过',
  completed: '已归档交付',
  succeeded: '已完成',
  failed: '执行失败',
  needs_attention: '需人工处理',
  needs_manual: '需人工处理',
  manual: '需人工处理',
  paused: '已暂停',
  cancelled: '已取消',
  idle: '空闲就绪',
};

export function getStatusMeta(value: unknown): StatusMeta {
  const raw = asText(value, 'unknown').toLowerCase();
  const label = STATUS_LABELS[raw] || (raw === 'unknown' ? '未知' : raw.replaceAll('_', ' '));
  if (['passed', 'approved', 'completed', 'succeeded'].includes(raw)) {
    return { raw, label, tone: 'success', pulse: false };
  }
  if (['failed', 'needs_attention', 'needs_manual', 'manual', 'error', 'stale'].includes(raw)) {
    return { raw, label, tone: 'danger', pulse: false };
  }
  if (['developing', 'running', 'in_progress', 'asset_generation', 'generating_assets', 'building', 'auditing', 'reviewing', 'repairing', 'retrying'].includes(raw)) {
    return { raw, label, tone: 'active', pulse: true };
  }
  if (['paused', 'ready_for_review', 'cancelling'].includes(raw)) {
    return { raw, label, tone: 'warning', pulse: false };
  }
  return { raw, label, tone: 'neutral', pulse: false };
}

const STAGE_LABELS: Record<string, string> = {
  queued: '排队等待',
  requeued: '重新入队',
  retry_wait: '等待重试',
  planning: '创意规划',
  plan: '创意规划',
  asset_generation: '生成素材',
  asset_regeneration: '重生成素材',
  asset_regeneration_queued: '素材重生成排队',
  assets: '素材生成',
  development: '编码实现',
  develop: '编码实现',
  developing: '编码实现',
  build: '构建校验',
  building: '构建校验',
  manual_rebuild: '手动会话后重建',
  ready_for_batch_review: '等待整批审核',
  ready_for_review: '等待整批审核',
  review_queued: '等待复审',
  review_retry_wait: '等待审核重试',
  audit: '包体与浏览器审核',
  auditing: '包体与浏览器审核',
  review: '批次审核',
  batch_review: '批次统一审核',
  repair: '按报告修复',
  repairing: '按报告修复',
  review_passed_waiting_batch: '已通过·待整批归档',
  passed: '已通过并归档',
  failed: '阶段执行失败',
  needs_attention: '等待人工介入',
  review_needs_attention: '审核未通过·待处理',
  session_input_queued: '手动输入排队中',
  session_running: '手动会话执行中',
  session_stopped: '手动会话已结束·待重建',
  paused: '安全边界已暂停',
  cancelled: '任务已取消',
};

export function getStageLabel(value: unknown, fallback = '等待调度'): string {
  const raw = asText(value, '').trim();
  if (!raw) return fallback;
  return STAGE_LABELS[raw.toLowerCase()] || raw.replaceAll('_', ' ');
}

export function getStyleMeta(styleIndex: unknown): { index: number | null; label: string; short: string } {
  if (styleIndex === null || styleIndex === undefined || styleIndex === '') {
    return { index: null, label: '启动时按秒数锁定画风', short: '画风待定' };
  }
  const num = Number(styleIndex);
  if (num === 0) return { index: 0, label: 'Style 0 · 温暖手绘童话风', short: '手绘童话' };
  if (num === 1) return { index: 1, label: 'Style 1 · 橡皮管卡通风', short: '橡皮管卡通' };
  if (num === 2) return { index: 2, label: 'Style 2 · 风格化 3D', short: '风格化 3D' };
  if (num === 3) return { index: 3, label: 'Style 3 · 半写实 3D', short: '半写实 3D' };
  return { index: Number.isFinite(num) ? num : null, label: `Style ${String(styleIndex)}`, short: `画风 ${String(styleIndex)}` };
}

export function formatBytes(bytes: unknown): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatShortTime(value: unknown): string {
  if (!value) return '—';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
