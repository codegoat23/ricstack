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
      /(?:^|[-_.])mini(?:$|[-_.])/.test(lower) ||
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

  // Priority order (1A): subscription CLIs first -> cloud APIs -> local servers
  const sourceRank = (m: SystemModelDescriptor): number => {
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
  };

  // Balanced tier selection (2A): prefer medium/balanced models for subscription CLIs to conserve quota
  const scoreForReasoning = (m: SystemModelDescriptor): number => {
    let score = 100 - sourceRank(m) * 12;
    const lower = m.model.toLowerCase();
    if (m.specialty === 'reasoning') score += 18;
    if (lower.includes('neon-medium')) score += 20;
    else if (lower.includes('neon-high')) score += 14;
    else if (lower.includes('carbon-medium')) score += 12;
    else if (lower === 'sonnet' || lower.includes('sonnet-5-5-medium') || lower.includes('claude-sonnet')) score += 22;
    else if (lower.includes('gpt-4.1') && !/(?:^|[-_.])mini(?:$|[-_.])/.test(lower)) score += 12;
    else if (lower.includes('2.5-pro')) score += 12;
    if (m.tier === 'fast') score -= 10;
    return score;
  };

  const scoreForCoding = (m: SystemModelDescriptor): number => {
    let score = 100 - sourceRank(m) * 12;
    const lower = m.model.toLowerCase();
    if (m.specialty === 'coding') score += 22;
    if (m.source === 'codex-cli' && m.tier === 'primary') score += 30; // Specialize Codex CLI for builder/code when co-installed with Claude
    if (lower.includes('sonnet-5-5-medium')) score += 20;
    else if (lower === 'sonnet' || lower.includes('sonnet-5-5-high')) score += 15;
    else if (lower.includes('neon-medium')) score += 16;
    else if (lower.includes('coder') || lower.includes('codex')) score += 14;
    if (m.tier === 'fast') score -= 12;
    return score;
  };

  const scoreForFast = (m: SystemModelDescriptor): number => {
    let score = 100 - sourceRank(m) * 12;
    const lower = m.model.toLowerCase();
    if (m.tier === 'fast') score += 25;
    if (lower.includes('hydrogen-medium')) score += 22;
    else if (lower.includes('hydrogen-low')) score += 16;
    else if (lower === 'haiku' || lower.includes('flash') || lower.includes('mini')) score += 18;
    return score;
  };

  const pickBest = (scorer: (m: SystemModelDescriptor) => number): SystemModelDescriptor => {
    let best = models[0]!;
    let bestScore = scorer(best);
    for (let i = 1; i < models.length; i++) {
      const candidate = models[i]!;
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
    'reviewer-code': toTarget(codingModel),
    'reviewer-ux': toTarget(fastModel),
    'reviewer-ui': toTarget(fastModel),
    'reviewer-security': toTarget(reasoningModel),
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

async function probeOpenAiCompatibleLocalServer(options: {
  id: 'ollama' | 'lmstudio';
  name: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
}): Promise<{ source: SystemModelSourceSummary; models: SystemModelDescriptor[] }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 800);
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/models`;

  try {
    const res = await options.fetchImpl(endpoint, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        source: {
          id: options.id,
          name: options.name,
          kind: 'local-server',
          available: false,
          modelCount: 0,
          detail: `Not reachable at ${options.baseUrl}`,
          baseUrl: options.baseUrl,
        },
        models: [],
      };
    }

    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    const items = Array.isArray(body.data) ? body.data : [];
    const models: SystemModelDescriptor[] = [];
    for (const item of items) {
      if (!item.id) continue;
      const lower = item.id.toLowerCase();
      const isFast =
      /(?:^|[-_.:])(mini|small|3b|7b|8b)(?:$|[-_.:])/.test(lower);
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
    return {
      source: {
        id: options.id,
        name: options.name,
        kind: 'local-server',
        available: false,
        modelCount: 0,
        detail: `Not running at ${options.baseUrl}`,
        baseUrl: options.baseUrl,
      },
      models: [],
    };
  } finally {
    clearTimeout(timeout);
  }
}

export class SystemModelDiscovery {
  private cache: { catalog: SystemModelCatalog; expiresAt: number } | null = null;
  private readonly ttlMs: number;

  constructor(options: { ttlMs?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 60_000;
  }

  clearCache(): void {
    this.cache = null;
  }

  async discover(options: DiscoverModelsOptions = {}): Promise<SystemModelCatalog> {
    if (!options.forceRefresh && this.cache && Date.now() < this.cache.expiresAt) {
      return this.cache.catalog;
    }

    const runner = options.runner ?? defaultCliCommandRunner;
    const fetchImpl = options.fetchImpl ?? fetch;
    const env = options.env ?? process.env;
    const cleanEnv = sanitizeEnv(env);
    const cwd = process.cwd();

    const sources: SystemModelSourceSummary[] = [];
    const models: SystemModelDescriptor[] = [];

    // 1. Probe official coding-agent CLIs in parallel
    const [agyProbe, claudeProbe, codexProbe, geminiCliProbe, ollamaProbe, lmStudioProbe] =
      await Promise.all([
        // Antigravity CLI (`agy models`)
        (async () => {
          try {
            const res = await runner({
              command: 'agy',
              args: ['models'],
              cwd,
              env: cleanEnv,
              timeoutMs: 30_000,
            });
            if (res.exitCode === 0) {
              const parsed = parseAgyModelsOutput(res.stdout);
              if (parsed.length > 0) {
                return {
                  source: {
                    id: 'antigravity',
                    name: 'Antigravity CLI (agy)',
                    kind: 'antigravity-cli' as const,
                    available: true,
                    modelCount: parsed.length,
                    detail: `${parsed.length} subscription models ready via agy`,
                  },
                  models: parsed,
                };
              }
            }
          } catch {
            // If `agy models` timed out (slow network/cold start), verify if `agy` binary exists
            try {
              const helpRes = await runner({
                command: 'agy',
                args: ['--help'],
                cwd,
                env: cleanEnv,
                timeoutMs: 4_000,
              });
              if (helpRes.exitCode === 0) {
                const fallbackModels: SystemModelDescriptor[] = [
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
                return {
                  source: {
                    id: 'antigravity',
                    name: 'Antigravity CLI (agy)',
                    kind: 'antigravity-cli' as const,
                    available: true,
                    modelCount: fallbackModels.length,
                    detail: 'Antigravity CLI detected (click Scan to refresh full model list)',
                  },
                  models: fallbackModels,
                };
              }
            } catch {
              // agy binary not installed
            }
          }
          return {
            source: {
              id: 'antigravity',
              name: 'Antigravity CLI (agy)',
              kind: 'antigravity-cli' as const,
              available: false,
              modelCount: 0,
              detail: 'Install & sign in with `agy login` to use your Antigravity subscription',
            },
            models: [] as SystemModelDescriptor[],
          };
        })(),

        // Claude Code CLI (`claude --version`)
        (async () => {
          try {
            const res = await runner({
              command: 'claude',
              args: ['--version'],
              cwd,
              env: cleanEnv,
              timeoutMs: 4_000,
            });
            if (res.exitCode === 0) {
              const ver = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? 'installed';
              const claudeModels: SystemModelDescriptor[] = [
                {
                  id: 'claude-cli:sonnet',
                  runtime: 'claude-cli',
                  provider: 'claude-cli',
                  model: 'sonnet',
                  label: 'Claude Sonnet (Claude CLI)',
                  source: 'claude-cli',
                  tier: 'primary',
                  specialty: 'coding',
                  costModel: 'subscription',
                },
                {
                  id: 'claude-cli:opus',
                  runtime: 'claude-cli',
                  provider: 'claude-cli',
                  model: 'opus',
                  label: 'Claude Opus (Claude CLI)',
                  source: 'claude-cli',
                  tier: 'primary',
                  specialty: 'reasoning',
                  costModel: 'subscription',
                },
                {
                  id: 'claude-cli:haiku',
                  runtime: 'claude-cli',
                  provider: 'claude-cli',
                  model: 'haiku',
                  label: 'Claude Haiku (Claude CLI)',
                  source: 'claude-cli',
                  tier: 'fast',
                  specialty: 'fast',
                  costModel: 'subscription',
                },
              ];
              return {
                source: {
                  id: 'claude-cli',
                  name: 'Claude Code CLI (claude)',
                  kind: 'claude-cli' as const,
                  available: true,
                  modelCount: claudeModels.length,
                  detail: `Detected (${ver})`,
                },
                models: claudeModels,
              };
            }
          } catch {
            // not installed
          }
          return {
            source: {
              id: 'claude-cli',
              name: 'Claude Code CLI (claude)',
              kind: 'claude-cli' as const,
              available: false,
              modelCount: 0,
              detail: 'Not installed on PATH',
            },
            models: [] as SystemModelDescriptor[],
          };
        })(),

        // OpenAI Codex CLI (`codex --version`)
        (async () => {
          try {
            const res = await runner({
              command: 'codex',
              args: ['--version'],
              cwd,
              env: cleanEnv,
              timeoutMs: 4_000,
            });
            if (res.exitCode === 0) {
              const ver = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? 'installed';
              const codexModels: SystemModelDescriptor[] = [
                {
                  id: 'codex-cli:default',
                  runtime: 'codex-cli',
                  provider: 'codex-cli',
                  model: 'default',
                  label: 'Codex Default Model (Codex CLI)',
                  source: 'codex-cli',
                  tier: 'primary',
                  specialty: 'coding',
                  costModel: 'subscription',
                },
                {
                  id: 'codex-cli:o4-mini',
                  runtime: 'codex-cli',
                  provider: 'codex-cli',
                  model: 'o4-mini',
                  label: 'Codex o4-mini (Codex CLI)',
                  source: 'codex-cli',
                  tier: 'fast',
                  specialty: 'fast',
                  costModel: 'subscription',
                },
              ];
              return {
                source: {
                  id: 'codex-cli',
                  name: 'OpenAI Codex CLI (codex)',
                  kind: 'codex-cli' as const,
                  available: true,
                  modelCount: codexModels.length,
                  detail: `Detected (${ver})`,
                },
                models: codexModels,
              };
            }
          } catch {
            // not installed
          }
          return {
            source: {
              id: 'codex-cli',
              name: 'OpenAI Codex CLI (codex)',
              kind: 'codex-cli' as const,
              available: false,
              modelCount: 0,
              detail: 'Not installed on PATH',
            },
            models: [] as SystemModelDescriptor[],
          };
        })(),

        // Google Gemini CLI (`gemini --version`)
        (async () => {
          try {
            const res = await runner({
              command: 'gemini',
              args: ['--version'],
              cwd,
              env: cleanEnv,
              timeoutMs: 4_000,
            });
            if (res.exitCode === 0) {
              const ver = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? 'installed';
              const geminiCliModels: SystemModelDescriptor[] = [
                {
                  id: 'gemini-cli:gemini-2.5-pro',
                  runtime: 'gemini-cli',
                  provider: 'gemini-cli',
                  model: 'gemini-2.5-pro',
                  label: 'Gemini 2.5 Pro (Gemini CLI)',
                  source: 'gemini-cli',
                  tier: 'primary',
                  specialty: 'reasoning',
                  costModel: 'subscription',
                },
                {
                  id: 'gemini-cli:gemini-2.5-flash',
                  runtime: 'gemini-cli',
                  provider: 'gemini-cli',
                  model: 'gemini-2.5-flash',
                  label: 'Gemini 2.5 Flash (Gemini CLI)',
                  source: 'gemini-cli',
                  tier: 'fast',
                  specialty: 'fast',
                  costModel: 'subscription',
                },
              ];
              return {
                source: {
                  id: 'gemini-cli',
                  name: 'Google Gemini CLI (gemini)',
                  kind: 'gemini-cli' as const,
                  available: true,
                  modelCount: geminiCliModels.length,
                  detail: `Detected (${ver})`,
                },
                models: geminiCliModels,
              };
            }
          } catch {
            // not installed
          }
          return {
            source: {
              id: 'gemini-cli',
              name: 'Google Gemini CLI (gemini)',
              kind: 'gemini-cli' as const,
              available: false,
              modelCount: 0,
              detail: 'Not installed on PATH',
            },
            models: [] as SystemModelDescriptor[],
          };
        })(),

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

    for (const probe of [agyProbe, claudeProbe, codexProbe, geminiCliProbe]) {
      sources.push(probe.source);
      models.push(...probe.models);
    }

    // 2. Cloud API providers (from encrypted vault or env vars)
    const hasOpenAi = Boolean(
      options.vault?.resolveSecret('openai', 'OPENAI_API_KEY') ?? env.OPENAI_API_KEY?.trim(),
    );
    const hasAnthropic = Boolean(
      options.vault?.resolveSecret('anthropic', 'ANTHROPIC_API_KEY') ??
        env.ANTHROPIC_API_KEY?.trim(),
    );
    const hasGemini = Boolean(
      options.vault?.resolveSecret('gemini', 'GEMINI_API_KEY') ?? env.GEMINI_API_KEY?.trim(),
    );

    if (hasOpenAi) {
      models.push(
        {
          id: 'openai:gpt-4.1',
          runtime: 'native',
          provider: 'openai',
          model: 'gpt-4.1',
          label: 'GPT-4.1 (OpenAI API)',
          source: 'cloud-api',
          tier: 'primary',
          specialty: 'coding',
          costModel: 'api',
        },
        {
          id: 'openai:gpt-4.1-mini',
          runtime: 'native',
          provider: 'openai',
          model: 'gpt-4.1-mini',
          label: 'GPT-4.1 Mini (OpenAI API)',
          source: 'cloud-api',
          tier: 'fast',
          specialty: 'fast',
          costModel: 'api',
        },
      );
    }
    sources.push({
      id: 'openai',
      name: 'OpenAI API',
      kind: 'cloud-api',
      available: hasOpenAi,
      modelCount: hasOpenAi ? 2 : 0,
      detail: hasOpenAi ? 'Connected (GPT-4.1 / 4.1-mini)' : 'No API key connected',
    });

    if (hasAnthropic) {
      models.push(
        {
          id: 'anthropic:claude-sonnet-4-5',
          runtime: 'native',
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          label: 'Claude Sonnet 4.5 (Anthropic API)',
          source: 'cloud-api',
          tier: 'primary',
          specialty: 'coding',
          costModel: 'api',
        },
        {
          id: 'anthropic:claude-opus-4-1',
          runtime: 'native',
          provider: 'anthropic',
          model: 'claude-opus-4-1',
          label: 'Claude Opus 4.1 (Anthropic API)',
          source: 'cloud-api',
          tier: 'primary',
          specialty: 'reasoning',
          costModel: 'api',
        },
      );
    }
    sources.push({
      id: 'anthropic',
      name: 'Anthropic API',
      kind: 'cloud-api',
      available: hasAnthropic,
      modelCount: hasAnthropic ? 2 : 0,
      detail: hasAnthropic ? 'Connected (Claude Sonnet 4.5 / Opus 4.1)' : 'No API key connected',
    });

    if (hasGemini) {
      models.push(
        {
          id: 'gemini:gemini-2.5-pro',
          runtime: 'native',
          provider: 'gemini',
          model: 'gemini-2.5-pro',
          label: 'Gemini 2.5 Pro (Gemini API)',
          source: 'cloud-api',
          tier: 'primary',
          specialty: 'reasoning',
          costModel: 'api',
        },
        {
          id: 'gemini:gemini-2.5-flash',
          runtime: 'native',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          label: 'Gemini 2.5 Flash (Gemini API)',
          source: 'cloud-api',
          tier: 'fast',
          specialty: 'fast',
          costModel: 'api',
        },
      );
    }
    sources.push({
      id: 'gemini',
      name: 'Google Gemini API',
      kind: 'cloud-api',
      available: hasGemini,
      modelCount: hasGemini ? 2 : 0,
      detail: hasGemini ? 'Connected (Gemini 2.5 Pro / Flash)' : 'No API key connected',
    });

    for (const probe of [ollamaProbe, lmStudioProbe]) {
      sources.push(probe.source);
      models.push(...probe.models);
    }

    const { primary, fast, roleAssignments } = buildBalancedRoleAssignments(models);

    const catalog: SystemModelCatalog = {
      discoveredAt: new Date().toISOString(),
      sources,
      models,
      primary,
      fast,
      roleAssignments,
    };

    this.cache = {
      catalog,
      expiresAt: Date.now() + this.ttlMs,
    };
    return catalog;
  }
}

export function resolveModelSpecToTarget(
  modelSpec: string,
  catalog: SystemModelCatalog,
): AgentTargetConfig | null {
  const trimmed = modelSpec.trim();
  if (!trimmed || trimmed === 'auto') return null;

  const exact = catalog.models.find((m) => m.id === trimmed || m.model === trimmed);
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

  // 3. Configured target works as-is (and is not silently using mock when real models exist)
  if (isTargetAvailable(configured)) {
    return { target: configured };
  }

  // 4. Strict mode: fail with original configured target
  if (config.routing.fallbackMode === 'strict') {
    return { target: configured };
  }

  // 5. Auto-route to the best discovered real model for this agent role!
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
      'Sign into Antigravity CLI (`agy login`), install Claude/Codex/Gemini CLI, start Ollama, or connect an OpenAI/Anthropic/Gemini API key in the RicStack dashboard.',
  );
}

export { ALL_AGENT_ROLES };
