import * as React from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plug,
  ShieldCheck,
  Trash,
  XCircle,
} from '@/components/icons';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { ApiError, api } from '@/lib/api';
import { notify } from '@/lib/toast';
import type { ConnectionSummary, GitHubDeviceStartResponse } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface AuthTarget {
  connectionId: string;
  title: string;
  kind: 'mcp' | 'figma' | 'github' | 'openai' | 'anthropic' | 'gemini' | 'zoho-mail' | 'mailmoose';
  mcpUrl?: string;
  summary?: ConnectionSummary;
}

export interface ConnectAuthDialogProps {
  target: AuthTarget | null;
  onClose: () => void;
  onAuthenticated: () => void;
}

type AuthTab = 'oauth' | 'device' | 'zoho' | 'token';

function defaultTabFor(target: AuthTarget | null): AuthTab {
  if (!target) return 'token';
  if (target.kind === 'zoho-mail') return 'zoho';
  if (target.kind === 'mcp' || target.kind === 'figma') {
    return target.mcpUrl?.startsWith('http') ? 'oauth' : 'token';
  }
  if (target.kind === 'github') return 'token';
  return 'token';
}

function tokenHelpFor(kind: AuthTarget['kind']): {
  label: string;
  placeholder: string;
  createUrl?: string;
  createLabel?: string;
  hint: string;
} {
  switch (kind) {
    case 'github':
      return {
        label: 'GitHub Personal Access Token',
        placeholder: 'ghp_... or github_pat_...',
        createUrl:
          'https://github.com/settings/tokens/new?description=RicStack+Factory&scopes=repo,read:user',
        createLabel: 'Generate token on GitHub',
        hint: 'Verified live against GitHub /user and encrypted in ~/.ricstack/credentials.enc.json. Unlocks Ghost live orchestration immediately.',
      };
    case 'figma':
      return {
        label: 'Figma Personal Access Token',
        placeholder: 'figd_...',
        createUrl: 'https://www.figma.com/developers/api#access-tokens',
        createLabel: 'Create Figma token',
        hint: 'Verified live against Figma /v1/me and stored encrypted locally. Tip: Figma Desktop MCP (127.0.0.1:3845) needs zero auth.',
      };
    case 'openai':
      return {
        label: 'OpenAI API Key',
        placeholder: 'sk-...',
        createUrl: 'https://platform.openai.com/api-keys',
        createLabel: 'Open OpenAI API keys',
        hint: 'Verified live against /v1/models and stored encrypted in your local vault.',
      };
    case 'anthropic':
      return {
        label: 'Anthropic API Key',
        placeholder: 'sk-ant-...',
        createUrl: 'https://console.anthropic.com/settings/keys',
        createLabel: 'Open Anthropic Console',
        hint: 'Verified live against Anthropic /v1/models and stored encrypted locally. Supports Claude models & vision.',
      };
    case 'gemini':
      return {
        label: 'Gemini API Key',
        placeholder: 'AIza...',
        createUrl: 'https://aistudio.google.com/apikey',
        createLabel: 'Open Google AI Studio',
        hint: 'Verified live against Gemini /v1beta/models and stored encrypted locally. Supports Gemini 2.5 Pro/Flash & vision.',
      };
    case 'mailmoose':
      return {
        label: 'MailMoose API Key',
        placeholder: 'mm_live_...',
        hint: 'Stored encrypted in ~/.ricstack/credentials.enc.json for approval & progress emails.',
      };
    default:
      return {
        label: 'MCP Bearer Access Token',
        placeholder: 'Bearer token or API key',
        hint: 'Sent as Authorization: Bearer <token> when probing or calling this MCP server. Stored encrypted locally.',
      };
  }
}

export function ConnectAuthDialog({
  target,
  onClose,
  onAuthenticated,
}: ConnectAuthDialogProps) {
  const [tab, setTab] = React.useState<AuthTab>('token');
  const [token, setToken] = React.useState('');
  const [accountLabel, setAccountLabel] = React.useState('');
  const [oauthClientId, setOauthClientId] = React.useState('');
  const [oauthClientSecret, setOauthClientSecret] = React.useState('');
  const [showAdvancedOAuth, setShowAdvancedOAuth] = React.useState(false);

  const [ghClientId, setGhClientId] = React.useState('');
  const [deviceFlow, setDeviceFlow] = React.useState<GitHubDeviceStartResponse | null>(null);
  const [copiedCode, setCopiedCode] = React.useState(false);

  const [zohoRegion, setZohoRegion] = React.useState<'com' | 'eu' | 'in' | 'com.au' | 'jp'>('com');
  const [zohoClientId, setZohoClientId] = React.useState('');
  const [zohoClientSecret, setZohoClientSecret] = React.useState('');
  const [testingZohoEmail, setTestingZohoEmail] = React.useState(false);

  const [busy, setBusy] = React.useState(false);
  const [waitingOAuth, setWaitingOAuth] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (target) {
      setTab(defaultTabFor(target));
      setToken('');
      setAccountLabel('');
      setOauthClientId('');
      setOauthClientSecret('');
      setShowAdvancedOAuth(false);
      setDeviceFlow(null);
      setCopiedCode(false);
      setBusy(false);
      setWaitingOAuth(false);
      setError(null);
      setSuccessMsg(null);
    }
  }, [target]);

  // Listen for OAuth 2.1 popup completion
  React.useEffect(() => {
    if (!target || !waitingOAuth) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | { type?: string; ok?: boolean; connectionId?: string; error?: string }
        | undefined;
      if (data?.type !== 'ricstack-auth-complete') return;
      if (data.connectionId && data.connectionId !== target.connectionId) return;
      setWaitingOAuth(false);
      if (data.ok) {
        setError(null);
        setSuccessMsg('Connected via OAuth 2.1. Credentials saved encrypted locally.');
        notify.success(`${target.title} connected`, 'OAuth 2.1 credentials saved in local vault.');
        onAuthenticated();
        setTimeout(() => onClose(), 700);
      } else {
        const msg = data.error || 'OAuth authorization failed.';
        setError(msg);
        notify.error(`${target.title} sign-in failed`, msg);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [target, waitingOAuth, onAuthenticated, onClose]);

  // Poll GitHub Device Flow when active
  React.useEffect(() => {
    if (!deviceFlow || !target) return;
    let cancelled = false;
    let timer: number | undefined;

    const schedule = (sec: number) => {
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        try {
          const res = await api.pollGitHubDeviceFlow(deviceFlow.flowId);
          if (cancelled) return;
          if (res.status === 'connected') {
            setDeviceFlow(null);
            const label = res.summary.accountLabel ?? 'GitHub user';
            setSuccessMsg(
              `Connected as ${label}. Live orchestration is active.`,
            );
            notify.success('GitHub connected', `Signed in as ${label} — live orchestration active.`);
            onAuthenticated();
            window.setTimeout(() => onClose(), 700);
          } else if (res.status === 'pending') {
            schedule(Math.max(2, res.interval));
          } else {
            setDeviceFlow(null);
            setError(res.error);
          }
        } catch (err) {
          if (!cancelled) {
            setDeviceFlow(null);
            setError((err as Error).message);
          }
        }
      }, sec * 1000);
    };

    schedule(Math.max(2, deviceFlow.interval));
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [deviceFlow, target, onAuthenticated, onClose]);

  if (!target) return null;

  const supportsOAuth =
    (target.kind === 'mcp' || target.kind === 'figma') && Boolean(target.mcpUrl?.startsWith('http'));
  const supportsDevice = target.kind === 'github';
  const tokenHelp = tokenHelpFor(target.kind);
  const summary = target.summary;

  const handleStartOAuth = async () => {
    if (!target.mcpUrl) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const started = await api.startMcpOAuth({
        connectionId: target.connectionId,
        mcpUrl: target.mcpUrl,
        ...(oauthClientId.trim() ? { clientId: oauthClientId.trim() } : {}),
        ...(oauthClientSecret.trim() ? { clientSecret: oauthClientSecret.trim() } : {}),
      });
      setWaitingOAuth(true);
      const popup = window.open(
        started.authorizationUrl,
        'ricstack_oauth',
        'width=540,height=680,noopener=no',
      );
      if (!popup) {
        window.open(started.authorizationUrl, '_blank');
      }
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      setError((err as Error).message);
      if (apiErr?.code === 'DCR_RESTRICTED' || apiErr?.code === 'CLIENT_ID_REQUIRED') {
        setShowAdvancedOAuth(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartZohoOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const started = await api.startZohoOAuth({
        region: zohoRegion,
        clientId: zohoClientId.trim(),
        clientSecret: zohoClientSecret.trim(),
      });
      setWaitingOAuth(true);
      const popup = window.open(
        started.authorizationUrl,
        'ricstack_zoho_oauth',
        'width=540,height=680,noopener=no',
      );
      if (!popup) {
        window.open(started.authorizationUrl, '_blank');
      }
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify.error('Zoho OAuth failed to start', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleTestZohoEmail = async () => {
    setTestingZohoEmail(true);
    setError(null);
    try {
      const res = await api.sendZohoTestEmail();
      setSuccessMsg(`Test email sent to ${res.to} via Zoho Mail OAuth.`);
      notify.success('Test email sent', `Delivered to ${res.to} via Zoho Mail.`);
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify.error('Test email failed', msg);
    } finally {
      setTestingZohoEmail(false);
    }
  };

  const handleStartDeviceFlow = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const started = await api.startGitHubDeviceFlow({
        clientId: ghClientId.trim(),
      });
      setDeviceFlow(started);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConnectToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.connectAuth({
        connectionId: target.connectionId,
        token: token.trim(),
        verify: true,
        ...(accountLabel.trim() ? { accountLabel: accountLabel.trim() } : {}),
        ...(target.mcpUrl ? { resourceUrl: target.mcpUrl } : {}),
      });
      const label = res.connection.accountLabel ? ` (${res.connection.accountLabel})` : '';
      setSuccessMsg(`Connected${label}. Saved encrypted locally.`);
      notify.success(`${target.title} connected`, `Verified${label} and saved in encrypted vault.`);
      setToken('');
      onAuthenticated();
      window.setTimeout(() => onClose(), 650);
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify.error(`Could not connect ${target.title}`, msg);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.disconnectAuth(target.connectionId);
      notify.info(`${target.title} disconnected`, 'Removed credentials from encrypted vault.');
      onAuthenticated();
      onClose();
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      notify.error('Disconnect failed', msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[min(94vw,520px)]">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface text-foreground">
              <Plug className="h-3.5 w-3.5" />
            </span>
            <div>
              <DialogTitle>Connect {target.title}</DialogTitle>
              <DialogDescription>
                Authenticate directly without setting shell environment variables.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Current connection banner */}
        {summary?.connected && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" weight="Filled" />
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">
                  {summary.accountLabel ??
                    (summary.source === 'env'
                      ? `Connected via ${summary.envVar}`
                      : 'Connected')}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  Source:{' '}
                  {summary.source === 'vault'
                    ? `Encrypted vault (${summary.method ?? 'token'})`
                    : `Environment (${summary.envVar})`}
                </div>
              </div>
            </div>
            {summary.source === 'vault' && (
              <div className="flex items-center gap-1.5">
                {target.kind === 'zoho-mail' && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy || testingZohoEmail}
                    onClick={() => void handleTestZohoEmail()}
                  >
                    {testingZohoEmail ? 'Sending...' : 'Test Email'}
                  </Button>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                >
                  <Trash className="h-3 w-3" />
                  Disconnect
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Mode selector tabs */}
        {(supportsOAuth || supportsDevice) && (
          <div className="mb-4 flex items-center gap-1 rounded-lg border border-border bg-surface p-1 text-xs">
            {supportsOAuth && (
              <button
                type="button"
                onClick={() => {
                  setTab('oauth');
                  setError(null);
                }}
                className={cn(
                  'flex-1 rounded-md px-2.5 py-1.5 font-medium transition-colors cursor-pointer',
                  tab === 'oauth'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                OAuth 2.1 Sign-In
              </button>
            )}
            {supportsDevice && (
              <button
                type="button"
                onClick={() => {
                  setTab('device');
                  setError(null);
                }}
                className={cn(
                  'flex-1 rounded-md px-2.5 py-1.5 font-medium transition-colors cursor-pointer',
                  tab === 'device'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                GitHub Device Sign-In
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setTab('token');
                setError(null);
              }}
              className={cn(
                'flex-1 rounded-md px-2.5 py-1.5 font-medium transition-colors cursor-pointer',
                tab === 'token'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              Access Token
            </button>
          </div>
        )}

        {/* TAB: ZOHO MAIL OAUTH 2.0 (ZERO PASSWORD) */}
        {tab === 'zoho' && target.kind === 'zoho-mail' && (
          <form onSubmit={(e) => void handleStartZohoOAuth(e)} className="space-y-3 text-xs">
            <div className="rounded-lg border border-border bg-surface/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">Zoho Mail OAuth 2.0</span>
                <Badge variant="outline" className="font-mono text-[10px]">
                  Zero Password
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Sign in directly on Zoho with least-privilege send-only scopes (
                <code className="font-mono text-[10px]">ZohoMail.accounts.READ</code>,{' '}
                <code className="font-mono text-[10px]">ZohoMail.messages.CREATE</code>). RicStack
                never asks for your Zoho password and cannot read your inbox.
              </p>
              <div className="flex items-center justify-between gap-2 rounded-md border border-border/80 bg-background px-2.5 py-1.5">
                <span className="truncate font-mono text-[10px] text-muted-foreground">
                  {`${window.location.origin}/api/auth/zoho/callback`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const uri = `${window.location.origin}/api/auth/zoho/callback`;
                    void navigator.clipboard?.writeText(uri);
                    notify.info('Redirect URI copied', uri);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-foreground hover:underline cursor-pointer"
                >
                  <Copy className="h-3 w-3" />
                  Copy URI
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-foreground">Zoho Region</label>
                <Select
                  value={zohoRegion}
                  onChange={(e) =>
                    setZohoRegion(e.target.value as 'com' | 'eu' | 'in' | 'com.au' | 'jp')
                  }
                >
                  <option value="com">United States (zoho.com)</option>
                  <option value="eu">Europe (zoho.eu)</option>
                  <option value="in">India (zoho.in)</option>
                  <option value="com.au">Australia (zoho.com.au)</option>
                  <option value="jp">Japan (zoho.jp)</option>
                </Select>
              </div>
              <div className="flex items-end pb-1.5">
                <a
                  href={`https://api-console.zoho.${zohoRegion}/`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                >
                  Create Server-based App in Zoho Console
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-foreground">Client ID</label>
                <Input
                  required
                  placeholder="1000.XXXX..."
                  value={zohoClientId}
                  onChange={(e) => setZohoClientId(e.target.value)}
                  className="font-mono text-[11px]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-foreground">Client Secret</label>
                <Input
                  type="password"
                  required
                  placeholder="Client secret"
                  value={zohoClientSecret}
                  onChange={(e) => setZohoClientSecret(e.target.value)}
                  className="font-mono text-[11px]"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5" />
                Auto-refreshing OAuth vault
              </span>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={busy || waitingOAuth || !zohoClientId.trim() || !zohoClientSecret.trim()}
                >
                  {waitingOAuth ? (
                    <>
                      <AgentOrb state="connecting" orbSize={20} active />
                      Waiting for Zoho...
                    </>
                  ) : (
                    <>
                      <ExternalLink className="h-3.5 w-3.5" />
                      Sign in with Zoho
                    </>
                  )}
                </Button>
              </div>
            </div>
          </form>
        )}

        {/* TAB: OAUTH 2.1 + PKCE + DCR */}
        {tab === 'oauth' && supportsOAuth && (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-border bg-surface/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">Standard MCP OAuth 2.1</span>
                <Badge variant="outline" className="font-mono text-[10px]">
                  PKCE · S256
                </Badge>
              </div>
              <p className="font-mono text-[11px] text-muted-foreground truncate">
                {target.mcpUrl}
              </p>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Discovers RFC 9728 / RFC 8414 metadata, registers automatically via DCR when
                supported, and opens your browser to authorize. Tokens refresh automatically.
              </p>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowAdvancedOAuth((v) => !v)}
                className="text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
              >
                {showAdvancedOAuth ? '▾ Hide' : '▸ Advanced:'} Custom OAuth Client ID (optional)
              </button>
              {showAdvancedOAuth && (
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    placeholder="OAuth Client ID"
                    value={oauthClientId}
                    onChange={(e) => setOauthClientId(e.target.value)}
                    className="font-mono text-[11px]"
                  />
                  <Input
                    type="password"
                    placeholder="Client Secret (optional)"
                    value={oauthClientSecret}
                    onChange={(e) => setOauthClientSecret(e.target.value)}
                    className="font-mono text-[11px]"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy || waitingOAuth}
                onClick={() => void handleStartOAuth()}
              >
                {waitingOAuth ? (
                  <>
                    <AgentOrb state="connecting" orbSize={20} active />
                    Waiting for browser...
                  </>
                ) : (
                  <>
                    <ExternalLink className="h-3.5 w-3.5" />
                    {busy ? 'Discovering...' : 'Sign in with Browser'}
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* TAB: GITHUB DEVICE FLOW */}
        {tab === 'device' && supportsDevice && (
          <div className="space-y-3 text-xs">
            {!deviceFlow ? (
              <form onSubmit={(e) => void handleStartDeviceFlow(e)} className="space-y-3">
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Authorize GitHub in your browser using OAuth Device Flow (no client secret
                  needed). Enter the Client ID of a GitHub OAuth App with Device Flow enabled.
                </p>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-foreground">
                    GitHub OAuth App Client ID
                  </label>
                  <Input
                    required
                    placeholder="Ov23li..."
                    value={ghClientId}
                    onChange={(e) => setGhClientId(e.target.value)}
                    className="font-mono text-xs"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setTab('token')}
                    className="text-[11px] text-muted-foreground hover:text-foreground underline cursor-pointer"
                  >
                    Don&apos;t have an OAuth App? Use Access Token
                  </button>
                  <Button type="submit" size="sm" disabled={busy || !ghClientId.trim()}>
                    {busy ? 'Starting...' : 'Generate Sign-In Code'}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="space-y-3 rounded-lg border border-border-strong bg-surface p-4 text-center">
                <p className="text-[11px] text-muted-foreground">
                  Enter this one-time code on GitHub:
                </p>
                <div className="flex items-center justify-center gap-2">
                  <code className="rounded-lg border border-border bg-background px-4 py-2 font-mono text-lg font-bold tracking-[0.2em] text-foreground">
                    {deviceFlow.userCode}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard?.writeText(deviceFlow.userCode);
                      setCopiedCode(true);
                      notify.info('Sign-in code copied', deviceFlow.userCode);
                      window.setTimeout(() => setCopiedCode(false), 1800);
                    }}
                  >
                    {copiedCode ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedCode ? 'Copied' : 'Copy'}
                  </Button>
                </div>
                <div className="flex items-center justify-center gap-2 pt-1">
                  <a
                    href={deviceFlow.verificationUri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90"
                  >
                    Open GitHub to Authorize
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
                <div className="flex items-center justify-center gap-2 text-[11px] text-muted-foreground">
                  <AgentOrb state="connecting" orbSize={20} active />
                  Waiting for GitHub confirmation...
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: VERIFIED ACCESS TOKEN */}
        {tab === 'token' && (
          <form onSubmit={(e) => void handleConnectToken(e)} className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-foreground">
                  {tokenHelp.label}
                </label>
                {tokenHelp.createUrl && (
                  <a
                    href={tokenHelp.createUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                  >
                    {tokenHelp.createLabel}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
              <Input
                type="password"
                required
                autoFocus
                autoComplete="off"
                placeholder={tokenHelp.placeholder}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground leading-relaxed">{tokenHelp.hint}</p>
            </div>

            {target.kind === 'mcp' && (
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-foreground">
                  Account Label (optional)
                </label>
                <Input
                  placeholder="e.g. Workspace Bot"
                  value={accountLabel}
                  onChange={(e) => setAccountLabel(e.target.value)}
                  className="text-xs"
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5" />
                AES-256-GCM local vault
              </span>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={busy || !token.trim()}>
                  {busy ? 'Verifying...' : 'Verify & Connect'}
                </Button>
              </div>
            </div>
          </form>
        )}

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-500 dark:text-rose-300">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" weight="Filled" />
            <div className="space-y-1">
              <p>{error}</p>
              {tab === 'oauth' && (
                <button
                  type="button"
                  onClick={() => {
                    setTab('token');
                    setError(null);
                  }}
                  className="font-semibold underline cursor-pointer"
                >
                  Switch to Access Token connect →
                </button>
              )}
            </div>
          </div>
        )}

        {successMsg && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-600 dark:text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" weight="Filled" />
            <span>{successMsg}</span>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
