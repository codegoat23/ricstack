import * as React from 'react';
import {
  CheckCircle2,
  Cpu,
  ExternalLink,
  Figma,
  Github,
  Globe,
  Play,
  Plug,
  Plus,
  Save,
  ShieldCheck,
  Trash,
  X,
  XCircle,
} from '@/components/icons';
import type { AuthTarget } from './ConnectAuthDialog';
import {
  GlassAccordion,
  GlassAccordionClose,
  GlassAccordionContent,
  GlassAccordionItem,
  GlassAccordionList,
  GlassAccordionNext,
  GlassAccordionPrevious,
  GlassAccordionTrigger,
} from '@/components/liquid-glass/glass-accordion';
import { StatusBadge } from '@/components/space-ui/status-badge';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { api } from '@/lib/api';
import { notify } from '@/lib/toast';
import type {
  DashboardConfig,
  DashboardConfigResponse,
  FigmaWatchCheckResponse,
  FigmaWatchStatusResponse,
  McpPreset,
  McpServerConfig,
  McpTestResponse,
} from '@/lib/types';
import { cn, formatRelativeTime } from '@/lib/utils';

const MCP_PRESETS: Array<{
  preset: McpPreset;
  label: string;
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  url?: string;
  authEnvVar?: string;
}> = [
  {
    preset: 'figma-desktop',
    label: 'Figma Desktop',
    id: 'figma-desktop',
    name: 'Figma Desktop MCP',
    transport: 'http',
    url: 'http://127.0.0.1:3845/mcp',
  },
  {
    preset: 'figma-remote',
    label: 'Figma Remote',
    id: 'figma-remote',
    name: 'Figma Remote MCP',
    transport: 'http',
    url: 'https://mcp.figma.com/mcp',
    authEnvVar: 'FIGMA_ACCESS_TOKEN',
  },
  {
    preset: 'github',
    label: 'GitHub',
    id: 'github-mcp',
    name: 'GitHub MCP',
    transport: 'http',
    url: 'https://api.githubcopilot.com/mcp/',
    authEnvVar: 'GITHUB_TOKEN',
  },
  {
    preset: 'linear',
    label: 'Linear',
    id: 'linear-mcp',
    name: 'Linear MCP',
    transport: 'http',
    url: 'https://mcp.linear.app/mcp',
    authEnvVar: 'LINEAR_API_KEY',
  },
  {
    preset: 'notion',
    label: 'Notion',
    id: 'notion-mcp',
    name: 'Notion MCP',
    transport: 'http',
    url: 'https://mcp.notion.com/mcp',
    authEnvVar: 'NOTION_API_KEY',
  },
  {
    preset: 'sentry',
    label: 'Sentry',
    id: 'sentry-mcp',
    name: 'Sentry MCP',
    transport: 'http',
    url: 'https://mcp.sentry.dev/mcp',
    authEnvVar: 'SENTRY_AUTH_TOKEN',
  },
  {
    preset: 'custom',
    label: 'Custom HTTP',
    id: 'custom-mcp',
    name: 'Custom MCP Server',
    transport: 'http',
    url: 'http://127.0.0.1:8080/mcp',
  },
];

function parseFigmaPreview(
  raw: string,
): { valid: boolean; fileKey?: string; nodeId?: string; error?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (!/^(?:www\.)?figma\.com$/i.test(u.hostname)) {
      return { valid: false, error: 'Host must be figma.com' };
    }
    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts[0] || !['design', 'file', 'board', 'proto', 'make'].includes(parts[0])) {
      return { valid: false, error: 'Expected /design/, /file/, /board/, or /proto/ URL' };
    }
    const branchIdx = parts.indexOf('branch');
    const fileKey = branchIdx >= 0 ? parts[branchIdx + 1] : parts[1];
    if (!fileKey) return { valid: false, error: 'Missing Figma file key' };
    const nodeParam = u.searchParams.get('node-id');
    return {
      valid: true,
      fileKey,
      nodeId: nodeParam ? nodeParam.replace(/-/g, ':') : undefined,
    };
  } catch {
    return { valid: false, error: 'Enter a valid URL (https://www.figma.com/design/...)' };
  }
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-2.5 rounded-lg border border-border/80 bg-background/60 px-2.5 py-2 text-left transition-colors hover:border-border-strong cursor-pointer"
    >
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground">{label}</div>
        {description && <div className="text-[10px] text-muted-foreground">{description}</div>}
      </div>
      <span
        className={cn(
          'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border transition-colors',
          checked ? 'border-primary bg-primary' : 'border-border-strong bg-muted',
        )}
      >
        <span
          className={cn(
            'inline-block h-3 w-3 rounded-full transition-transform',
            checked ? 'translate-x-4 bg-primary-foreground' : 'translate-x-0.5 bg-muted-foreground',
          )}
        />
      </span>
    </button>
  );
}

export interface ConfigSidebarProps {
  configData: DashboardConfigResponse | null;
  figmaWatch?: FigmaWatchStatusResponse | null;
  figmaWatchBusy?: boolean;
  interactiveEnabled?: boolean;
  onConfigSaved: (next: DashboardConfigResponse) => void;
  onOpenAuth: (target: AuthTarget) => void;
  onCheckFigmaWatch?: () => Promise<FigmaWatchCheckResponse>;
  onApproveFigmaProposal?: (proposalId: string) => Promise<void>;
  onDismissFigmaProposal?: (proposalId: string) => Promise<void>;
}

export function ConfigSidebar({
  configData,
  figmaWatch,
  figmaWatchBusy = false,
  interactiveEnabled = false,
  onConfigSaved,
  onOpenAuth,
  onCheckFigmaWatch,
  onApproveFigmaProposal,
  onDismissFigmaProposal,
}: ConfigSidebarProps) {
  const [draft, setDraft] = React.useState<DashboardConfig | null>(configData?.config ?? null);
  const [dirty, setDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null,
  );

  const [testingKey, setTestingKey] = React.useState<string | null>(null);
  const [testResults, setTestResults] = React.useState<Record<string, McpTestResponse>>({});
  const [watchFeedback, setWatchFeedback] = React.useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [addingMcp, setAddingMcp] = React.useState(false);
  const [newServer, setNewServer] = React.useState<{
    id: string;
    name: string;
    preset: McpPreset;
    transport: 'http' | 'stdio';
    url: string;
    command: string;
    argsText: string;
    authEnvVar: string;
  }>({
    id: '',
    name: '',
    preset: 'custom',
    transport: 'http',
    url: '',
    command: '',
    argsText: '',
    authEnvVar: '',
  });
  const [recipientsInput, setRecipientsInput] = React.useState('');

  React.useEffect(() => {
    if (configData?.config && !dirty) {
      setDraft(structuredClone(configData.config));
      setRecipientsInput(configData.config.notifications.email.defaultRecipients.join(', '));
    }
  }, [configData, dirty]);

  const mutateDraft = (updater: (next: DashboardConfig) => void) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const copy = structuredClone(prev);
      updater(copy);
      return copy;
    });
    setDirty(true);
    setStatusMsg(null);
  };

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const recipients = recipientsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await api.updateConfig({
        figma: draft.figma,
        mcp: draft.mcp,
        workflow: draft.workflow,
        github: draft.github,
        notifications: {
          publicBaseUrl: draft.notifications.publicBaseUrl,
          email: {
            provider: draft.notifications.email.provider,
            from: draft.notifications.email.from ?? '',
            defaultRecipients: recipients,
          },
        },
      });
      setDraft(structuredClone(updated.config));
      setRecipientsInput(updated.config.notifications.email.defaultRecipients.join(', '));
      setDirty(false);
      setStatusMsg({ kind: 'ok', text: 'Saved to .ricstack/config.yaml' });
      notify.success('Configuration saved', 'Updated .ricstack/config.yaml');
      onConfigSaved(updated);
    } catch (err) {
      const msg = (err as Error).message;
      setStatusMsg({ kind: 'err', text: msg });
      notify.error('Failed to save config', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!configData?.config) return;
    setDraft(structuredClone(configData.config));
    setRecipientsInput(configData.config.notifications.email.defaultRecipients.join(', '));
    setDirty(false);
    setStatusMsg(null);
    notify.info('Changes discarded', 'Restored saved .ricstack/config.yaml values');
  };

  const runProbe = async (
    key: string,
    payload: {
      connectionId?: string;
      url?: string;
      transport?: 'http' | 'stdio';
      authEnvVar?: string;
    },
  ) => {
    setTestingKey(key);
    try {
      const res = await api.testMcpServer(payload);
      setTestResults((prev) => ({ ...prev, [key]: res }));
      if (res.ok) {
        notify.success(
          `${res.serverInfo?.name ?? 'MCP server'} connected`,
          `${res.toolsCount} tool${res.toolsCount === 1 ? '' : 's'} ready · ${res.latencyMs}ms`,
        );
      } else {
        notify.error(
          res.authRequired ? 'Authentication required' : 'MCP connection failed',
          res.error ?? 'Could not reach MCP server.',
        );
      }
    } catch (err) {
      const msg = (err as Error).message;
      setTestResults((prev) => ({
        ...prev,
        [key]: {
          ok: false,
          latencyMs: 0,
          toolsCount: 0,
          toolNames: [],
          error: msg,
        },
      }));
      notify.error('MCP test failed', msg);
    } finally {
      setTestingKey(null);
    }
  };

  const applyPreset = (p: (typeof MCP_PRESETS)[number]) => {
    const existingIds = new Set((draft?.mcp.servers ?? []).map((s) => s.id));
    let candidateId = p.id;
    let suffix = 2;
    while (existingIds.has(candidateId)) {
      candidateId = `${p.id}-${suffix++}`;
    }
    setNewServer({
      id: candidateId,
      name: p.name,
      preset: p.preset,
      transport: p.transport,
      url: p.url ?? '',
      command: '',
      argsText: '',
      authEnvVar: p.authEnvVar ?? '',
    });
    setAddingMcp(true);
  };

  const handleAddMcpServer = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = newServer.id
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!cleanId || !newServer.name.trim()) {
      setStatusMsg({ kind: 'err', text: 'Provide a valid server ID and display name.' });
      return;
    }
    if (draft?.mcp.servers.some((s) => s.id === cleanId)) {
      setStatusMsg({ kind: 'err', text: `An MCP server with id "${cleanId}" already exists.` });
      return;
    }
    if (newServer.transport === 'http' && !newServer.url.trim()) {
      setStatusMsg({ kind: 'err', text: 'HTTP MCP servers require a URL.' });
      return;
    }
    if (newServer.transport === 'stdio' && !newServer.command.trim()) {
      setStatusMsg({ kind: 'err', text: 'Stdio MCP servers require a command.' });
      return;
    }

    const entry: McpServerConfig = {
      id: cleanId,
      name: newServer.name.trim(),
      preset: newServer.preset,
      enabled: true,
      transport: newServer.transport,
      ...(newServer.transport === 'http'
        ? { url: newServer.url.trim() }
        : {
            command: newServer.command.trim(),
            ...(newServer.argsText.trim()
              ? { args: newServer.argsText.trim().split(/\s+/) }
              : {}),
          }),
      ...(newServer.authEnvVar.trim()
        ? { authEnvVar: newServer.authEnvVar.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_') }
        : {}),
    };

    mutateDraft((d) => {
      d.mcp.servers.push(entry);
    });
    notify.info('MCP server added', `${entry.name} — click Save Config to persist.`);
    setAddingMcp(false);
    setNewServer({
      id: '',
      name: '',
      preset: 'custom',
      transport: 'http',
      url: '',
      command: '',
      argsText: '',
      authEnvVar: '',
    });
  };

  const figmaPreview = React.useMemo(
    () => parseFigmaPreview(draft?.figma.designUrl ?? ''),
    [draft?.figma.designUrl],
  );
  const envStatus = configData?.envStatus ?? {};
  const connections = configData?.connections ?? {};
  const enabledMcpCount = (draft?.mcp.servers ?? []).filter((s) => s.enabled).length;
  const figmaConn = connections['figma-mcp'];
  const githubConn = connections.github;
  const openaiConn = connections.openai;
  const anthropicConn = connections.anthropic;
  const geminiConn = connections.gemini;
  const mailmooseConn = connections.mailmoose;
  const isFigmaDesktop = Boolean(
    draft?.figma.mcpUrl.includes('127.0.0.1') || draft?.figma.mcpUrl.includes('localhost'),
  );

  const saveBar = (
    <div className="mt-2 space-y-2 border-t border-border/70 pt-2.5">
      {statusMsg && (
        <div
          className={cn(
            'rounded-md border px-2.5 py-1.5 text-[11px]',
            statusMsg.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-500 dark:text-rose-300',
          )}
        >
          {statusMsg.text}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!dirty || saving}
          onClick={handleReset}
        >
          Reset
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!dirty || saving || !configData?.writable || figmaPreview?.valid === false}
          onClick={() => void handleSave()}
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save Config'}
        </Button>
      </div>
    </div>
  );

  return (
    <aside
      aria-label="Configuration sidebar"
      className="pointer-events-none fixed left-4 top-16 z-30 flex w-[min(calc(100vw-2rem),27rem)] items-start"
    >
      <GlassAccordion
        tempo="quick"
        className="flex items-start gap-2.5 [&_[data-glass-accordion-control]]:pointer-events-auto [&_[data-glass-accordion-item]]:pointer-events-auto"
      >
        <div className="flex flex-col gap-2 pt-0.5">
          <GlassAccordionPrevious />
          <GlassAccordionNext />
          <GlassAccordionClose />
        </div>

        <GlassAccordionList className="gap-2">
          {/* 1. FIGMA */}
          <GlassAccordionItem value="figma">
            <GlassAccordionTrigger className="h-11 gap-2.5 px-4 text-[15px]">
              <Figma className="h-4.5 w-4.5 shrink-0" />
              <span>Figma</span>
              {draft?.figma.designUrl && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
              )}
            </GlassAccordionTrigger>
            <GlassAccordionContent className="w-[min(21rem,82vw)] max-h-[68vh] overflow-y-auto p-4 text-xs">
              {!draft ? (
                <p className="text-muted-foreground">Loading configuration...</p>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Figma className="h-3.5 w-3.5" />
                      Figma Design &amp; MCP
                    </span>
                    <StatusBadge
                      tone={draft.figma.enabled ? 'success' : 'neutral'}
                      label={draft.figma.enabled ? 'Enabled' : 'Disabled'}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-medium text-foreground">
                        Project Figma Design URL
                      </label>
                      {figmaPreview?.valid && draft.figma.designUrl && (
                        <a
                          href={draft.figma.designUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                        >
                          Open <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                    <Input
                      placeholder="https://www.figma.com/design/<fileKey>/Project?node-id=..."
                      value={draft.figma.designUrl ?? ''}
                      onChange={(e) =>
                        mutateDraft((d) => {
                          d.figma.designUrl = e.target.value;
                        })
                      }
                    />
                    {figmaPreview && !figmaPreview.valid && (
                      <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-500 dark:text-rose-300">
                        <span>{figmaPreview.error}</span>
                      </div>
                    )}
                  </div>

                  <ToggleRow
                    label="Enable Figma Inspection"
                    description="Fetch design context before spec stage"
                    checked={draft.figma.enabled}
                    onChange={(next) =>
                      mutateDraft((d) => {
                        d.figma.enabled = next;
                      })
                    }
                  />

                  <div className="grid grid-cols-2 gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={
                        draft.figma.mcpUrl === 'http://127.0.0.1:3845/mcp' ? 'default' : 'outline'
                      }
                      onClick={() =>
                        mutateDraft((d) => {
                          d.figma.mcpUrl = 'http://127.0.0.1:3845/mcp';
                        })
                      }
                    >
                      Desktop MCP
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={
                        draft.figma.mcpUrl === 'https://mcp.figma.com/mcp' ? 'default' : 'outline'
                      }
                      onClick={() =>
                        mutateDraft((d) => {
                          d.figma.mcpUrl = 'https://mcp.figma.com/mcp';
                        })
                      }
                    >
                      Remote MCP
                    </Button>
                  </div>

                  <Input
                    value={draft.figma.mcpUrl}
                    onChange={(e) =>
                      mutateDraft((d) => {
                        d.figma.mcpUrl = e.target.value;
                      })
                    }
                    placeholder="http://127.0.0.1:3845/mcp"
                    className="font-mono text-[11px]"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {isFigmaDesktop ? (
                        <Badge variant="success" className="text-[10px]">
                          Desktop · No auth
                        </Badge>
                      ) : figmaConn?.connected ? (
                        <Badge variant="success" className="max-w-[140px] truncate text-[10px]">
                          {figmaConn.accountLabel ??
                            (figmaConn.method === 'oauth' ? 'OAuth connected' : 'Connected')}
                        </Badge>
                      ) : (
                        <Badge variant="warning" className="text-[10px]">
                          Sign in required
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!isFigmaDesktop && (
                        <Button
                          type="button"
                          size="xs"
                          variant={figmaConn?.connected ? 'outline' : 'default'}
                          onClick={() =>
                            onOpenAuth({
                              connectionId: 'figma-mcp',
                              title: 'Figma MCP',
                              kind: 'figma',
                              mcpUrl: draft.figma.mcpUrl,
                              summary: figmaConn,
                            })
                          }
                        >
                          <ShieldCheck className="h-3 w-3" />
                          {figmaConn?.connected ? 'Manage' : 'Connect'}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={testingKey === '__figma__'}
                        onClick={() =>
                          void runProbe('__figma__', {
                            connectionId: 'figma-mcp',
                            url: draft.figma.mcpUrl,
                            transport: 'http',
                            authEnvVar: draft.figma.mcpUrl.includes('mcp.figma.com')
                              ? 'FIGMA_ACCESS_TOKEN'
                              : undefined,
                          })
                        }
                      >
                        <Play className="h-3 w-3" />
                        {testingKey === '__figma__' ? 'Testing...' : 'Test'}
                      </Button>
                    </div>
                  </div>

                  {testResults.__figma__ && <McpProbeBadge result={testResults.__figma__} />}

                  <div className="h-px bg-border/70" />

                  {/* Figma Design-Change Watcher */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Design Drift Watcher
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={figmaWatchBusy || !draft.figma.designUrl || !onCheckFigmaWatch}
                        onClick={async () => {
                          if (!onCheckFigmaWatch) return;
                          setWatchFeedback(null);
                          try {
                            const res = await onCheckFigmaWatch();
                            if (res.status === 'baseline_captured') {
                              const msg =
                                'Baseline captured. Future edits will trigger an approval prompt.';
                              setWatchFeedback({ kind: 'ok', text: msg });
                              notify.success('Figma baseline captured', msg);
                            } else if (res.status === 'change_detected') {
                              const msg = `Change detected: ${res.proposal?.title ?? 'review proposal below'}`;
                              setWatchFeedback({ kind: 'ok', text: msg });
                            } else {
                              setWatchFeedback({
                                kind: 'ok',
                                text: 'No changes since last baseline.',
                              });
                              notify.info('Figma up to date', 'No design changes since last check.');
                            }
                          } catch (err) {
                            const msg = (err as Error).message;
                            setWatchFeedback({ kind: 'err', text: msg });
                            notify.error('Figma check failed', msg);
                          }
                        }}
                      >
                        {figmaWatchBusy ? (
                          <>
                            <AgentOrb state="searching" orbSize={20} active />
                            Checking...
                          </>
                        ) : (
                          'Check Now'
                        )}
                      </Button>
                    </div>

                    <ToggleRow
                      label="Auto-check Figma file"
                      description="Ask for approval whenever you edit the design"
                      checked={Boolean(draft.figma.watch?.enabled)}
                      onChange={(next) =>
                        mutateDraft((d) => {
                          d.figma.watch = {
                            enabled: next,
                            intervalMinutes: d.figma.watch?.intervalMinutes ?? 10,
                            notifyEmail: d.figma.watch?.notifyEmail ?? false,
                          };
                        })
                      }
                    />

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground">Check every</span>
                      <Select
                        value={String(draft.figma.watch?.intervalMinutes ?? 10)}
                        onChange={(e) =>
                          mutateDraft((d) => {
                            d.figma.watch = {
                              enabled: d.figma.watch?.enabled ?? false,
                              intervalMinutes: Number(e.target.value) || 10,
                              notifyEmail: d.figma.watch?.notifyEmail ?? false,
                            };
                          })
                        }
                        className="h-7 w-24 text-[11px]"
                      >
                        <option value="5">5 min</option>
                        <option value="10">10 min</option>
                        <option value="30">30 min</option>
                        <option value="60">60 min</option>
                      </Select>
                    </div>

                    {figmaWatch?.state && (
                      <div className="rounded-md border border-border/70 bg-background/60 px-2.5 py-1.5 font-mono text-[10px] text-muted-foreground">
                        <div>
                          Baseline:{' '}
                          <span className="text-foreground">
                            {figmaWatch.state.lastVersionId?.slice(0, 12) ?? 'captured'}
                          </span>{' '}
                          ({figmaWatch.state.lastSource === 'rest_versions' ? 'REST' : 'Desktop MCP'})
                        </div>
                        <div>Checked {formatRelativeTime(figmaWatch.state.lastCheckedAt)}</div>
                        {figmaWatch.state.lastError && (
                          <div className="mt-0.5 text-rose-400">{figmaWatch.state.lastError}</div>
                        )}
                      </div>
                    )}

                    {watchFeedback && (
                      <div
                        className={cn(
                          'rounded-md border px-2 py-1 text-[10px]',
                          watchFeedback.kind === 'ok'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                            : 'border-rose-500/35 bg-rose-500/10 text-rose-500 dark:text-rose-300',
                        )}
                      >
                        {watchFeedback.text}
                      </div>
                    )}

                    {(figmaWatch?.proposals ?? [])
                      .filter((p) => p.status === 'pending_approval')
                      .slice(0, 2)
                      .map((p) => (
                        <div
                          key={p.id}
                          className="space-y-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px]"
                        >
                          <div className="font-semibold text-foreground">{p.title}</div>
                          <ul className="space-y-0.5 text-[10px] text-muted-foreground">
                            {p.summary.slice(0, 3).map((s, idx) => (
                              <li key={idx}>• {s}</li>
                            ))}
                          </ul>
                          <div className="flex items-center justify-end gap-1.5 pt-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => void onDismissFigmaProposal?.(p.id)}
                            >
                              Dismiss
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              onClick={() => void onApproveFigmaProposal?.(p.id)}
                            >
                              Approve &amp; Run
                            </Button>
                          </div>
                        </div>
                      ))}
                  </div>

                  {saveBar}
                </div>
              )}
            </GlassAccordionContent>
          </GlassAccordionItem>

          {/* 2. AGENTS (MCP Connections + Agent Workflow Checkpoints) */}
          <GlassAccordionItem value="agents">
            <GlassAccordionTrigger className="h-11 gap-2.5 px-4 text-[15px]">
              <Cpu className="h-4.5 w-4.5 shrink-0" />
              <span>Agents</span>
              {enabledMcpCount > 0 && (
                <Badge variant="outline" className="px-1.5 py-0 font-mono text-[9px]">
                  {enabledMcpCount} MCP
                </Badge>
              )}
            </GlassAccordionTrigger>
            <GlassAccordionContent className="w-[min(21rem,82vw)] max-h-[68vh] overflow-y-auto p-4 text-xs">
              {!draft ? (
                <p className="text-muted-foreground">Loading configuration...</p>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Plug className="h-3.5 w-3.5" />
                      Agent MCP Servers
                    </span>
                    {!addingMcp && (
                      <button
                        type="button"
                        onClick={() => applyPreset(MCP_PRESETS[MCP_PRESETS.length - 1]!)}
                        className="text-[11px] font-medium text-primary hover:underline cursor-pointer"
                      >
                        + Custom
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {MCP_PRESETS.map((p) => (
                      <button
                        key={p.preset}
                        type="button"
                        onClick={() => applyPreset(p)}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background/60 px-2 py-1 text-[10px] font-medium text-foreground transition-colors hover:border-border-strong hover:bg-accent cursor-pointer"
                      >
                        <Plus className="h-2.5 w-2.5" />
                        {p.label}
                      </button>
                    ))}
                  </div>

                  {addingMcp && (
                    <form
                      onSubmit={handleAddMcpServer}
                      className="space-y-2 rounded-lg border border-border-strong bg-background/80 p-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-foreground">Connect MCP</span>
                        <button
                          type="button"
                          onClick={() => setAddingMcp(false)}
                          aria-label="Cancel add MCP server"
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <Input
                          required
                          placeholder="id (e.g. linear)"
                          value={newServer.id}
                          onChange={(e) => setNewServer((s) => ({ ...s, id: e.target.value }))}
                          className="font-mono text-[11px]"
                        />
                        <Input
                          required
                          placeholder="Name"
                          value={newServer.name}
                          onChange={(e) => setNewServer((s) => ({ ...s, name: e.target.value }))}
                          className="text-[11px]"
                        />
                      </div>
                      <Select
                        value={newServer.transport}
                        onChange={(e) =>
                          setNewServer((s) => ({
                            ...s,
                            transport: e.target.value as 'http' | 'stdio',
                          }))
                        }
                      >
                        <option value="http">Streamable HTTP (URL)</option>
                        <option value="stdio">Stdio (CLI Command)</option>
                      </Select>
                      {newServer.transport === 'http' ? (
                        <Input
                          required
                          placeholder="https://mcp.example.com/mcp"
                          value={newServer.url}
                          onChange={(e) => setNewServer((s) => ({ ...s, url: e.target.value }))}
                          className="font-mono text-[11px]"
                        />
                      ) : (
                        <div className="space-y-1.5">
                          <Input
                            required
                            placeholder="Command (e.g. npx)"
                            value={newServer.command}
                            onChange={(e) =>
                              setNewServer((s) => ({ ...s, command: e.target.value }))
                            }
                            className="font-mono text-[11px]"
                          />
                          <Input
                            placeholder="Args (space-separated)"
                            value={newServer.argsText}
                            onChange={(e) =>
                              setNewServer((s) => ({ ...s, argsText: e.target.value }))
                            }
                            className="font-mono text-[11px]"
                          />
                        </div>
                      )}
                      <Input
                        placeholder="Optional env var fallback (or sign in via Connect)"
                        value={newServer.authEnvVar}
                        onChange={(e) =>
                          setNewServer((s) => ({ ...s, authEnvVar: e.target.value }))
                        }
                        className="font-mono text-[11px]"
                      />
                      <div className="flex justify-end gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setAddingMcp(false)}
                        >
                          Cancel
                        </Button>
                        <Button type="submit" size="xs">
                          <Plus className="h-3 w-3" />
                          Add
                        </Button>
                      </div>
                    </form>
                  )}

                  {draft.mcp.servers.length > 0 && (
                    <div className="space-y-1.5">
                      {draft.mcp.servers.map((srv) => {
                        const probe = testResults[srv.id];
                        const connId = `mcp:${srv.id}`;
                        const conn = connections[connId];
                        const isLocal = Boolean(
                          srv.url?.includes('127.0.0.1') || srv.url?.includes('localhost'),
                        );
                        const needsAuth =
                          Boolean(probe?.authRequired) ||
                          (srv.transport === 'http' && !isLocal && !conn?.connected);
                        return (
                          <div
                            key={srv.id}
                            className="space-y-1.5 rounded-lg border border-border/80 bg-background/60 p-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <Globe className="h-3 w-3 shrink-0 text-muted-foreground" />
                                  <span className="truncate text-xs font-medium text-foreground">
                                    {srv.name}
                                  </span>
                                </div>
                                <div className="truncate font-mono text-[10px] text-muted-foreground">
                                  {srv.transport === 'http'
                                    ? srv.url
                                    : `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}`}
                                </div>
                              </div>
                              <button
                                type="button"
                                aria-label={`Remove ${srv.name}`}
                                onClick={() => {
                                  mutateDraft((d) => {
                                    d.mcp.servers = d.mcp.servers.filter((s) => s.id !== srv.id);
                                  });
                                  notify.info('MCP server removed', `${srv.name} — save config to apply.`);
                                }}
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-rose-400 cursor-pointer"
                              >
                                <Trash className="h-3 w-3" />
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex flex-wrap items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    mutateDraft((d) => {
                                      const target = d.mcp.servers.find((s) => s.id === srv.id);
                                      if (target) target.enabled = !target.enabled;
                                    })
                                  }
                                  className="text-[10px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                                >
                                  {srv.enabled ? '● On' : '○ Off'}
                                </button>
                                {conn?.connected ? (
                                  <Badge variant="success" className="max-w-[110px] truncate text-[9px]">
                                    {conn.accountLabel ??
                                      (conn.method === 'oauth' ? 'OAuth' : 'Connected')}
                                  </Badge>
                                ) : srv.transport === 'http' && !isLocal ? (
                                  <Badge variant="outline" className="text-[9px]">
                                    Not signed in
                                  </Badge>
                                ) : null}
                              </div>
                              <div className="flex items-center gap-1">
                                {srv.transport === 'http' && (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant={needsAuth ? 'default' : 'outline'}
                                    onClick={() =>
                                      onOpenAuth({
                                        connectionId: connId,
                                        title: srv.name,
                                        kind:
                                          srv.preset === 'figma-remote' ||
                                          srv.url?.includes('mcp.figma.com')
                                            ? 'figma'
                                            : 'mcp',
                                        mcpUrl: srv.url,
                                        summary: conn,
                                      })
                                    }
                                  >
                                    <ShieldCheck className="h-2.5 w-2.5" />
                                    {conn?.connected ? 'Auth' : 'Connect'}
                                  </Button>
                                )}
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={testingKey === srv.id}
                                  onClick={() =>
                                    void runProbe(srv.id, {
                                      connectionId: connId,
                                      url: srv.url,
                                      transport: srv.transport,
                                      authEnvVar: srv.authEnvVar,
                                    })
                                  }
                                >
                                  <Play className="h-2.5 w-2.5" />
                                  {testingKey === srv.id ? '...' : 'Test'}
                                </Button>
                              </div>
                            </div>
                            {probe && <McpProbeBadge result={probe} />}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="h-px bg-border/70" />

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Agent Checkpoints &amp; Loop
                    </div>
                    <ToggleRow
                      label="Approve After Architecture"
                      checked={draft.workflow.approvalCheckpoints.afterArchitecture}
                      onChange={(v) =>
                        mutateDraft((d) => {
                          d.workflow.approvalCheckpoints.afterArchitecture = v;
                        })
                      }
                    />
                    <ToggleRow
                      label="Approve Before Delivery"
                      checked={draft.workflow.approvalCheckpoints.beforeDelivery}
                      onChange={(v) =>
                        mutateDraft((d) => {
                          d.workflow.approvalCheckpoints.beforeDelivery = v;
                        })
                      }
                    />
                    <ToggleRow
                      label="Enable Architect Stage"
                      checked={draft.workflow.enableArchitectStage}
                      onChange={(v) =>
                        mutateDraft((d) => {
                          d.workflow.enableArchitectStage = v;
                        })
                      }
                    />
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-muted-foreground">Max Rounds (1–10)</span>
                      <Input
                        type="number"
                        min={1}
                        max={10}
                        value={draft.workflow.maxRounds}
                        onChange={(e) => {
                          const n = Math.max(1, Math.min(10, Number(e.target.value) || 1));
                          mutateDraft((d) => {
                            d.workflow.maxRounds = n;
                          });
                        }}
                        className="h-7 w-16 font-mono text-xs"
                      />
                    </div>
                  </div>

                  {saveBar}
                </div>
              )}
            </GlassAccordionContent>
          </GlassAccordionItem>

          {/* 3. GITHUB */}
          <GlassAccordionItem value="github">
            <GlassAccordionTrigger className="h-11 gap-2.5 px-4 text-[15px]">
              <Github className="h-4.5 w-4.5 shrink-0" />
              <span>GitHub</span>
            </GlassAccordionTrigger>
            <GlassAccordionContent className="w-[min(21rem,82vw)] max-h-[68vh] overflow-y-auto p-4 text-xs">
              {!draft ? (
                <p className="text-muted-foreground">Loading configuration...</p>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Github className="h-3.5 w-3.5" />
                      GitHub &amp; Accounts
                    </span>
                    <StatusBadge
                      tone={interactiveEnabled ? 'success' : 'neutral'}
                      label={interactiveEnabled ? 'Live' : 'Read-only'}
                    />
                  </div>

                  {/* Direct Account Connections (Zero Env Vars) */}
                  <div className="space-y-1.5 rounded-lg border border-border/80 bg-background/60 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-foreground">GitHub Account</div>
                        <div className="truncate text-[10px] text-muted-foreground">
                          {githubConn?.connected
                            ? githubConn.accountLabel ??
                              (githubConn.source === 'env' ? 'Via GITHUB_TOKEN' : 'Connected')
                            : 'Sign in to unlock Ghost live delivery'}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant={githubConn?.connected ? 'outline' : 'default'}
                        onClick={() =>
                          onOpenAuth({
                            connectionId: 'github',
                            title: 'GitHub',
                            kind: 'github',
                            summary: githubConn,
                          })
                        }
                      >
                        <ShieldCheck className="h-3 w-3" />
                        {githubConn?.connected ? 'Manage' : 'Connect'}
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="space-y-1">
                      <label className="text-[10px] text-muted-foreground">Owner</label>
                      <Input
                        placeholder="owner"
                        value={draft.github.owner ?? ''}
                        onChange={(e) =>
                          mutateDraft((d) => {
                            d.github.owner = e.target.value;
                          })
                        }
                        className="font-mono text-[11px]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] text-muted-foreground">Repo</label>
                      <Input
                        placeholder="repo"
                        value={draft.github.repo ?? ''}
                        onChange={(e) =>
                          mutateDraft((d) => {
                            d.github.repo = e.target.value;
                          })
                        }
                        className="font-mono text-[11px]"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] text-muted-foreground">Issue Queue Label</label>
                    <Input
                      placeholder="factory"
                      value={draft.github.labels.queue}
                      onChange={(e) =>
                        mutateDraft((d) => {
                          d.github.labels.queue = e.target.value;
                        })
                      }
                      className="font-mono text-[11px]"
                    />
                  </div>

                  <ToggleRow
                    label="Auto-merge Approved PRs"
                    description="Merge once gates & reviews pass"
                    checked={draft.workflow.autoMergeApproved}
                    onChange={(v) =>
                      mutateDraft((d) => {
                        d.workflow.autoMergeApproved = v;
                      })
                    }
                  />

                  <div className="h-px bg-border/70" />

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Notifications (MailMoose)
                    </div>
                    <Select
                      value={draft.notifications.email.provider}
                      onChange={(e) =>
                        mutateDraft((d) => {
                          d.notifications.email.provider = e.target.value as 'mailmoose' | 'none';
                        })
                      }
                    >
                      <option value="mailmoose">MailMoose HTTP API</option>
                      <option value="none">Disabled</option>
                    </Select>
                    <Input
                      placeholder="Default recipients (comma-separated)"
                      value={recipientsInput}
                      onChange={(e) => {
                        setRecipientsInput(e.target.value);
                        setDirty(true);
                        setStatusMsg(null);
                      }}
                      className="text-[11px]"
                    />
                  </div>

                  <div className="h-px bg-border/70" />

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Connected Provider Vault
                    </div>
                    {[
                      {
                        id: 'openai',
                        label: 'OpenAI Models',
                        kind: 'openai' as const,
                        conn: openaiConn,
                        envSet: Boolean(envStatus.OPENAI_API_KEY),
                      },
                      {
                        id: 'anthropic',
                        label: 'Anthropic (Claude)',
                        kind: 'anthropic' as const,
                        conn: anthropicConn,
                        envSet: Boolean(envStatus.ANTHROPIC_API_KEY),
                      },
                      {
                        id: 'gemini',
                        label: 'Google Gemini',
                        kind: 'gemini' as const,
                        conn: geminiConn,
                        envSet: Boolean(envStatus.GEMINI_API_KEY),
                      },
                      {
                        id: 'mailmoose',
                        label: 'MailMoose Email',
                        kind: 'mailmoose' as const,
                        conn: mailmooseConn,
                        envSet: Boolean(envStatus.MAILMOOSE_API_KEY),
                      },
                    ].map((item) => {
                      const isConnected = Boolean(item.conn?.connected || item.envSet);
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">{item.label}</div>
                            <div className="truncate text-[10px] text-muted-foreground">
                              {item.conn?.connected
                                ? item.conn.accountLabel ?? `Connected (${item.conn.source})`
                                : item.envSet
                                  ? 'Connected via env'
                                  : 'Not connected'}
                            </div>
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant={isConnected ? 'outline' : 'default'}
                            onClick={() =>
                              onOpenAuth({
                                connectionId: item.id,
                                title: item.label,
                                kind: item.kind,
                                summary: item.conn,
                              })
                            }
                          >
                            {isConnected ? 'Manage' : 'Connect'}
                          </Button>
                        </div>
                      );
                    })}
                  </div>

                  {saveBar}
                </div>
              )}
            </GlassAccordionContent>
          </GlassAccordionItem>
        </GlassAccordionList>
      </GlassAccordion>
    </aside>
  );
}

function McpProbeBadge({ result }: { result: McpTestResponse }) {
  return (
    <div
      className={cn(
        'space-y-1 rounded-md border px-2 py-1.5 text-[10px]',
        result.ok
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
          : 'border-rose-500/30 bg-rose-500/10 text-rose-500 dark:text-rose-300',
      )}
    >
      <div className="flex items-center justify-between gap-2 font-mono">
        <span className="inline-flex items-center gap-1 font-medium">
          {result.ok ? (
            <CheckCircle2 className="h-3 w-3 shrink-0" weight="Filled" />
          ) : (
            <XCircle className="h-3 w-3 shrink-0" weight="Filled" />
          )}
          {result.ok
            ? `${result.serverInfo?.name ?? 'Connected'} · ${result.toolsCount} tools`
            : 'Connection failed'}
        </span>
        <span>{result.latencyMs}ms</span>
      </div>
      {result.error && <p className="break-words opacity-90">{result.error}</p>}
      {result.ok && result.toolNames.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {result.toolNames.slice(0, 5).map((t) => (
            <span
              key={t}
              className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[9px] text-foreground"
            >
              {t}
            </span>
          ))}
          {result.toolNames.length > 5 && (
            <span className="font-mono text-[9px] opacity-80">
              +{result.toolNames.length - 5} more
            </span>
          )}
        </div>
      )}
    </div>
  );
}
