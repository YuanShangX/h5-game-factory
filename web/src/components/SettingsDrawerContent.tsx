import { useEffect, useState } from 'react';
import { Bot, Check, Download, Gauge, Sparkles, Zap } from 'lucide-react';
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
  const [testingImage, setTestingImage] = useState(false);
  const [imageTestResult, setImageTestResult] = useState<{ ok: boolean; text: string } | null>(null);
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
      stageTieredReasoning: true,
      assetProvider: 'codex-imagegen',
      image2BaseUrl: 'https://api.openai.com/v1',
      image2Model: 'gpt-image-1',
      blenderPath: '',
    };
    const patch: Row = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, valueFor(key, fallback)]));
    const image2ApiKey = String(valueFor('image2ApiKey', '')).trim();
    if (image2ApiKey) patch.image2ApiKey = image2ApiKey;
    if (valueFor('clearImage2ApiKey') === true) patch.clearImage2ApiKey = true;
    const result = await onSave(patch);
    if (result) setDirty(false);
  };

  const testImageProvider = async () => {
    setTestingImage(true);
    setImageTestResult(null);
    try {
      const payload: Row = {
        image2BaseUrl: String(valueFor('image2BaseUrl', 'https://api.openai.com/v1')).trim(),
        image2Model: String(valueFor('image2Model', 'gpt-image-1')).trim(),
      };
      const typedKey = String(valueFor('image2ApiKey', '')).trim();
      if (typedKey) payload.image2ApiKey = typedKey;
      const res = await request<Row>('/assets/test-provider', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setImageTestResult({ ok: true, text: asText(res.message, '生图接口连通验证通过！') });
    } catch (err) {
      setImageTestResult({ ok: false, text: err instanceof Error ? err.message : '生图连通性验证失败' });
    } finally {
      setTestingImage(false);
    }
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
            <span>阶段推理强度调度策略</span>
            <Select
              aria-label="阶段推理强度调度策略"
              value={valueFor('stageTieredReasoning', true) === false ? 'locked' : 'tiered'}
              onValueChange={(next) => update('stageTieredReasoning', next === 'tiered')}
              disabled={simulated}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tiered">按阶段智能分级（推荐：策划 xhigh 深度创意 · 2D 研发 medium / 3D high · 修复 medium）</SelectItem>
                <SelectItem value="locked">全程强制所选推理强度（如全程锁定 xhigh，耗时显著增加）</SelectItem>
              </SelectContent>
            </Select>
            <small>
              开启智能分级可避免模型在常规文件读写时消耗数千隐藏推理 Token，单游生产速度提升 5～8 倍。
            </small>
          </label>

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
              <div className="setting-field setting-field-wide" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Button type="button" variant="secondary" size="sm" disabled={testingImage || busy} onClick={() => void testImageProvider()}>
                  <Zap size={14} />
                  {testingImage ? '宿主机正在调用测试…' : '测试宿主机生图连通性'}
                </Button>
                {imageTestResult && (
                  <span style={{ fontSize: 12.5, color: imageTestResult.ok ? 'var(--success)' : 'var(--danger)' }}>
                    {imageTestResult.text}
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        <div className="settings-callout">
          <Sparkles size={15} />
          <span>
            兼容生图 API 直接由宿主机 Runner 发起请求（自动继承本机代理/网络环境），并自动完成 <code>512×512</code> 图标、<code>&lt;450KB</code> 海报与 Sprite 透明裁边入包。
          </span>
        </div>
      </Card>

      {/* 2.5. 3D Model Library & Blender */}
      <Card className="settings-section">
        <div className="settings-section-head">
          <div>
            <div className="eyebrow">3D PIPELINE & BLENDER</div>
            <h3>3D 模型库与 Blender 程序化建模</h3>
          </div>
          <Badge variant={object(field(settings, 'blenderStatus')).available ? 'default' : 'secondary'}>
            {object(field(settings, 'blenderStatus')).available
              ? asText(object(field(settings, 'blenderStatus')).version, 'Blender 可用')
              : '未配置 Blender（使用模型库+预制件）'}
          </Badge>
        </div>

        <div className="settings-grid">
          <label className="setting-field setting-field-wide">
            <span>本机 Blender 可执行路径（可选，如 D:\Blender\blender.exe）</span>
            <Input
              value={String(valueFor('blenderPath', ''))}
              onChange={(e) => update('blenderPath', e.target.value)}
              placeholder="留空则自动扫描默认安装目录；未安装时 3D 游戏使用本地 .glb 模型库 + Three.js 几何组合"
            />
            <small>
              {object(field(settings, 'blenderStatus')).available
                ? `已就绪：${asText(object(field(settings, 'blenderStatus')).executable)}`
                : asText(object(field(settings, 'blenderStatus')).reason, '复杂人物/生物优先复用顶栏「3D 模型库」，简单道具/关卡场地可调用 Blender Headless 导出 .glb。')}
            </small>
          </label>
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
            每款游戏采用双层隔离目录（<code>work/</code> 工作区 + <code>package/&lt;Game-Slug&gt;/</code> 纯净交付包），开发完成后立即并发执行静态、UTF-8 与浏览器实测审核，单款通过即刻可玩可导出。
          </span>
        </div>
      </Card>
    </>
  );
}
