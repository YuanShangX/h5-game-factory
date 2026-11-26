import { useEffect, useState } from 'react';
import { Bot, Check, Download, Gauge, Sparkles } from 'lucide-react';
import { CatalogNote, ModelSelectors, useAgentCatalogs } from '../agent-catalog';
import { asText, field, object, request, Row, rows } from '../api';
import { Badge, Button, Card, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './primitives';

export function SettingsDrawerContent({
  settings,
  onSave,
  onRefresh,
  busy,
}: {
  settings: Row;
  onSave: (patch: Row) => Promise<unknown>;
  onRefresh: () => Promise<void>;
  busy: boolean;
}) {
  const [form, setForm] = useState<Row>({});
  const [dirty, setDirty] = useState(false);
  const [installStates, setInstallStates] = useState<Row>({});
  const [installingProvider, setInstallingProvider] = useState('');
  const [installError, setInstallError] = useState('');
  const catalog = useAgentCatalogs();
  const settingsKey = JSON.stringify(settings);

  useEffect(() => {
    if (!dirty) setForm(settings);
  }, [settingsKey, dirty]);

  const update = (key: string, value: unknown) => {
    setDirty(true);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const productionFields = [
    ['batchSize', '每批游戏数量', 20],
    ['maxConcurrency', '最大并发 Worker 数', 3],
    ['maxRepairAttempts', '审核失败自动修复上限', 3],
  ] as const;

  const resourceFields = [
    ['outputDir', '归档输出目录', 'text', 'batches'],
    ['requestPerMinute', '每分钟阶段调用上限', 'number', 30],
    ['budgetLimitUsd', '月度预算记录 (USD)', 'number', 50],
  ] as const;

  const valueFor = (key: string, fallback: unknown = '') =>
    form[key] ?? form[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] ?? fallback;

  const save = async () => {
    const defaults: Row = {
      ...Object.fromEntries(productionFields.map(([key, , fallback]) => [key, fallback])),
      ...Object.fromEntries(resourceFields.map(([key, , , fallback]) => [key, fallback])),
      agentRuntime: 'codex-cli',
      agentModel: '',
      agentReasoningEffort: '',
      assetProvider: 'codex-imagegen',
      image2BaseUrl: 'https://api.openai.com/v1',
      image2Model: 'gpt-image-2',
    };
    const patch: Row = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, valueFor(key, fallback)]));
    const image2ApiKey = String(valueFor('image2ApiKey', '')).trim();
    if (image2ApiKey) patch.image2ApiKey = image2ApiKey;
    if (valueFor('clearImage2ApiKey') === true) patch.clearImage2ApiKey = true;
    const result = await onSave(patch);
    if (result) setDirty(false);
  };

  const startInstall = async (providerId: string) => {
    setInstallingProvider(providerId);
    setInstallError('');
    try {
      const queued = await request<Row>(`/cli/install/${providerId}`, { method: 'POST' });
      let status: Row = queued;
      setInstallStates((current) => ({ ...current, [providerId]: status }));
      while (status.installId && ['queued', 'running'].includes(String(status.status))) {
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        status = await request<Row>(`/cli/install/${status.installId}`);
        setInstallStates((current) => ({ ...current, [providerId]: status }));
      }
      await onRefresh();
      await catalog.refresh();
      if (status.status === 'failed') setInstallError(String(status.error || 'CLI 安装失败'));
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : 'CLI 安装失败');
    } finally {
      setInstallingProvider('');
    }
  };

  const runtimeStatus = object(field(settings, 'runtimeStatus', 'runtime_status'));
  const runtimeMode = asText(field(runtimeStatus, 'requestedMode') || field(settings, 'agentRuntime'), 'codex-cli');
  const providers = rows(field(settings, 'runtimeProviders', 'runtime_providers'));
  const settingsProviders = new Map(providers.map((p: Row) => [p.id, p]));

  const providerCards: Row[] = (catalog.providers.length ? catalog.providers : providers).map((provider: Row) => {
    const details = object(settingsProviders.get(provider.id));
    const liveAvailable = field(details, 'available');
    return {
      ...details,
      ...provider,
      available: typeof liveAvailable === 'boolean' ? liveAvailable : provider.available,
      reason: liveAvailable === true ? undefined : field(details, 'reason') ?? provider.reason,
      cliInstalled: field(provider, 'cliInstalled', 'cli_installed') ?? field(details, 'cliInstalled', 'cli_installed'),
      cliVersion: field(provider, 'cliVersion', 'cli_version') ?? field(details, 'cliVersion', 'cli_version'),
      cliExecutable: field(provider, 'cliExecutable', 'cli_executable') ?? field(details, 'cliExecutable', 'cli_executable'),
    };
  });

  const selectedRuntime = String(valueFor('agentRuntime', 'codex-cli'));
  const selectedStatus =
    providerCards.find((p) => p.id === selectedRuntime) || (selectedRuntime === runtimeMode ? runtimeStatus : {});
  const selectedProvider = catalog.providers.find((p) => p.id === selectedRuntime);
  const simulated = selectedRuntime === 'simulation';
  const agentAvailable = selectedStatus.available === true;
  const currentEffort = String(valueFor('agentReasoningEffort'));

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
          {dirty ? '有未保存的配置修改' : '当前配置与服务端同步'}
        </span>
        <Button onClick={() => void save()} disabled={busy}>
          <Check size={15} />
          {dirty ? '保存更改' : '保存设置'}
        </Button>
      </div>

      {/* 1. Official Agent SDK */}
      <Card className="settings-section">
        <div className="settings-section-head">
          <div>
            <div className="eyebrow">OFFICIAL AGENT SDK</div>
            <h3>本机 Agent 执行器与模型目录</h3>
          </div>
          <span className={`status-pill ${simulated ? 'status-pill-warning' : agentAvailable ? 'status-pill-success' : 'status-pill-warning'}`}>
            <i className="status-dot" />
            <span>{simulated ? '模拟模式' : agentAvailable ? 'Runner 在线' : 'Runner 未连接'}</span>
          </span>
        </div>

        {!simulated && !agentAvailable && (
          <div className="settings-callout" style={{ borderColor: 'var(--warning-border)', background: 'var(--warning-soft)' }}>
            <Bot size={15} style={{ color: 'var(--warning)' }} />
            <span>
              Docker 容器无法直接访问宿主机 CLI。请在宿主机项目目录保持运行 <code>npm run runner</code>（或使用 <code>npm start</code> 一键启动容器 + Runner），连接后点击下方「刷新目录」即可加载模型。
            </span>
          </div>
        )}

        <div className="settings-grid">
          <label className="setting-field">
            <span>Agent Runtime</span>
            <Select
              aria-label="Agent Runtime"
              value={selectedRuntime}
              onValueChange={(next) => {
                update('agentRuntime', next);
                update('agentModel', '');
                update('agentReasoningEffort', '');
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {selectedRuntime !== 'simulation' && !providerCards.some((p) => p.id === selectedRuntime) && (
                  <SelectItem value={selectedRuntime}>{selectedRuntime} · 等待目录</SelectItem>
                )}
                {providerCards
                  .filter((p) => p.id !== 'simulation')
                  .map((p) => (
                    <SelectItem key={String(p.id)} value={String(p.id)} disabled={p.implemented === false}>
                      {asText(p.label, String(p.id))}
                      {p.available === false ? ' · 未就绪' : ''}
                    </SelectItem>
                  ))}
                <SelectItem value="simulation">模拟运行（仅演练）</SelectItem>
              </SelectContent>
            </Select>
          </label>

          <ModelSelectors
            provider={selectedProvider}
            model={String(valueFor('agentModel'))}
            effort={currentEffort}
            onModel={(v) => update('agentModel', v)}
            onEffort={(v) => update('agentReasoningEffort', v)}
            disabled={simulated}
          />

          <label className="setting-field setting-field-wide">
            <span>本机检测到的可执行路径（只读）</span>
            <Input
              readOnly
              value={asText(field(selectedStatus, 'executable'), '')}
              placeholder="等待宿主机 SDK Runner 心跳上报程序路径…"
            />
            <small>
              认证与服务商配置直接继承本机已登录 CLI/SDK，无需在此重复填写 Agent API Key。已有游戏 Session 绑定创建时的提供方。
            </small>
          </label>
        </div>

        {!simulated && (
          <CatalogNote
            provider={selectedProvider}
            loading={catalog.loading}
            error={catalog.error}
            onRefresh={() => void catalog.refresh()}
          />
        )}

        {installError && (
          <div className="factory-inline-error" role="alert">
            {installError}
          </div>
        )}

        <div className="provider-cards-grid">
          {providerCards
            .filter((p) => p.id !== 'simulation')
            .map((provider) => {
              const install = object(installStates[provider.id]);
              const installBusy = installingProvider === provider.id;
              const canInstall = ['codex-cli', 'claude-code', 'pi-cli'].includes(String(provider.id));
              const installState = field(provider, 'cliInstalled', 'cli_installed');
              const installed = installState === true;
              const isSelected = provider.id === selectedRuntime;
              return (
                <div key={String(provider.id)} className={`provider-card ${isSelected ? 'is-selected' : ''}`}>
                  <div className="provider-card-top">
                    <b>{asText(provider.label, String(provider.id))}</b>
                    <Badge variant={provider.available ? 'default' : 'secondary'}>
                      {provider.available ? `${provider.models?.length || 0} 模型` : '未就绪'}
                    </Badge>
                  </div>
                  <span>{asText(provider.sdkPackage, '官方 SDK 适配')}</span>
                  <span>
                    CLI：{installed ? `已安装${provider.cliVersion ? ` (${provider.cliVersion})` : ''}` : installState === false ? '未安装' : '待 Runner 检测'}
                  </span>
                  {!provider.available && provider.reason && <span style={{ color: 'var(--warning)' }}>{String(provider.reason)}</span>}
                  {canInstall && installState === false && (
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={installBusy || busy}
                      onClick={() => void startInstall(String(provider.id))}
                    >
                      <Download size={13} />
                      {installBusy ? '安装中…' : '安装 CLI'}
                    </Button>
                  )}
                  {install.logs && (
                    <details className="install-log">
                      <summary>{asText(install.status, '安装输出')}</summary>
                      <pre>{[...(install.logs || []), install.error].filter(Boolean).join('\n')}</pre>
                    </details>
                  )}
                </div>
              );
            })}
        </div>
      </Card>

      {/* 2. Asset Generation */}
      <Card className="settings-section">
        <div className="settings-section-head">
          <div>
            <div className="eyebrow">IMAGE GENERATION</div>
            <h3>游戏美术素材生成</h3>
          </div>
          <Badge variant="secondary">
            {String(valueFor('assetProvider', 'codex-imagegen')) === 'skills-image2'
              ? valueFor('image2ApiKeyConfigured') || valueFor('image2ApiKey')
                ? '自定义 API 已配置'
                : '需配置 API Key'
              : '继承 Agent 图像工具'}
          </Badge>
        </div>

        <div className="settings-grid">
          <label className="setting-field setting-field-wide">
            <span>素材生成通道</span>
            <Select
              aria-label="素材生成方式"
              value={String(valueFor('assetProvider', 'codex-imagegen'))}
              onValueChange={(next) => update('assetProvider', next)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="codex-imagegen">Agent 原生图像工具（Codex ImageGen / Skill）</SelectItem>
                <SelectItem value="skills-image2">skills-image2（自定义兼容 OpenAI Images API）</SelectItem>
              </SelectContent>
            </Select>
          </label>

          {String(valueFor('assetProvider', 'codex-imagegen')) === 'skills-image2' && (
            <>
              <label className="setting-field setting-field-wide">
                <span>Images API Base URL</span>
                <Input
                  type="url"
                  value={String(valueFor('image2BaseUrl', 'https://api.openai.com/v1'))}
                  onChange={(e) => update('image2BaseUrl', e.target.value)}
                  placeholder="https://api.example.com/v1"
                />
              </label>
              <label className="setting-field">
                <span>图像模型</span>
                <Input
                  value={String(valueFor('image2Model', 'gpt-image-2'))}
                  onChange={(e) => update('image2Model', e.target.value)}
                />
              </label>
              <label className="setting-field">
                <span>API Key（仅存服务端）</span>
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={String(valueFor('image2ApiKey', ''))}
                  onChange={(e) => {
                    update('image2ApiKey', e.target.value);
                    update('clearImage2ApiKey', false);
                  }}
                  placeholder={
                    field(settings, 'image2ApiKeyConfigured', 'image2_api_key_configured')
                      ? '已保存，留空表示不修改'
                      : '输入服务端图像 API Key'
                  }
                />
              </label>
              {field(settings, 'image2ApiKeyConfigured', 'image2_api_key_configured') === true && (
                <label className="setting-toggle">
                  <input
                    type="checkbox"
                    checked={valueFor('clearImage2ApiKey') === true}
                    onChange={(e) => update('clearImage2ApiKey', e.target.checked)}
                  />
                  <span>清除已保存的图像 API Key</span>
                </label>
              )}
            </>
          )}
        </div>

        <div className="settings-callout">
          <Sparkles size={15} />
          <span>
            所有素材写入各游戏独立 <code>assets/</code> 目录并校验真实文件记录，绝不使用占位图伪造通过。
          </span>
        </div>
      </Card>

      {/* 3. Production & Quotas */}
      <Card className="settings-section">
        <div className="settings-section-head">
          <div>
            <div className="eyebrow">WORKFLOW & QUOTAS</div>
            <h3>批次规模、并发与限流</h3>
          </div>
          <Bot size={17} style={{ color: 'var(--text-muted)' }} />
        </div>

        <div className="settings-grid">
          {productionFields.map(([key, label, fallback]) => (
            <label className="setting-field" key={key}>
              <span>{label}</span>
              <Input
                type="number"
                min={key === 'maxRepairAttempts' ? 0 : 1}
                max={key === 'maxConcurrency' ? 15 : undefined}
                value={String(valueFor(key, fallback))}
                onChange={(e) => update(key, Number(e.target.value))}
              />
            </label>
          ))}
          {resourceFields.map(([key, label, type, fallback]) => (
            <label className="setting-field" key={key}>
              <span>{label}</span>
              <Input
                type={type}
                min={type === 'number' ? 0 : undefined}
                value={String(valueFor(key, fallback))}
                onChange={(e) => update(key, type === 'number' ? Number(e.target.value) : e.target.value)}
              />
            </label>
          ))}
        </div>

        <div className="settings-callout">
          <Gauge size={15} />
          <span>
            全批游戏全部完成开发后才会进入统一审核屏障；全部真实 PASS 后归档至正式批次目录。累计已执行 Agent 阶段：
            <strong> {asText(field(settings, 'agentExecutions', 'agent_executions'), '0')}</strong>。
          </span>
        </div>
      </Card>
    </>
  );
}
