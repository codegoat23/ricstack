import * as React from 'react';
import {
  ChevronDown,
  Cpu,
  Figma,
  GitBranch,
  Globe,
  Mail,
  RotateCw,
  Server,
  ShieldCheck,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import type { AuthTarget } from '@/features/config/ConnectAuthDialog';
import { api } from '@/lib/api';
import { notify } from '@/lib/toast';
import type {
  ConnectionSummary,
  DashboardConfigResponse,
  JobDetailResponse,
  McpTestResponse,
  SystemModelsResponse,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { Collapse, CountdownRing, Shimmer, Swap, useNow } from './ops-motion';
import { HistoryBars, OpsPanel, StatusDot } from './ops-ui';

type ServiceTone = 'positive' | 'warning' | 'danger' | 'neutral';

interface ProviderRow {
  id: string;
  name: string;
  detail: string;
  statusLabel: string;
  tone: ServiceTone;
  p50Ms: number | null;
  usedBy: string;
  note: string;
  icon: React.ReactNode;
  history: Array<{ key: string; status: string; title: string }>;
  tools?: string[];
  authTarget?: AuthTarget;
  connectedSummary?: ConnectionSummary;
}

export function OperationsProvidersTab({
  configData,
  modelsCatalog,
  detail,
  onOpenAuth,
  onRefreshModels,
}: {
  configData: DashboardConfigResponse | null;
  modelsCatalog?: SystemModelsResponse | null;
  detail: JobDetailResponse | null;
  onOpenAuth: (target: AuthTarget) => void;
  onRefreshModels?: () => void;
}) {
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [probes, setProbes] = React.useState<Record<string, McpTestResponse>>({});
  const [refreshing, setRefreshing] = React.useState(false);
  const [updatedAt, setUpdatedAt] = React.useState<number>(Date.now());
  const periodMs = 60_000;
  const now = useNow(1000);
  const leftSec = Math.max(0, Math.ceil((updatedAt + periodMs - now) / 1000));

  const probeAllMcp = React.useCallback(async (announce = false) => {
    if (!configData) return;
    setRefreshing(true);
    try {
      const targets: Array<{
        key: string;
        connectionId: string;
        url: string;
        transport: 'http' | 'stdio';
        authEnvVar?: string;
      }> = [];
      if (configData.config.figma.enabled) {
        targets.push({
          key: 'figma-mcp',
          connectionId: 'figma-mcp',
          url: configData.config.figma.mcpUrl,
          transport: 'http',
          authEnvVar: configData.config.figma.mcpUrl.includes('mcp.figma.com')
            ? 'FIGMA_ACCESS_TOKEN'
            : undefined,
        });
      }
      for (const srv of configData.config.mcp.servers) {
        if (srv.enabled && srv.transport === 'http' && srv.url) {
          targets.push({
            key: `mcp:${srv.id}`,
            connectionId: `mcp:${srv.id}`,
            url: srv.url,
            transport: 'http',
            authEnvVar: srv.authEnvVar,
          });
        }
      }

      const settled = await Promise.all(
        targets.map(async (t) => {
          try {
            const res = await api.testMcpServer(t);
            return [t.key, res] as const;
          } catch (err) {
            return [
              t.key,
              {
                ok: false,
                latencyMs: 0,
                toolsCount: 0,
                toolNames: [],
                error: (err as Error).message,
              } satisfies McpTestResponse,
            ] as const;
          }
        }),
      );

      setProbes((prev) => {
        const next = { ...prev };
        for (const [k, res] of settled) next[k] = res;
        return next;
      });
      setUpdatedAt(Date.now());
      if (announce) {
        const okCount = settled.filter(([, r]) => r.ok).length;
        if (targets.length === 0) {
          notify.info('No HTTP MCP servers enabled', 'Enable Figma or add an MCP server to test.');
        } else if (okCount === targets.length) {
          notify.success(
            'All MCP servers operational',
            `${okCount} of ${targets.length} endpoints responded cleanly.`,
          );
        } else {
          notify.warning(
            'MCP probe completed',
            `${okCount} of ${targets.length} endpoints reachable.`,
          );
        }
      }
    } finally {
      setRefreshing(false);
    }
  }, [configData]);

  // Run one initial live probe when Providers tab mounts
  const probedOnce = React.useRef(false);
  React.useEffect(() => {
    if (configData && !probedOnce.current) {
      probedOnce.current = true;
      void probeAllMcp();
    }
  }, [configData, probeAllMcp]);

  const rows: ProviderRow[] = React.useMemo(() => {
    const env = configData?.envStatus ?? {};
    const conns = configData?.connections ?? {};
    const cfg = configData?.config;
    const list: ProviderRow[] = [];

    // 0. System-Detected Subscription CLIs & Local Model Servers (Antigravity, Claude CLI, Codex CLI, Gemini CLI, Ollama, LM Studio)
    const systemSources = (modelsCatalog?.sources ?? []).filter(
      (s) => s.kind !== 'cloud-api' && (s.available || s.id === 'antigravity'),
    );
    for (const src of systemSources) {
      const srcModels = (modelsCatalog?.models ?? []).filter(
        (m) => m.provider === src.id || m.runtime === src.id,
      );
      list.push({
        id: `sys:${src.id}`,
        name: src.name,
        detail: src.detail,
        statusLabel: src.available ? 'Operational' : 'Not detected',
        tone: src.available ? 'positive' : 'neutral',
        p50Ms: null,
        usedBy:
          src.kind === 'local-server'
            ? 'Local OpenAI-compatible inference (zero cloud API cost)'
            : 'Auto-assigned across Intake, Spec, Architect, Builder, Reviewers & Approver',
        note: src.available
          ? `Pulled ${src.modelCount} model${src.modelCount === 1 ? '' : 's'} automatically from your system (zero API key required; GitHub credentials stay strictly isolated in the orchestrator).`
          : src.detail,
        icon: <Cpu className="h-4 w-4" />,
        tools: srcModels.slice(0, 12).map((m) => m.label),
        history: Array.from({ length: 14 }, (_, i) => ({
          key: `sys-${src.id}-${i}`,
          status: src.available ? 'ok' : 'none',
          title: src.available ? 'Detected' : 'Not detected',
        })),
      });
    }

    // 1. GitHub API
    const ghConn = conns.github;
    const ghSet = Boolean(ghConn?.connected || env.GITHUB_TOKEN);
    const repoLabel =
      cfg?.github.owner && cfg?.github.repo
        ? `${cfg.github.owner}/${cfg.github.repo}`
        : 'Repository not linked';
    list.push({
      id: 'github',
      name: 'GitHub API',
      detail: `${ghConn?.accountLabel ? `${ghConn.accountLabel} · ` : ''}${repoLabel}`,
      statusLabel: ghSet ? 'Operational' : 'Not connected',
      tone: ghSet ? 'positive' : 'neutral',
      p50Ms: null,
      usedBy: 'Orchestrator (issues, branches, PRs, safe merges)',
      note: ghConn?.connected
        ? `Authenticated via ${ghConn.source === 'vault' ? `encrypted vault (${ghConn.method ?? 'token'})` : 'GITHUB_TOKEN env'}${ghConn.accountLabel ? ` as ${ghConn.accountLabel}` : ''}.`
        : 'Click Connect to sign in via GitHub Device Flow or Access Token—no environment variable required.',
      icon: <GitBranch className="h-4 w-4" />,
      connectedSummary: ghConn,
      authTarget: {
        connectionId: 'github',
        title: 'GitHub',
        kind: 'github',
        summary: ghConn,
      },
      history: Array.from({ length: 14 }, (_, i) => ({
        key: `gh-${i}`,
        status: ghSet ? 'ok' : 'none',
        title: ghSet ? 'Connected' : 'Not connected',
      })),
    });

    // 2. OpenAI Model Provider
    const aiConn = conns.openai;
    const aiSet = Boolean(aiConn?.connected || env.OPENAI_API_KEY);
    const usageCount = detail?.usage.length ?? 0;
    list.push({
      id: 'openai',
      name: 'OpenAI Provider',
      detail: `${aiConn?.accountLabel ? `${aiConn.accountLabel} · ` : ''}${usageCount} model call${usageCount === 1 ? '' : 's'} on selected job`,
      statusLabel: aiSet ? 'Operational' : 'Not connected',
      tone: aiSet ? 'positive' : 'neutral',
      p50Ms: null,
      usedBy: 'Intake, Spec, Architect, Builder, Reviewers, Approver (multimodal)',
      note: aiConn?.connected
        ? `Authenticated via ${aiConn.source === 'vault' ? 'encrypted local vault' : 'OPENAI_API_KEY env'}.`
        : 'Connect an OpenAI key directly here for live model runs (MockProvider runs offline).',
      icon: <Cpu className="h-4 w-4" />,
      connectedSummary: aiConn,
      authTarget: {
        connectionId: 'openai',
        title: 'OpenAI Models',
        kind: 'openai',
        summary: aiConn,
      },
      history: Array.from({ length: 14 }, (_, i) => ({
        key: `ai-${i}`,
        status: aiSet || i >= 14 - Math.min(14, usageCount) ? 'ok' : 'none',
        title: aiSet ? 'Active' : 'Offline/Mock',
      })),
    });

    // 2b. Anthropic (Claude) Model Provider
    const claudeConn = conns.anthropic;
    const claudeSet = Boolean(claudeConn?.connected || env.ANTHROPIC_API_KEY);
    list.push({
      id: 'anthropic',
      name: 'Anthropic Provider',
      detail: claudeConn?.accountLabel ?? 'anthropic:claude-sonnet-4-5 / opus-4-1',
      statusLabel: claudeSet ? 'Operational' : 'Not connected',
      tone: claudeSet ? 'positive' : 'neutral',
      p50Ms: null,
      usedBy: 'Claude models with tool calling, prompt caching & vision UI review',
      note: claudeConn?.connected
        ? `Authenticated via ${claudeConn.source === 'vault' ? 'encrypted local vault' : 'ANTHROPIC_API_KEY env'}.`
        : 'Connect an Anthropic API key to route agents to Claude models.',
      icon: <Cpu className="h-4 w-4" />,
      connectedSummary: claudeConn,
      authTarget: {
        connectionId: 'anthropic',
        title: 'Anthropic (Claude)',
        kind: 'anthropic',
        summary: claudeConn,
      },
      history: Array.from({ length: 14 }, (_, i) => ({
        key: `anth-${i}`,
        status: claudeSet ? 'ok' : 'none',
        title: claudeSet ? 'Active' : 'Not connected',
      })),
    });

    // 2c. Google Gemini Model Provider
    const geminiConn = conns.gemini;
    const geminiSet = Boolean(geminiConn?.connected || env.GEMINI_API_KEY);
    list.push({
      id: 'gemini',
      name: 'Google Gemini Provider',
      detail: geminiConn?.accountLabel ?? 'gemini:gemini-2.5-pro / 2.5-flash',
      statusLabel: geminiSet ? 'Operational' : 'Not connected',
      tone: geminiSet ? 'positive' : 'neutral',
      p50Ms: null,
      usedBy: 'Gemini 2.5 models with native function calling & multimodal vision',
      note: geminiConn?.connected
        ? `Authenticated via ${geminiConn.source === 'vault' ? 'encrypted local vault' : 'GEMINI_API_KEY env'}.`
        : 'Connect a Gemini API key to route agents to Gemini models.',
      icon: <Cpu className="h-4 w-4" />,
      connectedSummary: geminiConn,
      authTarget: {
        connectionId: 'gemini',
        title: 'Google Gemini',
        kind: 'gemini',
        summary: geminiConn,
      },
      history: Array.from({ length: 14 }, (_, i) => ({
        key: `gem-${i}`,
        status: geminiSet ? 'ok' : 'none',
        title: geminiSet ? 'Active' : 'Not connected',
      })),
    });

    // 3. Figma MCP
    const figmaProbe = probes['figma-mcp'];
    const figmaConn = conns['figma-mcp'];
    const figmaEnabled = cfg?.figma.enabled ?? false;
    const figmaUrl = cfg?.figma.mcpUrl ?? 'http://127.0.0.1:3845/mcp';
    const figmaIsDesktop = figmaUrl.includes('127.0.0.1') || figmaUrl.includes('localhost');
    list.push({
      id: 'figma-mcp',
      name: 'Figma MCP',
      detail: `${figmaConn?.accountLabel ? `${figmaConn.accountLabel} · ` : ''}${figmaUrl}`,
      statusLabel: !figmaEnabled
        ? 'Disabled'
        : figmaProbe
          ? figmaProbe.ok
            ? 'Operational'
            : figmaProbe.authRequired
              ? 'Sign in required'
              : 'Unreachable'
          : figmaIsDesktop || figmaConn?.connected
            ? 'Checking'
            : 'Not signed in',
      tone: !figmaEnabled
        ? 'neutral'
        : figmaProbe
          ? figmaProbe.ok
            ? 'positive'
            : 'warning'
          : 'neutral',
      p50Ms: figmaProbe?.ok ? figmaProbe.latencyMs : null,
      usedBy: 'Design Inspector (design tokens, screenshots, metadata)',
      note: figmaProbe
        ? figmaProbe.ok
          ? `Connected to ${figmaProbe.serverInfo?.name ?? 'Figma MCP'} (${figmaProbe.toolsCount} tools).`
          : figmaProbe.error ?? 'Unable to reach Figma MCP endpoint.'
        : figmaIsDesktop
          ? 'Using local Figma Desktop MCP (no token required).'
          : 'Sign in with OAuth 2.1 or a Figma Access Token directly from the dashboard.',
      icon: <Figma className="h-4 w-4" />,
      tools: figmaProbe?.toolNames,
      connectedSummary: figmaConn,
      authTarget: figmaIsDesktop
        ? undefined
        : {
            connectionId: 'figma-mcp',
            title: 'Figma MCP',
            kind: 'figma',
            mcpUrl: figmaUrl,
            summary: figmaConn,
          },
      history: Array.from({ length: 14 }, (_, i) => ({
        key: `fg-${i}`,
        status:
          i === 13 && figmaProbe
            ? figmaProbe.ok
              ? 'ok'
              : 'degraded'
            : figmaEnabled
              ? 'ok'
              : 'none',
        title: figmaProbe ? (figmaProbe.ok ? 'Reachable' : 'Unreachable') : 'Configured',
      })),
    });

    // 4. Email Gateway (Zoho Mail OAuth 2.0 or MailMoose)
    const mailProvider = cfg?.notifications.email.provider ?? 'none';
    const zohoConn = conns['zoho-mail'];
    const mailConn = conns.mailmoose;
    const isZoho = mailProvider === 'zoho' || (mailProvider === 'none' && Boolean(zohoConn?.connected));
    const activeEmailConn = isZoho ? zohoConn : mailConn;
    const mailSet = isZoho
      ? Boolean(zohoConn?.connected)
      : Boolean(mailConn?.connected || env.MAILMOOSE_API_KEY);
    const sentLogs = detail?.notifications ?? [];
    list.push({
      id: isZoho ? 'zoho-mail' : 'mailmoose',
      name: isZoho ? 'Zoho Mail (OAuth 2.0)' : 'MailMoose Email',
      detail:
        isZoho
          ? `${zohoConn?.accountLabel ? `${zohoConn.accountLabel} · ` : ''}${sentLogs.length} dispatch${sentLogs.length === 1 ? '' : 'es'} logged`
          : mailProvider === 'mailmoose'
            ? `${sentLogs.length} dispatch${sentLogs.length === 1 ? '' : 'es'} logged`
            : 'Disabled in config.yaml (select Zoho Mail or MailMoose)',
      statusLabel:
        mailProvider === 'none' && !zohoConn?.connected
          ? 'Disabled'
          : mailSet
            ? 'Operational'
            : 'Not connected',
      tone:
        mailProvider === 'none' && !zohoConn?.connected
          ? 'neutral'
          : mailSet
            ? 'positive'
            : 'warning',
      p50Ms: null,
      usedBy: 'Human Approval Links (Option A) & Job Progress Emails',
      note: isZoho
        ? zohoConn?.connected
          ? `Authenticated via Zoho OAuth 2.0 (${zohoConn.accountLabel}) — zero password stored.`
          : 'Click Connect to sign in via Zoho OAuth 2.0 (send-only scope, no password stored).'
        : mailProvider === 'none'
          ? 'Email notifications are disabled. Pick Zoho Mail (OAuth) or MailMoose in the GitHub accordion.'
          : mailSet
            ? `Authenticated via ${mailConn?.source === 'vault' ? 'encrypted local vault' : 'MAILMOOSE_API_KEY env'}.`
            : 'Click Connect to save your MailMoose API key encrypted locally.',
      icon: <Mail className="h-4 w-4" />,
      connectedSummary: activeEmailConn,
      authTarget: isZoho
        ? {
            connectionId: 'zoho-mail',
            title: 'Zoho Mail',
            kind: 'zoho-mail',
            summary: zohoConn,
          }
        : {
            connectionId: 'mailmoose',
            title: 'MailMoose Email',
            kind: 'mailmoose',
            summary: mailConn,
          },
      history: Array.from({ length: 14 }, (_, i) => {
        const log = sentLogs[i - (14 - sentLogs.length)];
        return {
          key: `mm-${i}`,
          status: log ? (log.status === 'sent' ? 'ok' : 'down') : 'none',
          title: log ? `${log.template}: ${log.status}` : 'No dispatch',
        };
      }),
    });

    // 5. Custom connected MCP servers from config.mcp.servers
    for (const srv of cfg?.mcp.servers ?? []) {
      const connId = `mcp:${srv.id}`;
      const p = probes[connId];
      const srvConn = conns[connId];
      const isLocal = Boolean(srv.url?.includes('127.0.0.1') || srv.url?.includes('localhost'));
      const authReady = isLocal || Boolean(srvConn?.connected);
      list.push({
        id: connId,
        name: srv.name,
        detail:
          srv.transport === 'http'
            ? `${srvConn?.accountLabel ? `${srvConn.accountLabel} · ` : ''}${srv.url ?? 'Missing URL'}`
            : `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}`,
        statusLabel: !srv.enabled
          ? 'Disabled'
          : srv.transport === 'stdio'
            ? 'Stdio Ready'
            : p
              ? p.ok
                ? 'Operational'
                : p.authRequired
                  ? 'Sign in required'
                  : 'Unreachable'
              : authReady
                ? 'Configured'
                : 'Not signed in',
        tone: !srv.enabled
          ? 'neutral'
          : srv.transport === 'stdio'
            ? 'positive'
            : p
              ? p.ok
                ? 'positive'
                : p.authRequired
                  ? 'warning'
                  : 'danger'
              : authReady
                ? 'neutral'
                : 'warning',
        p50Ms: p?.ok ? p.latencyMs : null,
        usedBy: `Custom ${srv.transport.toUpperCase()} MCP server (${srv.id})`,
        note: p
          ? p.ok
            ? `Connected to ${p.serverInfo?.name ?? srv.name} (${p.toolsCount} tools).`
            : p.error ?? 'Probe failed.'
          : srvConn?.connected
            ? `Authenticated via ${srvConn.source === 'vault' ? `encrypted vault (${srvConn.method ?? 'token'})` : srvConn.envVar}.`
            : 'Click Connect to authenticate via OAuth 2.1 or Access Token.',
        icon: srv.transport === 'http' ? <Globe className="h-4 w-4" /> : <Server className="h-4 w-4" />,
        tools: p?.toolNames,
        connectedSummary: srvConn,
        authTarget:
          srv.transport === 'http'
            ? {
                connectionId: connId,
                title: srv.name,
                kind:
                  srv.preset === 'figma-remote' || srv.url?.includes('mcp.figma.com')
                    ? 'figma'
                    : 'mcp',
                mcpUrl: srv.url,
                summary: srvConn,
              }
            : undefined,
        history: Array.from({ length: 14 }, (_, i) => ({
          key: `${srv.id}-${i}`,
          status:
            i === 13 && p
              ? p.ok
                ? 'ok'
                : 'down'
              : srv.enabled
                ? 'ok'
                : 'none',
          title: p ? (p.ok ? 'Reachable' : 'Failed') : srv.enabled ? 'Enabled' : 'Disabled',
        })),
      });
    }

    return list;
  }, [configData, modelsCatalog, detail, probes]);

  const opCount = rows.filter((r) => r.tone === 'positive').length;

  return (
    <OpsPanel
      title="Providers & MCP connections"
      subtitle={`${opCount} of ${rows.length} operational · Configure endpoints or add MCP servers via the top-left Liquid Glass pills.`}
      actions={
        <div className="flex items-center gap-2">
          <span className="hidden sm:inline-flex items-center gap-2 text-xs text-muted-foreground">
            <Swap id={refreshing ? 'checking' : 'waiting'}>
              {refreshing ? (
                <span className="inline-flex items-center gap-1.5">
                  <AgentOrb state="connecting" orbSize={20} active />
                  <Shimmer active>Probing MCP</Shimmer>
                </span>
              ) : (
                <span className="font-mono text-[11px] tabular-nums">Refresh in {leftSec}s</span>
              )}
            </Swap>
            {!refreshing && (
              <CountdownRing cycle={updatedAt} periodMs={periodMs} spinning={false} />
            )}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => {
              onRefreshModels?.();
              void probeAllMcp(true);
            }}
            aria-label="Probe MCP providers now"
          >
            <RotateCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Test all
          </Button>
        </div>
      }
    >
      <div className="overflow-x-auto [scrollbar-width:thin]">
        <table className="w-full min-w-[38rem] text-xs">
          <thead>
            <tr className="text-left text-[11px] text-muted-foreground">
              <th className="pb-3 font-normal">Provider</th>
              <th className="pb-3 font-normal">Status</th>
              <th className="pb-3 text-right font-normal">Latency</th>
              <th className="pb-3 pl-6 font-normal">Recent health</th>
              <th className="pb-3 text-right font-normal">Auth</th>
              <th className="w-8 pb-3" />
            </tr>
          </thead>
          <tbody>
            {rows.map((service) => {
              const expanded = openId === service.id;
              return (
                <React.Fragment key={service.id}>
                  <tr
                    onClick={() => setOpenId(expanded ? null : service.id)}
                    className={cn(
                      'cursor-pointer border-t border-border transition-colors hover:bg-muted/50',
                      expanded && 'bg-muted/40',
                    )}
                  >
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface text-foreground border border-border/60">
                          {service.icon}
                        </span>
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground">{service.name}</p>
                          <p className="max-w-[260px] truncate font-mono text-[10px] text-muted-foreground">
                            {service.detail}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={cn(
                          'inline-flex items-center gap-2 font-medium',
                          service.tone === 'danger' && 'text-rose-500',
                          service.tone === 'warning' && 'text-amber-500',
                          service.tone === 'neutral' && 'text-muted-foreground',
                          service.tone === 'positive' && 'text-foreground',
                        )}
                      >
                        <StatusDot tone={service.tone} pulse={service.tone === 'danger'} />
                        <Swap id={service.statusLabel}>{service.statusLabel}</Swap>
                      </span>
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-muted-foreground">
                      {service.p50Ms !== null ? `${service.p50Ms} ms` : '—'}
                    </td>
                    <td className="py-3 pl-6">
                      <HistoryBars
                        className="h-5"
                        label={`${service.name} health`}
                        items={service.history}
                      />
                    </td>
                    <td
                      className="py-3 pl-4 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {service.authTarget ? (
                        <Button
                          type="button"
                          size="xs"
                          variant={service.connectedSummary?.connected ? 'outline' : 'default'}
                          onClick={() => onOpenAuth(service.authTarget!)}
                        >
                          <ShieldCheck className="h-3 w-3" />
                          {service.connectedSummary?.connected ? 'Manage' : 'Connect'}
                        </Button>
                      ) : (
                        <span className="font-mono text-[10px] text-muted-foreground">Local</span>
                      )}
                    </td>
                    <td className="py-3 text-right">
                      <ChevronDown
                        className={cn(
                          'ml-auto h-4 w-4 text-muted-foreground transition-transform duration-200',
                          expanded && 'rotate-180',
                        )}
                      />
                    </td>
                  </tr>
                  <tr className={cn(expanded && 'bg-muted/40')}>
                    <td colSpan={6} className="p-0">
                      <Collapse open={expanded}>
                        <div className="space-y-2 px-4 pb-4 text-xs">
                          <p>
                            <span className="text-muted-foreground">Used by: </span>
                            <span className="text-foreground">{service.usedBy}</span>
                          </p>
                          <p className="text-muted-foreground">{service.note}</p>
                          {service.tools && service.tools.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {service.tools.map((tool) => (
                                <span
                                  key={tool}
                                  className="rounded-full border border-border bg-background px-2.5 py-0.5 font-mono text-[10px] text-foreground"
                                >
                                  {tool}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </Collapse>
                    </td>
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </OpsPanel>
  );
}
