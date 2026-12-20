import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { AgentTargetConfig, CheckCommandConfig, McpServerConfig, RicStackConfig } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, '../schemas/config.schema.json');

export class ConfigValidationError extends Error {
  readonly details: string[];

  constructor(message: string, details: string[] = []) {
    super(details.length > 0 ? `${message}\n${details.map((d) => `  - ${d}`).join('\n')}` : message);
    this.name = 'ConfigValidationError';
    this.details = details;
  }
}

export const DEFAULT_CONFIG_PATH = '.ricstack/config.yaml';

export const DEFAULT_PRICING_USD_PER_MILLION: RicStackConfig['pricingUsdPerMillionTokens'] = {
  'openai:gpt-4.1': { input: 2.0, output: 8.0, cacheRead: 0.5 },
  'openai:gpt-4.1-mini': { input: 0.4, output: 1.6, cacheRead: 0.1 },
  'openai:gpt-4.1-nano': { input: 0.1, output: 0.4, cacheRead: 0.025 },
  'openai:o3': { input: 2.0, output: 8.0, cacheRead: 0.5 },
  'openai:o4-mini': { input: 1.1, output: 4.4, cacheRead: 0.275 },
  'openai:gpt-4o': { input: 2.5, output: 10.0, cacheRead: 1.25 },
  'openai:gpt-4o-mini': { input: 0.15, output: 0.6, cacheRead: 0.075 },
  'anthropic:claude-sonnet-4-5': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
  'anthropic:claude-opus-4-1': { input: 15.0, output: 75.0, cacheRead: 1.5, cacheWrite: 18.75 },
  'anthropic:claude-haiku-3-5': { input: 0.8, output: 4.0, cacheRead: 0.08, cacheWrite: 1.0 },
  'gemini:gemini-2.5-pro': { input: 1.25, output: 10.0, cacheRead: 0.31 },
  'gemini:gemini-2.5-flash': { input: 0.15, output: 0.6, cacheRead: 0.0375 },
  'mock:default': { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

let cachedValidate: ValidateFunction | null = null;

function getValidator() {
  if (!cachedValidate) {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
    const ajv = new Ajv({ allErrors: true, strict: false });
    cachedValidate = ajv.compile(schema);
  }
  return cachedValidate;
}

function formatAjvErrors(errors: ErrorObject[] | null | undefined): string[] {
  if (!errors) return [];
  return errors.map((e) => {
    const loc = e.instancePath || '/';
    return `${loc} ${e.message ?? 'is invalid'}`.trim();
  });
}

function normalizeTarget(input: Partial<AgentTargetConfig> | undefined, fallbackModel: string): AgentTargetConfig {
  return {
    runtime: input?.runtime ?? 'native',
    model: input?.model ?? fallbackModel,
    ...(input?.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
  };
}

function normalizeChecks(items: Array<Partial<CheckCommandConfig>> | undefined): CheckCommandConfig[] {
  return (items ?? []).map((item) => ({
    name: item.name ?? 'check',
    command: item.command ?? '',
    timeoutSec: item.timeoutSec ?? 300,
    ...(item.cwd ? { cwd: item.cwd } : {}),
    ...(item.env ? { env: item.env } : {}),
  }));
}

function normalizeReviewerMap(
  map: Record<string, Partial<AgentTargetConfig>> | undefined,
  fallbackModel: string,
): Record<string, AgentTargetConfig> {
  const out: Record<string, AgentTargetConfig> = {};
  if (!map) return out;
  for (const [k, v] of Object.entries(map)) {
    out[k] = normalizeTarget(v, fallbackModel);
  }
  return out;
}

export function parseAndValidateConfig(rawYaml: string): RicStackConfig {
  let parsed: unknown;
  try {
    parsed = parseYaml(rawYaml);
  } catch (err) {
    throw new ConfigValidationError(`Failed to parse YAML: ${(err as Error).message}`);
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new ConfigValidationError('Configuration must be a YAML object');
  }

  const validate = getValidator();
  if (!validate(parsed)) {
    throw new ConfigValidationError('Invalid .ricstack/config.yaml', formatAjvErrors(validate.errors));
  }

  const raw = parsed as Record<string, any>;

  const defaults = raw.routing?.defaults ?? {};
  const reviewersByRisk = raw.routing?.reviewersByRisk ?? {};
  const reviewersBySurface = raw.routing?.reviewersBySurface ?? {};

  const normalizedSurfaceReviewers: Record<string, Record<string, AgentTargetConfig>> = {};
  if (Object.keys(reviewersBySurface).length > 0) {
    for (const [surface, map] of Object.entries(reviewersBySurface)) {
      normalizedSurfaceReviewers[surface] = normalizeReviewerMap(
        map as Record<string, Partial<AgentTargetConfig>>,
        'openai:gpt-4.1',
      );
    }
  } else {
    normalizedSurfaceReviewers.ui = {
      ux: { runtime: 'native', model: 'openai:gpt-4.1-mini' },
      ui: { runtime: 'native', model: 'openai:gpt-4.1-mini' },
    };
    normalizedSurfaceReviewers.security = {
      security: { runtime: 'native', model: 'openai:gpt-4.1' },
    };
  }

  const protectedPaths = Array.from(
    new Set([
      '.ricstack/config.yaml',
      '.ricstack/instructions.md',
      ...(raw.protectedPaths ?? []),
    ]),
  );

  return {
    version: 1,
    project: {
      name: raw.project.name,
      description: raw.project.description,
      ...(raw.project.instructionsFile ? { instructionsFile: raw.project.instructionsFile } : {}),
      stack: {
        languages: raw.project.stack?.languages ?? [],
        frameworks: raw.project.stack?.frameworks ?? [],
        structure: raw.project.stack?.structure ?? [],
      },
    },
    git: {
      baseBranch: raw.git?.baseBranch ?? 'main',
      remote: raw.git?.remote ?? 'origin',
      branchPrefix: raw.git?.branchPrefix ?? 'ricstack/',
      mergeMethod: raw.git?.mergeMethod ?? 'squash',
      deleteBranchOnMerge: raw.git?.deleteBranchOnMerge ?? true,
    },
    github: {
      ...(raw.github?.owner ? { owner: raw.github.owner } : {}),
      ...(raw.github?.repo ? { repo: raw.github.repo } : {}),
      apiBaseUrl: raw.github?.apiBaseUrl ?? 'https://api.github.com',
      labels: {
        queue: raw.github?.labels?.queue ?? 'factory',
        needsInfo: raw.github?.labels?.needsInfo ?? 'factory:needs-info',
        needsHuman: raw.github?.labels?.needsHuman ?? 'factory:needs-human',
      },
      trustedAssociations: raw.github?.trustedAssociations ?? ['OWNER', 'MEMBER', 'COLLABORATOR'],
    },
    workflow: {
      concurrency: raw.workflow?.concurrency ?? 2,
      maxRounds: raw.workflow?.maxRounds ?? 3,
      autoMergeApproved: raw.workflow?.autoMergeApproved ?? true,
      requireCleanBase: raw.workflow?.requireCleanBase ?? true,
      agentTimeoutSec: raw.workflow?.agentTimeoutSec ?? 600,
      enableArchitectStage: raw.workflow?.enableArchitectStage ?? false,
      approvalCheckpoints: {
        afterArchitecture: raw.workflow?.approvalCheckpoints?.afterArchitecture ?? false,
        onEscalation: raw.workflow?.approvalCheckpoints?.onEscalation ?? true,
        beforeDelivery: raw.workflow?.approvalCheckpoints?.beforeDelivery ?? false,
      },
    },
    figma: {
      enabled: raw.figma?.enabled ?? true,
      transport: 'http',
      mcpUrl: raw.figma?.mcpUrl ?? 'http://127.0.0.1:3845/mcp',
      ...(typeof raw.figma?.designUrl === 'string' && raw.figma.designUrl.trim()
        ? { designUrl: raw.figma.designUrl.trim() }
        : {}),
      watch: {
        enabled: raw.figma?.watch?.enabled ?? false,
        intervalMinutes: Math.max(1, Math.min(1440, Number(raw.figma?.watch?.intervalMinutes ?? 10) || 10)),
        notifyEmail: raw.figma?.watch?.notifyEmail ?? false,
      },
    },
    mcp: {
      servers: Array.isArray(raw.mcp?.servers)
        ? (raw.mcp.servers as McpServerConfig[]).map((s) => ({
            id: s.id,
            name: s.name,
            ...(s.preset ? { preset: s.preset } : {}),
            enabled: Boolean(s.enabled),
            transport: s.transport,
            ...(s.url ? { url: s.url } : {}),
            ...(s.command ? { command: s.command } : {}),
            ...(Array.isArray(s.args) ? { args: s.args } : {}),
            ...(s.authEnvVar ? { authEnvVar: s.authEnvVar } : {}),
            ...(s.headers ? { headers: s.headers } : {}),
          }))
        : [],
    },
    notifications: {
      publicBaseUrl: raw.notifications?.publicBaseUrl ?? 'http://127.0.0.1:4173',
      approvalTokenTtlHours: raw.notifications?.approvalTokenTtlHours ?? 72,
      email: {
        provider: raw.notifications?.email?.provider ?? 'none',
        apiBaseUrl: raw.notifications?.email?.apiBaseUrl ?? 'https://www.mailmoose.dev/api/v1',
        zohoRegion: raw.notifications?.email?.zohoRegion ?? 'com',
        ...(raw.notifications?.email?.from ? { from: raw.notifications.email.from } : {}),
        defaultRecipients: raw.notifications?.email?.defaultRecipients ?? [],
        confirmNewRecipient: raw.notifications?.email?.confirmNewRecipient ?? true,
      },
    },
    checks: {
      setup: normalizeChecks(raw.checks?.setup),
      gate: normalizeChecks(raw.checks?.gate),
      ...(raw.checks?.preview?.command
        ? {
            preview: {
              command: String(raw.checks.preview.command),
              ...(raw.checks.preview.readyPath ? { readyPath: String(raw.checks.preview.readyPath) } : {}),
              ...(raw.checks.preview.startupTimeoutSec
                ? { startupTimeoutSec: Number(raw.checks.preview.startupTimeoutSec) }
                : {}),
              ...(Array.isArray(raw.checks.preview.routes)
                ? { routes: raw.checks.preview.routes.map(String) }
                : {}),
            },
          }
        : {}),
    },
    protectedPaths,
    surfaces: {
      definitions: raw.surfaces?.definitions ?? {
        ui: 'User-visible UI pages, screens, layouts, styles, or interactive components',
        security: 'Authentication, authorization, user input handling, secrets, cryptography, payments, or webhooks',
      },
    },
    routing: {
      fallbackMode: raw.routing?.fallbackMode === 'strict' ? 'strict' : 'auto',
      ...(typeof raw.routing?.preferredModel === 'string' && raw.routing.preferredModel.trim()
        ? { preferredModel: raw.routing.preferredModel.trim() }
        : {}),
      ...(raw.routing?.roleOverrides && typeof raw.routing.roleOverrides === 'object'
        ? {
            roleOverrides: normalizeReviewerMap(
              raw.routing.roleOverrides as Record<string, Partial<AgentTargetConfig>>,
              'openai:gpt-4.1',
            ),
          }
        : {}),
      defaults: {
        intake: normalizeTarget(defaults.intake, 'openai:gpt-4.1'),
        designInspector: normalizeTarget(defaults.designInspector ?? defaults.spec, 'openai:gpt-4.1'),
        spec: normalizeTarget(defaults.spec, 'openai:gpt-4.1'),
        architect: normalizeTarget(defaults.architect ?? defaults.spec, 'openai:gpt-4.1'),
        builder: normalizeTarget(defaults.builder, 'openai:gpt-4.1'),
        approver: normalizeTarget(defaults.approver, 'openai:gpt-4.1'),
      },
      reviewersByRisk: {
        low: Object.keys(reviewersByRisk.low ?? {}).length
          ? normalizeReviewerMap(reviewersByRisk.low, 'openai:gpt-4.1-mini')
          : { code: { runtime: 'native', model: 'openai:gpt-4.1-mini' } },
        medium: Object.keys(reviewersByRisk.medium ?? {}).length
          ? normalizeReviewerMap(reviewersByRisk.medium, 'openai:gpt-4.1')
          : { code: { runtime: 'native', model: 'openai:gpt-4.1' } },
        high: Object.keys(reviewersByRisk.high ?? {}).length
          ? normalizeReviewerMap(reviewersByRisk.high, 'openai:gpt-4.1')
          : { code: { runtime: 'native', model: 'openai:gpt-4.1' } },
      },
      reviewersBySurface: normalizedSurfaceReviewers,
    },
    escalation: {
      alwaysEscalateSurfaces: raw.escalation?.alwaysEscalateSurfaces ?? [],
      alwaysEscalatePaths: raw.escalation?.alwaysEscalatePaths ?? [],
      rules: raw.escalation?.rules ?? [
        'Changes to authentication, authorization, or payment/billing logic',
        'Changes to CI/CD, deployment, or production infrastructure config',
        'Database schema migrations or irreversible data changes',
      ],
    },
    ports: {
      base: raw.ports?.base ?? 5100,
      step: raw.ports?.step ?? 10,
    },
    pricingUsdPerMillionTokens: {
      ...DEFAULT_PRICING_USD_PER_MILLION,
      ...(raw.pricingUsdPerMillionTokens ?? {}),
    },
  };
}

export function loadRepoConfig(repoRoot: string, configRelativePath = DEFAULT_CONFIG_PATH): RicStackConfig {
  const fullPath = path.resolve(repoRoot, configRelativePath);
  if (!fs.existsSync(fullPath)) {
    throw new ConfigValidationError(`RicStack config not found at ${fullPath}. Run \`ricstack init\` first.`);
  }
  return parseAndValidateConfig(fs.readFileSync(fullPath, 'utf8'));
}

export function serializeConfigYaml(config: Partial<RicStackConfig>): string {
  return stringifyYaml(config, { indent: 2, lineWidth: 100 });
}

export function saveRepoConfig(
  repoRoot: string,
  config: RicStackConfig,
  configRelativePath = DEFAULT_CONFIG_PATH,
): RicStackConfig {
  const yaml = serializeConfigYaml(config);
  const validated = parseAndValidateConfig(yaml);
  const fullPath = path.resolve(repoRoot, configRelativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const header = '# yaml-language-server: $schema=./node_modules/@ricstack/core/schemas/config.schema.json\n';
  const tempPath = `${fullPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, header + yaml, 'utf8');
  fs.renameSync(tempPath, fullPath);
  return validated;
}

export function getConfigSchemaPath(): string {
  return SCHEMA_PATH;
}
