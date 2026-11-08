import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { request } from './api';
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/primitives';

export type ReasoningOption = { id: string; label: string };
export type AgentModel = { id: string; label: string; description?: string; reasoningEfforts: ReasoningOption[]; defaultReasoningEffort?: string };
export type AgentProvider = { id: string; label: string; available: boolean; implemented?: boolean; reason?: string; sdkPackage?: string; executable?: string; models: AgentModel[]; catalogSource?: string; catalogError?: string };

export function useAgentCatalogs() {
  const [providers, setProviders] = useState<AgentProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await request<{ providers: AgentProvider[] }>('/agent/catalogs');
      setProviders(Array.isArray(result.providers) ? result.providers : []);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法读取模型目录'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  return { providers, loading, error, refresh };
}

export function ModelSelectors({ provider, model, effort, onModel, onEffort, disabled = false }: {
  provider?: AgentProvider; model: string; effort: string; onModel: (value: string) => void; onEffort: (value: string) => void; disabled?: boolean;
}) {
  const models = provider?.models || [];
  const selected = models.find((candidate) => candidate.id === model);
  const efforts = selected?.reasoningEfforts || [];
  return <>
    <label className="setting-field"><span>模型</span><Select aria-label="模型" value={model || '__inherit__'} disabled={disabled} onValueChange={(value) => { onModel(value === '__inherit__' ? '' : value); onEffort(''); }}>
      <SelectTrigger className="factory-select"><SelectValue placeholder="选择模型" /></SelectTrigger><SelectContent>
        <SelectItem value="__inherit__">继承本机配置</SelectItem>
        {model && !selected && <SelectItem value={model} disabled>{model} · 不在当前目录</SelectItem>}
        {models.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label || entry.id}</SelectItem>)}
      </SelectContent>
    </Select>{selected?.description && <small>{selected.description}</small>}</label>
    <label className="setting-field"><span>推理 / Thinking</span><Select aria-label="推理强度" value={effort || '__inherit__'} disabled={disabled || !selected} onValueChange={(value) => onEffort(value === '__inherit__' ? '' : value)}>
      <SelectTrigger className="factory-select"><SelectValue placeholder="选择推理强度" /></SelectTrigger><SelectContent>
        <SelectItem value="__inherit__">继承本机配置</SelectItem>
        {effort && !efforts.some((entry) => entry.id === effort) && <SelectItem value={effort} disabled>{effort} · 当前模型未声明支持</SelectItem>}
        {efforts.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.label || entry.id}</SelectItem>)}
      </SelectContent>
    </Select><small>{!selected ? '选择模型后显示它支持的推理选项。' : efforts.length ? '选项来自该 Agent 的模型目录。' : '该模型未提供可选推理强度。'}</small></label>
  </>;
}

export function CatalogNote({ provider, loading, error, onRefresh }: { provider?: AgentProvider; loading: boolean; error: string; onRefresh: () => void }) {
  const problem = error || provider?.catalogError || (provider && !provider.models?.length ? provider.reason || '本机 Agent 尚未返回可用模型目录。' : '');
  return <div className={`catalog-note ${problem ? 'catalog-note-error' : ''}`}>
    <span>{loading ? '正在读取本机模型目录…' : problem || `目录来源：${provider?.catalogSource || provider?.sdkPackage || '本机 Agent'} · ${provider?.models?.length || 0} 个模型`}</span>
    <Button type="button" variant="link" className="text-button" onClick={onRefresh} disabled={loading} aria-label="刷新模型目录"><RefreshCw size={13} />刷新目录</Button>
  </div>;
}
