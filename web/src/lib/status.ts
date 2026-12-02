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
  ready_for_review: '待单款复审',
  auditing: '自动审核中',
  reviewing: '自动审核中',
  repairing: '自动修复中',
  retrying: '重试修复中',
  passed: '审核通过·可导出',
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
  greybox: '① 钩子与灰盒原型',
  playability_gate: '② 灰盒博弈实测',
  greybox_fix: '② 灰盒手感修正',
  planning: '① xhigh 深度策划与蓝图',
  plan: '① xhigh 深度策划与蓝图',
  parallel_production: '② 并发研发+2D/3D+音效合成',
  asset_generation: '② 2D/3D与音效准备',
  asset_regeneration: '重生成单张素材',
  asset_regeneration_queued: '素材重生成排队',
  assets: '② 2D/3D与音效准备',
  visual_polish: '② 换装与多巴胺打磨',
  development: '② 净室核心玩法研发',
  develop: '② 净室核心玩法研发',
  developing: '② 净室核心玩法研发',
  visual_critic: '按需多模态截图精修',
  critic: '按需多模态截图精修',
  critic_rerun_queued: '截图评审排队中',
  build: '③ 真机试玩与合规终审',
  building: '③ 真机试玩与合规终审',
  manual_rebuild: '手动会话后重建',
  develop_rerun: '保留资产重跑研发',
  develop_rerun_queued: '重跑研发排队中',
  audit_rerun_queued: '单款终审排队中',
  ready_for_batch_review: '等待终审',
  ready_for_review: '等待终审',
  review_queued: '等待复审',
  review_retry_wait: '等待审核重试',
  audit: '③ 真机试玩与合规终审',
  auditing: '③ 真机试玩与合规终审',
  review: '包体审核',
  batch_review: '批次汇总',
  repair: '按报告定点修复',
  repairing: '按报告定点修复',
  review_passed_waiting_batch: '单款已通过',
  passed: '单款审核通过·可玩可导出',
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
