import {
  sanitizeEnv,
  type AgentRole,
  type AgentTargetConfig,
  type CredentialVault,
  type RicStackConfig,
  type SystemModelCatalog,
  type SystemModelDescriptor,
  type SystemModelSourceSummary,
} from '@ricstack/core';
import { defaultCliCommandRunner, type CliCommandRunner } from './system-cli-runtimes.js';

const ALL_AGENT_ROLES: AgentRole[] = [
  'intake',
  'design-inspector',
  'spec',
  'architect',
  'builder',
  'reviewer-code',
  'reviewer-ux',
  'reviewer-ui',
  'reviewer-security',
  'approver',
];

const FAST_ROLES = new Set<string>(['intake', 'reviewer-ux', 'reviewer-ui']);
const CODING_ROLES = new Set<string>(['builder', 'reviewer-code']);

/** Matches "mini" as its own word, so "gemini" is not mistaken for a mini model. */
const MINI_WORD = /(?:^|[-_.:])(?:mini|nano|lite)(?:$|[-_.:])/;

type ProbeResult = { source: SystemModelSourceSummary; models: SystemModelDescriptor[] };

function firstLine(text: string | undefined): string {
  return (text ?? '').trim().split(/\r?\n/)[0]?.trim() ?? '';
}

// ---------------------------------------------------------------------------
// Antigravity CLI parsing
// ---------------------------------------------------------------------------

export function parseAgyModelsOutput(stdout: string): SystemModelDescriptor[] {
  const models: SystemModelDescriptor[] = [];
  const seen = new Set<string>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line) || /^warning:/i.test(line)) continue;
    const parts = line.split('\t').map((p) => p.trim()).filter(Boolean);
    const id = parts[0];
    if (!id || !/^[a-zA-Z0-9._-]+$/.test(id) || seen.has(id)) continue;
    seen.add(id);

    const label = parts[1] ?? id;
    const lower = id.toLowerCase();
    const isFast =
      lower.includes('hydrogen') ||
      lower.includes('flash') ||
      lower.includes('haiku') ||
      MINI_WORD.test(lower) ||
      lower.endsWith('-low');
    const isCoding =
      lower.includes('sonnet') ||
      lower.includes('codex') ||
      lower.includes('orchestrator');
    const isReasoning =
      lower.includes('neon') ||
      lower.includes('carbon') ||
      lower.includes('opus') ||
      lower.includes('helium');

    models.push({
      id: `antigravity:${id}`,
      runtime: 'antigravity',
      provider: 'antigravity',
      model: id,
      label,
      source: 'antigravity-cli',
      tier: isFast ? 'fast' : 'primary',
      specialty: isFast ? 'fast' : isCoding ? 'coding' : isReasoning ? 'reasoning' : 'general',
      costModel: 'subscription',
    });
  }

  return models;
}

// ---------------------------------------------------------------------------
// Role assignment
// ---------------------------------------------------------------------------

/**
 * Model-name preferences per role class. The first matching rule wins and adds its bonus.
 * Keep this table (not scattered string checks) up to date when new model families ship.
 * "Balanced" picks: medium tiers are preferred for subscription CLIs to conserve quota.
 */
const NAME_PREFERENCES: Record<'reasoning' | 'coding' | 'fast', ReadonlyArray<readonly [RegExp, number]>> = {
  reasoning: [
    [/neon-medium/, 20],
    [/neon-high/, 14],
    [/carbon-medium/, 12],
    [/^sonnet$|claude-sonnet|sonnet-[\d-]+-medium/, 22],
    [/^gpt-\d(?:(?!-mini|-nano).)*$/, 12],
    [/gemini-[\d.]+-pro/, 12],
  ],
  coding: [
    [/sonnet-[\d-]+-medium/, 20],
    [/^sonnet$|claude-sonnet|sonnet-[\d-]+-high/, 15],
    [/neon-medium/, 16],
    [/coder|codex/, 14],
  ],
  fast: [
    [/hydrogen-medium/, 22],
    [/hydrogen-low/, 16],
    [/haiku|flash/, 18],
    [MINI_WORD, 18],
  ],
};

function nameBonus(kind: keyof typeof NAME_PREFERENCES, model: string): number {
  const lower = model.toLowerCase();
  for (const [pattern, bonus] of NAME_PREFERENCES[kind]) {
    if (pattern.test(lower)) return bonus;
  }
  return 0;
}

// Priority order: subscription CLIs first -> cloud APIs -> local servers
function sourceRank(m: SystemModelDescriptor): number {
  switch (m.source) {
    case 'antigravity-cli':
      return 0;
    case 'claude-cli':
      return 1;
    case 'codex-cli':
      return 2;
    case 'gemini-cli':
      return 3;
    case 'cloud-api':
      return 4;
    case 'local-server':
      return 5;
    default:
      return 9;
  }
}

/** Which vendor's model family this is, so reviewers can be picked from a different one than the builder. */
export function modelFamily(m: SystemModelDescriptor): string {
  if (m.runtime === 'codex-cli') return 'openai';
  if (m.runtime === 'claude-cli') return 'anthropic';
  if (m.runtime === 'gemini-cli') return 'google';
  const lower = m.model.toLowerCase();
  if (/claude|sonnet|opus|haiku|fable|mythos/.test(lower)) return 'anthropic';
  if (/gemini|neon|carbon|hydrogen|helium/.test(lower)) return 'google';
  if (/^gpt|^o\d|codex/.test(lower)) return 'openai';
  if (m.source === 'local-server') return `local:${m.model}`;
  return m.provider;
}

export function buildBalancedRoleAssignments(
  models: readonly SystemModelDescriptor[],
): {
  primary: SystemModelDescriptor | null;
  fast: SystemModelDescriptor | null;
  roleAssignments: Record<string, AgentTargetConfig | null>;
} {
  const emptyAssignments: Record<string, AgentTargetConfig | null> = {
    intake: null,
    'design-inspector': null,
    spec: null,
    architect: null,
    builder: null,
    'reviewer-code': null,
    'reviewer-ux': null,
    'reviewer-ui': null,
    'reviewer-security': null,
    approver: null,
  };

  if (models.length === 0) {
    return { primary: null, fast: null, roleAssignments: emptyAssignments };
  }

  const scoreForReasoning = (m: SystemModelDescriptor): number => {
    let score = 100 - sourceRank(m) * 12;
    if (m.specialty === 'reasoning') score += 18;
    score += nameBonus('reasoning', m.model);
    if (m.tier === 'fast') score -= 10;
    return score;
  };

  const scoreForCoding = (m: SystemModelDescriptor): number => {
    let score = 100 - sourceRank(m) * 12;
    if (m.specialty === 'coding') score += 22;
    // Specialize Codex CLI for builder/code when co-installed with Claude
    if (m.source === 'codex-cli' && m.tier === 'primary') score += 30;
    score += nameBonus('coding', m.model);
    if (m.tier === 'fast') score -= 12;
    return score;
  };

  const scoreForFast = (m: SystemModelDescriptor): number => {
    let score = 100 - sourceRank(m) * 12;
    if (m.tier === 'fast') score += 25;
    score += nameBonus('fast', m.model);
    return score;
  };

  /** Highest score wins; ties keep the earlier model (discovery order = priority order). */
  const pickBest = (
    scorer: (m: SystemModelDescriptor) => number,
    filter?: (m: SystemModelDescriptor) => boolean,
  ): SystemModelDescriptor => {
    const pool = filter ? models.filter(filter) : models;
    const candidates = pool.length > 0 ? pool : models;
    let best = candidates[0]!;
    let bestScore = scorer(best);
    for (let i = 1; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      const s = scorer(candidate);
      if (s > bestScore) {
        best = candidate;
        bestScore = s;
      }
    }
    return best;
  };

  const reasoningModel = pickBest(scoreForReasoning);
  const codingModel = pickBest(scoreForCoding);
  const fastModel = pickBest(scoreForFast);

  // Reviewers should not grade their own homework: prefer a different model family than the
  // builder, then at least a different model, and only reuse the builder's model as a last resort.
  const builderFamily = modelFamily(codingModel);
  const pickReviewer = (scorer: (m: SystemModelDescriptor) => number): SystemModelDescriptor => {
    const otherFamily = models.filter((m) => m.tier === 'primary' && modelFamily(m) !== builderFamily);
    if (otherFamily.length > 0) return pickBest(scorer, (m) => otherFamily.includes(m));
    return pickBest(scorer, (m) => m.tier === 'primary' && m.id !== codingModel.id);
  };
  const codeReviewerModel = pickReviewer(scoreForCoding);
  const securityReviewerModel = pickReviewer(scoreForReasoning);

  const toTarget = (m: SystemModelDescriptor): AgentTargetConfig => ({
    runtime: m.runtime,
    model: m.id,
  });

  const roleAssignments: Record<string, AgentTargetConfig | null> = {
    intake: toTarget(fastModel),
    'design-inspector': toTarget(reasoningModel),
    spec: toTarget(reasoningModel),
    architect: toTarget(reasoningModel),
    builder: toTarget(codingModel),
    'reviewer-code': toTarget(codeReviewerModel),
    'reviewer-ux': toTarget(fastModel),
    'reviewer-ui': toTarget(fastModel),
    'reviewer-security': toTarget(securityReviewerModel),
    approver: toTarget(reasoningModel),
  };

  return {
    primary: reasoningModel,
    fast: fastModel,
    roleAssignments,
  };
}

export interface DiscoverModelsOptions {
  vault?: CredentialVault;
  runner?: CliCommandRunner;
  fetchImpl?: typeof fetch;
  ollamaBaseUrl?: string;
  lmStudioBaseUrl?: string;
  env?: NodeJS.ProcessEnv;
  forceRefresh?: boolean;
}

// ---------------------------------------------------------------------------
// Local OpenAI-compatible servers (Ollama, LM Studio)
// ---------------------------------------------------------------------------

async function probeOpenAiCompatibleLocalServer(options: {
  id: 'ollama' | 'lmstudio';
  name: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
}): Promise<ProbeResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 800);
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/models`;
  const unavailable = (detail: string): ProbeResult => ({
    source: {
      id: options.id,
      name: options.name,
      kind: 'local-server',
      available: false,
      modelCount: 0,
      detail,
      baseUrl: options.baseUrl,
    },
    models: [],
  });

  try {
    const res = await options.fetchImpl(endpoint, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) return unavailable(`Not reachable at ${options.baseUrl}`);

    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    const items = Array.isArray(body.data) ? body.data : [];
    const models: SystemModelDescriptor[] = [];
    for (const item of items) {
      if (!item.id) continue;
      const lower = item.id.toLowerCase();
      const isFast = /(?:^|[-_.:])(mini|small|3b|7b|8b)(?:$|[-_.:])/.test(lower);
      const isCoding = lower.includes('coder') || lower.includes('code') || lower.includes('deepseek');
      models.push({
        id: `${options.id}:${item.id}`,
        runtime: 'native',
        provider: options.id,
        model: item.id,
        label: `${item.id} (${options.name})`,
        source: 'local-server',
        tier: isFast ? 'fast' : 'primary',
        specialty: isCoding ? 'coding' : isFast ? 'fast' : 'general',
        costModel: 'local',
      });
    }

    return {
      source: {
        id: options.id,
        name: options.name,
        kind: 'local-server',
        available: models.length > 0,
        modelCount: models.length,
        detail:
          models.length > 0
            ? `${models.length} local model${models.length === 1 ? '' : 's'} at ${options.baseUrl}`
            : `Running at ${options.baseUrl} with 0 pulled models`,
        baseUrl: options.baseUrl,
      },
      models,
    };
  } catch {
    return unavailable(`Not running at ${options.baseUrl}`);
  } finally {
    clearTimeout(timeout);
  }
}

// ---------------------------------------------------------------------------
// Coding-agent CLIs
// ---------------------------------------------------------------------------

type AuthStatus = NonNullable<SystemModelSourceSummary['authStatus']>;

function parseClaudeAuthStatus(stdout: string): AuthStatus {
  try {
    const parsed = JSON.parse(stdout.trim()) as { loggedIn?: unknown };
    if (parsed.loggedIn === true) return 'verified';
    if (parsed.loggedIn === false) return 'not-signed-in';
  } catch {
    // older CLI without `auth status` JSON
  }
  return 'unverified';
}

function parseCodexLoginStatus(output: string): AuthStatus {
  if (/not logged in|logged out|no credentials|not authenticated/i.test(output)) return 'not-signed-in';
  if (/logged in/i.test(output)) return 'verified';
  return 'unverified';
}

async function probeCodingCli(options: {
  runner: CliCommandRunner;
  cwd: string;
  env: Record<string, string>;
  id: 'claude-cli' | 'codex-cli' | 'gemini-cli';
  name: string;
  command: string;
  loginHint: string;
  models: SystemModelDescriptor[];
  auth?: { args: string[]; parse: (output: string) => AuthStatus };
}): Promise<ProbeResult> {
  const base = { id: options.id, name: options.name, kind: options.id } as const;

  let version: string;
  try {
    const res = await options.runner({
      command: options.command,
      args: ['--version'],
      cwd: options.cwd,
      env: options.env,
      timeoutMs: 4_000,
    });
    if (res.exitCode !== 0) throw new Error(`exit ${res.exitCode}`);
    version = firstLine(res.stdout || res.stderr) || 'installed';
  } catch {
    return {
      source: { ...base, available: false, modelCount: 0, detail: 'Not installed on PATH' },
      models: [],
    };
  }

  // "Installed" is not "ready": check sign-in so jobs don't fail later at the builder stage.
  let authStatus: AuthStatus = 'unverified';
  if (options.auth) {
    try {
      const res = await options.runner({
        command: options.command,
        args: options.auth.args,
        cwd: options.cwd,
        env: options.env,
        timeoutMs: 5_000,
      });
      authStatus = options.auth.parse(`${res.stdout}\n${res.stderr}`.trim());
    } catch {
      authStatus = 'unverified';
    }
  }

  if (authStatus === 'not-signed-in') {
    return {
      source: {
        ...base,
        available: false,
        modelCount: 0,
        authStatus,
        detail: `Installed (${version}) but not signed in — run \`${options.loginHint}\``,
      },
      models: [],
    };
  }

  return {
    source: {
      ...base,
      available: true,
      modelCount: options.models.length,
      authStatus,
      detail:
        authStatus === 'verified'
          ? `Detected and signed in (${version})`
          : `Detected (${version}); sign-in not confirmed`,
    },
    models: options.models,
  };
}

function cliModel(
  runtime: 'claude-cli' | 'codex-cli' | 'gemini-cli',
  model: string,
  label: string,
  tier: SystemModelDescriptor['tier'],
  specialty: SystemModelDescriptor['specialty'],
): SystemModelDescriptor {
  return {
    id: `${runtime}:${model}`,
    runtime,
    provider: runtime,
    model,
    label,
    source: runtime,
    tier,
    specialty,
    costModel: 'subscription',
  };
}

const AGY_PROVISIONAL_MODELS: SystemModelDescriptor[] = [
  {
    id: 'antigravity:gemini-4-neon-medium',
    runtime: 'antigravity',
    provider: 'antigravity',
    model: 'gemini-4-neon-medium',
    label: 'Gemini Neon (Medium)',
    source: 'antigravity-cli',
    tier: 'primary',
    specialty: 'reasoning',
    costModel: 'subscription',
  },
  {
    id: 'antigravity:claude-sonnet-5-5-medium',
    runtime: 'antigravity',
    provider: 'antigravity',
    model: 'claude-sonnet-5-5-medium',
    label: 'Claude Sonnet 5.5 (Medium)',
    source: 'antigravity-cli',
    tier: 'primary',
    specialty: 'coding',
    costModel: 'subscription',
  },
  {
    id: 'antigravity:gemini-4-hydrogen-medium',
    runtime: 'antigravity',
    provider: 'antigravity',
    model: 'gemini-4-hydrogen-medium',
    label: 'Gemini Hydrogen (Medium)',
    source: 'antigravity-cli',
    tier: 'fast',
    specialty: 'fast',
    costModel: 'subscription',
  },
];

async function probeAntigravity(options: {
  runner: CliCommandRunner;
  cwd: string;
  env: Record<string, string>;
}): Promise<ProbeResult> {
  const base = { id: 'antigravity', name: 'Antigravity CLI (agy)', kind: 'antigravity-cli' } as const;
  const notAvailable = (detail: string): ProbeResult => ({
    source: { ...base, available: false, modelCount: 0, detail },
    models: [],
  });

  try {
    const res = await options.runner({
      command: 'agy',
      args: ['models'],
      cwd: options.cwd,
      env: options.env,
      timeoutMs: 30_000,
    });
    if (res.exitCode !== 0) {
      const reason = firstLine(res.stderr) || firstLine(res.stdout) || `exit code ${res.exitCode}`;
      return notAvailable(`\`agy models\` failed (${reason}) — run \`agy login\``);
    }
    const parsed = parseAgyModelsOutput(res.stdout);
    if (parsed.length === 0) {
      return notAvailable('agy is signed in but listed no models — check your Antigravity subscription');
    }
    return {
      source: {
        ...base,
        available: true,
        modelCount: parsed.length,
        authStatus: 'verified',
        detail: `${parsed.length} subscription models ready via agy`,
      },
      models: parsed,
    };
  } catch {
    // Timed out (slow network / cold start) or not installed: tell the two apart.
  }

  try {
    const helpRes = await options.runner({
      command: 'agy',
      args: ['--help'],
      cwd: options.cwd,
      env: options.env,
      timeoutMs: 4_000,
    });
    if (helpRes.exitCode === 0) {
      // Built-in guess so the factory can start; marked provisional so the catalog is
      // re-fetched soon and the real list replaces it.
      return {
        source: {
          ...base,
          available: true,
          modelCount: AGY_PROVISIONAL_MODELS.length,
          authStatus: 'unverified',
          provisional: true,
          detail: '`agy models` timed out; using a built-in model list until the next scan',
        },
        models: AGY_PROVISIONAL_MODELS.map((m) => ({ ...m })),
      };
    }
  } catch {
    // agy binary not installed
  }
  return notAvailable('Install & sign in with `agy login` to use your Antigravity subscription');
}

// ---------------------------------------------------------------------------
// Cloud APIs: list the models the key can actually use, fall back to built-ins.
// ---------------------------------------------------------------------------

type CloudProviderId = 'openai' | 'anthropic' | 'gemini';

function cloudModel(
  provider: CloudProviderId,
  model: string,
  label: string,
  tier: SystemModelDescriptor['tier'],
  specialty: SystemModelDescriptor['specialty'],
): SystemModelDescriptor {
  return {
    id: `${provider}:${model}`,
    runtime: 'native',
    provider,
    model,
    label,
    source: 'cloud-api',
    tier,
    specialty,
    costModel: 'api',
  };
}

/** Used only when the provider's list endpoint can't be reached. */
const CLOUD_FALLBACK_MODELS: Record<CloudProviderId, SystemModelDescriptor[]> = {
  openai: [
    cloudModel('openai', 'gpt-4.1', 'GPT-4.1 (OpenAI API)', 'primary', 'coding'),
    cloudModel('openai', 'gpt-4.1-mini', 'GPT-4.1 Mini (OpenAI API)', 'fast', 'fast'),
  ],
  anthropic: [
    cloudModel('anthropic', 'claude-opus-5-5', 'Claude Opus 5.5 (Anthropic API)', 'primary', 'reasoning'),
    cloudModel('anthropic', 'claude-sonnet-5-5', 'Claude Sonnet 5.5 (Anthropic API)', 'primary', 'coding'),
    cloudModel('anthropic', 'claude-haiku-5-5', 'Claude Haiku 5.5 (Anthropic API)', 'fast', 'fast'),
  ],
  gemini: [
    cloudModel('gemini', 'gemini-2.5-pro', 'Gemini 2.5 Pro (Gemini API)', 'primary', 'reasoning'),
    cloudModel('gemini', 'gemini-2.5-flash', 'Gemini 2.5 Flash (Gemini API)', 'fast', 'fast'),
  ],
};

const MAX_MODELS_PER_CLOUD_PROVIDER = 12;

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
    if (!res.ok) throw new HttpStatusError(res.status);
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function listAnthropicModels(fetchImpl: typeof fetch, apiKey: string, baseUrl: string) {
  const body = (await fetchJson(
    fetchImpl,
    `${baseUrl}/v1/models?limit=100&lifecycle%5B%5D=active`,
    { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
  )) as { data?: Array<{ id?: string; display_name?: string; line?: string | null; lifecycle?: string }> };
  const models: SystemModelDescriptor[] = [];
  // The API lists newest models first; keep that order so ties pick the newest.
  for (const item of body.data ?? []) {
    if (!item.id || (item.lifecycle && item.lifecycle !== 'active')) continue;
    const line = item.line ?? null;
    const tier = line === 'haiku' ? 'fast' : 'primary';
    const specialty =
      line === 'haiku' ? 'fast' : line === 'sonnet' ? 'coding' : line ? 'reasoning' : 'general';
    models.push(
      cloudModel('anthropic', item.id, `${item.display_name ?? item.id} (Anthropic API)`, tier, specialty),
    );
  }
  return models.slice(0, MAX_MODELS_PER_CLOUD_PROVIDER);
}

const OPENAI_NON_CHAT =
  /embed|tts|whisper|audio|realtime|transcribe|image|dall-e|moderation|search|instruct|preview|-\d{4}-\d{2}-\d{2}$/;

async function listOpenAiModels(fetchImpl: typeof fetch, apiKey: string, baseUrl: string) {
  const body = (await fetchJson(fetchImpl, `${baseUrl}/models`, {
    Authorization: `Bearer ${apiKey}`,
  })) as { data?: Array<{ id?: string; created?: number }> };
  const items = (body.data ?? [])
    .filter((m): m is { id: string; created?: number } => typeof m.id === 'string')
    .filter((m) => /^(gpt-|o\d|codex)/.test(m.id) && !OPENAI_NON_CHAT.test(m.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .slice(0, MAX_MODELS_PER_CLOUD_PROVIDER);
  return items.map((m) => {
    const lower = m.id.toLowerCase();
    const fast = MINI_WORD.test(lower);
    const specialty = fast ? 'fast' : /^o\d/.test(lower) ? 'reasoning' : 'coding';
    return cloudModel('openai', m.id, `${m.id} (OpenAI API)`, fast ? 'fast' : 'primary', specialty);
  });
}

const GEMINI_NON_CHAT = /embedding|tts|image|live|audio|native|aqa|learnlm|gemma/;

async function listGeminiModels(fetchImpl: typeof fetch, apiKey: string, baseUrl: string) {
  const body = (await fetchJson(fetchImpl, `${baseUrl}/models?pageSize=200`, {
    'x-goog-api-key': apiKey,
  })) as {
    models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }>;
  };
  const version = (id: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);
  const items = (body.models ?? [])
    .map((m) => ({ ...m, id: (m.name ?? '').replace(/^models\//, '') }))
    .filter(
      (m) =>
        m.id.startsWith('gemini-') &&
        !GEMINI_NON_CHAT.test(m.id) &&
        (m.supportedGenerationMethods ?? ['generateContent']).includes('generateContent'),
    )
    .sort((a, b) => version(b.id) - version(a.id))
    .slice(0, MAX_MODELS_PER_CLOUD_PROVIDER);
  return items.map((m) => {
    const lower = m.id.toLowerCase();
    const fast = /flash|lite/.test(lower);
    const specialty = fast ? 'fast' : /pro/.test(lower) ? 'reasoning' : 'general';
    return cloudModel('gemini', m.id, `${m.displayName ?? m.id} (Gemini API)`, fast ? 'fast' : 'primary', specialty);
  });
}

async function probeCloudProvider(options: {
  id: CloudProviderId;
  name: string;
  apiKey: string | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  list: (fetchImpl: typeof fetch, apiKey: string, baseUrl: string) => Promise<SystemModelDescriptor[]>;
}): Promise<ProbeResult> {
  const base = { id: options.id, name: options.name, kind: 'cloud-api' as const };
  if (!options.apiKey) {
    return { source: { ...base, available: false, modelCount: 0, detail: 'No API key connected' }, models: [] };
  }

  const fallback = (detail: string): ProbeResult => {
    const models = CLOUD_FALLBACK_MODELS[options.id].map((m) => ({ ...m }));
    return {
      source: {
        ...base,
        available: true,
        modelCount: models.length,
        authStatus: 'unverified',
        provisional: true,
        detail,
      },
      models,
    };
  };

  try {
    const models = await options.list(options.fetchImpl, options.apiKey, options.baseUrl.replace(/\/+$/, ''));
    if (models.length === 0) return fallback('Connected, but no chat models were listed; using built-in defaults');
    return {
      source: {
        ...base,
        available: true,
        modelCount: models.length,
        authStatus: 'verified',
        detail: `Connected (${models.length} model${models.length === 1 ? '' : 's'} available)`,
      },
      models,
    };
  } catch (err) {
    if (err instanceof HttpStatusError && (err.status === 401 || err.status === 403)) {
      return {
        source: {
          ...base,
          available: false,
          modelCount: 0,
          authStatus: 'not-signed-in',
          detail: `API key was rejected (HTTP ${err.status}) — reconnect it in the dashboard`,
        },
        models: [],
      };
    }
    const reason = err instanceof HttpStatusError ? err.message : 'network error';
    return fallback(`Couldn't list models (${reason}); using built-in defaults`);
  }
}

// ---------------------------------------------------------------------------
// Discovery service
// ---------------------------------------------------------------------------

/** How long a catalog that contains guessed (provisional) model lists is trusted. */
const PROVISIONAL_TTL_MS = 10_000;

export class SystemModelDiscovery {
  private cache: { catalog: SystemModelCatalog; expiresAt: number } | null = null;
  private inflight: Promise<SystemModelCatalog> | null = null;
  private readonly ttlMs: number;

  constructor(options: { ttlMs?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 60_000;
  }

  clearCache(): void {
    this.cache = null;
  }

  /**
   * Returns the model catalog. Fresh cache is returned as-is; an expired cache is returned
   * immediately while a refresh runs in the background; concurrent callers share one scan.
   */
  async discover(options: DiscoverModelsOptions = {}): Promise<SystemModelCatalog> {
    if (!options.forceRefresh && this.cache) {
      if (Date.now() < this.cache.expiresAt) return this.cache.catalog;
      void this.refresh(options).catch(() => {});
      return this.cache.catalog;
    }
    return this.refresh(options);
  }

  private refresh(options: DiscoverModelsOptions): Promise<SystemModelCatalog> {
    if (!this.inflight) {
      this.inflight = this.scan(options).finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async scan(options: DiscoverModelsOptions): Promise<SystemModelCatalog> {
    const runner = options.runner ?? defaultCliCommandRunner;
    const fetchImpl = options.fetchImpl ?? fetch;
    const env = options.env ?? process.env;
    const cleanEnv = sanitizeEnv(env);
    const cwd = process.cwd();
    const cli = { runner, cwd, env: cleanEnv };

    const secret = (vaultId: string, envName: string): string | undefined =>
      options.vault?.resolveSecret(vaultId, envName) ?? (env[envName]?.trim() || undefined);

    const [agy, claude, codex, geminiCli, openai, anthropic, gemini, ollama, lmStudio] = await Promise.all([
      probeAntigravity(cli),
      probeCodingCli({
        ...cli,
        id: 'claude-cli',
        name: 'Claude Code CLI (claude)',
        command: 'claude',
        loginHint: 'claude auth login',
        auth: { args: ['auth', 'status'], parse: parseClaudeAuthStatus },
        models: [
          cliModel('claude-cli', 'sonnet', 'Claude Sonnet (Claude CLI)', 'primary', 'coding'),
          cliModel('claude-cli', 'opus', 'Claude Opus (Claude CLI)', 'primary', 'reasoning'),
          cliModel('claude-cli', 'haiku', 'Claude Haiku (Claude CLI)', 'fast', 'fast'),
        ],
      }),
      probeCodingCli({
        ...cli,
        id: 'codex-cli',
        name: 'OpenAI Codex CLI (codex)',
        command: 'codex',
        loginHint: 'codex login',
        auth: { args: ['login', 'status'], parse: parseCodexLoginStatus },
        models: [
          cliModel('codex-cli', 'default', 'Codex Default Model (Codex CLI)', 'primary', 'coding'),
          cliModel('codex-cli', 'o4-mini', 'Codex o4-mini (Codex CLI)', 'fast', 'fast'),
        ],
      }),
      probeCodingCli({
        ...cli,
        id: 'gemini-cli',
        name: 'Google Gemini CLI (gemini)',
        command: 'gemini',
        loginHint: 'gemini',
        models: [
          cliModel('gemini-cli', 'gemini-2.5-pro', 'Gemini 2.5 Pro (Gemini CLI)', 'primary', 'reasoning'),
          cliModel('gemini-cli', 'gemini-2.5-flash', 'Gemini 2.5 Flash (Gemini CLI)', 'fast', 'fast'),
        ],
      }),
      probeCloudProvider({
        id: 'openai',
        name: 'OpenAI API',
        apiKey: secret('openai', 'OPENAI_API_KEY'),
        baseUrl: env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        fetchImpl,
        list: listOpenAiModels,
      }),
      probeCloudProvider({
        id: 'anthropic',
        name: 'Anthropic API',
        apiKey: secret('anthropic', 'ANTHROPIC_API_KEY'),
        baseUrl: env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
        fetchImpl,
        list: listAnthropicModels,
      }),
      probeCloudProvider({
        id: 'gemini',
        name: 'Google Gemini API',
        apiKey: secret('gemini', 'GEMINI_API_KEY'),
        baseUrl: env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
        fetchImpl,
        list: listGeminiModels,
      }),
      probeOpenAiCompatibleLocalServer({
        id: 'ollama',
        name: 'Ollama',
        baseUrl: options.ollamaBaseUrl ?? env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1',
        fetchImpl,
      }),
      probeOpenAiCompatibleLocalServer({
        id: 'lmstudio',
        name: 'LM Studio',
        baseUrl: options.lmStudioBaseUrl ?? env.LMSTUDIO_BASE_URL ?? 'http://127.0.0.1:1234/v1',
        fetchImpl,
      }),
    ]);

    // Order matters: it is the tie-break priority (subscription CLIs -> cloud APIs -> local).
    const probes = [agy, claude, codex, geminiCli, openai, anthropic, gemini, ollama, lmStudio];
    const sources = probes.map((p) => p.source);
    const models = probes.flatMap((p) => p.models);

    const { primary, fast, roleAssignments } = buildBalancedRoleAssignments(models);

    const catalog: SystemModelCatalog = {
      discoveredAt: new Date().toISOString(),
      sources,
      models,
      primary,
      fast,
      roleAssignments,
    };

    const ttl = sources.some((s) => s.provisional) ? Math.min(this.ttlMs, PROVISIONAL_TTL_MS) : this.ttlMs;
    this.cache = { catalog, expiresAt: Date.now() + ttl };
    return catalog;
  }
}

export function resolveModelSpecToTarget(
  modelSpec: string,
  catalog: SystemModelCatalog,
): AgentTargetConfig | null {
  const trimmed = modelSpec.trim();
  if (!trimmed || trimmed === 'auto') return null;

  // Full ids ("gemini-cli:gemini-2.5-pro") are unambiguous, so match them first. A bare
  // model name can exist in several sources; the catalog's priority order then decides.
  const exact =
    catalog.models.find((m) => m.id === trimmed) ?? catalog.models.find((m) => m.model === trimmed);
  if (exact) {
    return { runtime: exact.runtime, model: exact.id };
  }

  if (trimmed.startsWith('antigravity:')) return { runtime: 'antigravity', model: trimmed };
  if (trimmed.startsWith('claude-cli:')) return { runtime: 'claude-cli', model: trimmed };
  if (trimmed.startsWith('codex-cli:')) return { runtime: 'codex-cli', model: trimmed };
  if (trimmed.startsWith('gemini-cli:')) return { runtime: 'gemini-cli', model: trimmed };
  return { runtime: 'native', model: trimmed };
}

export function resolveEffectiveAgentTarget(options: {
  role: AgentRole;
  configured: AgentTargetConfig;
  config: RicStackConfig;
  catalog: SystemModelCatalog;
  registeredRuntimes: ReadonlySet<string>;
  registeredNativeProviders: ReadonlySet<string>;
}): { target: AgentTargetConfig; reroutedFrom?: string } {
  const { role, configured, config, catalog, registeredRuntimes, registeredNativeProviders } = options;

  const isTargetAvailable = (target: AgentTargetConfig): boolean => {
    if (!registeredRuntimes.has(target.runtime)) return false;
    if (target.runtime === 'native') {
      const colonIdx = target.model.indexOf(':');
      const providerId = colonIdx > 0 ? target.model.slice(0, colonIdx) : 'openai';
      return registeredNativeProviders.has(providerId);
    }
    return true;
  };

  // 1. Explicit per-role override in config.routing.roleOverrides
  const roleOverride = config.routing.roleOverrides?.[role];
  if (roleOverride && isTargetAvailable(roleOverride)) {
    return { target: roleOverride };
  }

  // 2. Explicit global preferredModel (when not 'auto')
  if (config.routing.preferredModel && config.routing.preferredModel !== 'auto') {
    const resolvedPreferred = resolveModelSpecToTarget(config.routing.preferredModel, catalog);
    if (resolvedPreferred && isTargetAvailable(resolvedPreferred)) {
      const merged: AgentTargetConfig = {
        ...configured,
        runtime: resolvedPreferred.runtime,
        model: resolvedPreferred.model,
      };
      return {
        target: merged,
        ...(merged.model !== configured.model || merged.runtime !== configured.runtime
          ? { reroutedFrom: `${configured.runtime}/${configured.model}` }
          : {}),
      };
    }
  }

  // 3. Configured target works as-is (callers leave "mock" out of registeredRuntimes in live runs)
  if (isTargetAvailable(configured)) {
    return { target: configured };
  }

  // 4. Strict mode: fail with original configured target
  if (config.routing.fallbackMode === 'strict') {
    return { target: configured };
  }

  // 5. Auto-route to the best discovered real model for this agent role
  const assigned =
    catalog.roleAssignments[role] ??
    (FAST_ROLES.has(role) && catalog.fast
      ? { runtime: catalog.fast.runtime, model: catalog.fast.id }
      : CODING_ROLES.has(role) && catalog.primary
        ? { runtime: catalog.primary.runtime, model: catalog.primary.id }
        : catalog.primary
          ? { runtime: catalog.primary.runtime, model: catalog.primary.id }
          : null);

  if (assigned && isTargetAvailable(assigned)) {
    return {
      target: {
        ...configured,
        runtime: assigned.runtime,
        model: assigned.model,
      },
      reroutedFrom: `${configured.runtime}/${configured.model}`,
    };
  }

  throw new Error(
    `No AI model provider is available on this system for role "${role}" (configured: ${configured.model}). ` +
      'Sign into Antigravity CLI (`agy login`) or Claude/Codex/Gemini CLI, start Ollama, or connect an OpenAI/Anthropic/Gemini API key in the RicStack dashboard.',
  );
}

export { ALL_AGENT_ROLES };
