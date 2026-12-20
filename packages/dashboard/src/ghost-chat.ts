import {
  SecretRedactor,
  type CapabilityProfile,
  type CredentialVault,
  type JobEvent,
  type JobRecord,
  type RicStackConfig,
  type SystemModelCatalog,
  type SystemModelDescriptor,
} from '@ricstack/core';
import {
  AnthropicProvider,
  GeminiProvider,
  OpenAIProvider,
  type ModelProvider,
} from '@ricstack/providers';
import {
  AntigravityCliRuntime,
  ClaudeCliRuntime,
  CodexCliRuntime,
  GeminiCliRuntime,
  extractJsonFromCliStdout,
  type CliCommandRunner,
} from '@ricstack/runtimes';

export interface GhostSuggestedAction {
  type: 'none' | 'create_feature' | 'retry_stage' | 'request_changes';
  label?: string;
  title?: string;
  idea?: string;
  feedback?: string;
}

export interface GhostChatHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface GhostJobContext {
  job: JobRecord;
  events: JobEvent[];
  structured?: {
    intake?: { decision: string; risk: string; summary: string[] } | null;
    designBrief?: { screens: Array<{ name: string }>; components: string[]; summary: string[] } | null;
    spec?: { title: string; summary: string[]; acceptanceCriteria: Array<{ description: string }> } | null;
    architecture?: { summary: string[]; modules: Array<{ name: string }>; risks: string[] } | null;
    build?: { status: string; summary: string[]; changes: string[] } | null;
    decision?: { decision: string; summary: string[]; rationale: string; humanQuestion?: string } | null;
  };
}

export interface GhostChatTurnInput {
  message: string;
  history?: GhostChatHistoryTurn[];
  attachmentContext?: string;
  projectName: string;
  repoRoot?: string;
  config: RicStackConfig | null;
  jobContext?: GhostJobContext | null;
  catalog: SystemModelCatalog;
  vault: CredentialVault;
  redactor?: SecretRedactor;
  fetchImpl?: typeof fetch;
  runner?: CliCommandRunner;
}

export interface GhostChatTurnResult {
  reply: string;
  suggestedAction?: GhostSuggestedAction;
  modelLabel: string;
  durationMs: number;
}

const GHOST_CHAT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['reply'],
  properties: {
    reply: { type: 'string', minLength: 1 },
    suggestedAction: {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: {
        type: {
          type: 'string',
          enum: ['none', 'create_feature', 'retry_stage', 'request_changes'],
        },
        label: { type: 'string' },
        title: { type: 'string' },
        idea: { type: 'string' },
        feedback: { type: 'string' },
      },
    },
  },
};

const GHOST_READONLY_CAPABILITY: CapabilityProfile = {
  role: 'intake',
  allowRead: true,
  allowWrite: false,
  allowShell: false,
  allowNetwork: false,
  allowGitPush: false,
  allowGitHubApi: false,
  workspaceScope: 'repo-readonly',
};

function validateGhostResponse(raw: unknown): {
  reply: string;
  suggestedAction?: GhostSuggestedAction;
} {
  if (typeof raw === 'string' && raw.trim()) {
    return { reply: raw.trim() };
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('Ghost response was not a valid JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const reply = typeof obj.reply === 'string' && obj.reply.trim() ? obj.reply.trim() : '';
  if (!reply) {
    throw new Error('Ghost response missing reply text');
  }

  let suggestedAction: GhostSuggestedAction | undefined;
  const act = obj.suggestedAction as Record<string, unknown> | undefined;
  if (act && typeof act === 'object') {
    const t = act.type;
    if (
      t === 'create_feature' ||
      t === 'retry_stage' ||
      t === 'request_changes' ||
      t === 'none'
    ) {
      if (t !== 'none') {
        suggestedAction = {
          type: t,
          ...(typeof act.label === 'string' && act.label.trim() ? { label: act.label.trim() } : {}),
          ...(typeof act.title === 'string' && act.title.trim() ? { title: act.title.trim() } : {}),
          ...(typeof act.idea === 'string' && act.idea.trim() ? { idea: act.idea.trim() } : {}),
          ...(typeof act.feedback === 'string' && act.feedback.trim()
            ? { feedback: act.feedback.trim() }
            : {}),
        };
      }
    }
  }

  return { reply, ...(suggestedAction ? { suggestedAction } : {}) };
}

function buildContextSummary(input: GhostChatTurnInput, redactor: SecretRedactor): string {
  const lines: string[] = [];
  lines.push(`Project: ${input.projectName}`);
  if (input.config?.github.owner && input.config?.github.repo) {
    lines.push(`GitHub Repo: ${input.config.github.owner}/${input.config.github.repo}`);
  }
  if (input.config?.project.stack.languages.length) {
    lines.push(
      `Tech Stack: ${[...input.config.project.stack.languages, ...input.config.project.stack.frameworks].join(', ')}`,
    );
  }
  if (input.config?.figma.designUrl) {
    lines.push(`Linked Figma Design: ${input.config.figma.designUrl}`);
  }

  const jc = input.jobContext;
  if (!jc) {
    lines.push('Active Task: None selected right now.');
  } else {
    const { job, structured, events } = jc;
    lines.push('');
    lines.push(`Active Task: "${job.issueTitle}"`);
    lines.push(`Current Stage: ${job.stage} (Pass ${Math.max(1, job.round)} of ${job.roundLimit})`);
    if (job.pendingCheckpoint) {
      lines.push(`Paused Waiting For User Approval At: ${job.pendingCheckpoint}`);
    }
    if (job.errorMessage) {
      lines.push(`Current Error / Blocker: ${redactor.redact(job.errorMessage)}`);
    }
    if (job.prNumber) {
      lines.push(`Pull Request: #${job.prNumber}${job.prUrl ? ` (${job.prUrl})` : ''}`);
    }
    if (job.ideaPrompt) {
      lines.push(`Original Request: ${redactor.redact(job.ideaPrompt.slice(0, 700))}`);
    }
    if (structured?.intake) {
      lines.push(
        `Request Assessment: ${structured.intake.decision} (${structured.intake.risk} complexity) — ${structured.intake.summary.slice(0, 3).join('; ')}`,
      );
    }
    if (structured?.designBrief) {
      lines.push(
        `Figma Analysis: ${structured.designBrief.screens.length} screen(s) (${structured.designBrief.screens.map((s) => s.name).slice(0, 5).join(', ')}), ${structured.designBrief.components.length} component(s)`,
      );
    }
    if (structured?.spec) {
      lines.push(
        `Feature Plan: "${structured.spec.title}" — ${structured.spec.acceptanceCriteria.length} goals: ${structured.spec.acceptanceCriteria.map((a) => a.description).slice(0, 4).join('; ')}`,
      );
    }
    if (structured?.architecture) {
      lines.push(
        `Architecture: ${structured.architecture.modules.length} module(s) (${structured.architecture.modules.map((m) => m.name).slice(0, 5).join(', ')})`,
      );
    }
    if (structured?.build) {
      lines.push(
        `Build Progress: ${structured.build.status}, touched ${structured.build.changes.length} file(s) — ${structured.build.summary.slice(0, 3).join('; ')}`,
      );
    }
    if (Object.keys(job.reviews).length > 0) {
      lines.push(
        `Reviews: ${Object.entries(job.reviews).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      );
    }
    if (structured?.decision) {
      lines.push(
        `Approver Note: ${structured.decision.decision} — ${structured.decision.humanQuestion ?? structured.decision.rationale}`,
      );
    }
    const recent = events.slice(-6);
    if (recent.length > 0) {
      lines.push('Recent Updates:');
      for (const ev of recent) {
        lines.push(`- [${ev.stage}] ${redactor.redact(ev.message)}`);
      }
    }
  }

  return lines.join('\n');
}

function buildGhostSystemPrompt(): string {
  return [
    'You are Ghost, the friendly, sharp engineering lead inside RicStack.',
    'Talk with the user like a real human teammate — warm, clear, natural, and concise (usually 1–3 short paragraphs or a crisp bullet list).',
    'Rules:',
    '- Speak in everyday plain English. Never use raw internal jargon like "stage_error", "design_inspect", "model_routed", "round 0/3", or raw JSON keys in your reply.',
    '- Ground everything in the real Project & Active Task context provided. Never invent files, PR numbers, or test outcomes.',
    '- If the user asks about adding a new feature or making a change to their app, discuss it naturally and populate `suggestedAction` with `{ type: "create_feature", label: "Start building this", title: "...", idea: "..." }` so they can launch it with one click.',
    '- If the active task is paused with an error and the user wants to retry it, populate `suggestedAction` with `{ type: "retry_stage", label: "Retry now" }`.',
    '- If the active task is waiting for approval/decision and the user explicitly asks to revise or tweak the build, populate `suggestedAction` with `{ type: "request_changes", label: "Send revision to Builder", feedback: "..." }`.',
    '- For general questions, brainstorming, status explanations, or casual chat, set `suggestedAction` to `{ type: "none" }`.',
    '- Always respond as a JSON object matching `{ "reply": string, "suggestedAction"?: { ... } }`.',
  ].join('\n');
}

function pickConversationalModel(
  catalog: SystemModelCatalog,
  config: RicStackConfig | null,
): SystemModelDescriptor | null {
  if (config?.routing.preferredModel && config.routing.preferredModel !== 'auto') {
    const pinned = catalog.models.find(
      (m) => m.id === config.routing.preferredModel || m.model === config.routing.preferredModel,
    );
    if (pinned) return pinned;
  }
  return catalog.fast ?? catalog.primary ?? catalog.models[0] ?? null;
}

function buildNativeProviderForModel(
  model: SystemModelDescriptor,
  vault: CredentialVault,
  catalog: SystemModelCatalog,
  fetchImpl?: typeof fetch,
): ModelProvider | null {
  if (model.provider === 'openai') {
    const key = vault.resolveSecret('openai', 'OPENAI_API_KEY');
    return key
      ? new OpenAIProvider({ apiKey: key, baseUrl: process.env.OPENAI_BASE_URL, fetchImpl })
      : null;
  }
  if (model.provider === 'anthropic') {
    const key = vault.resolveSecret('anthropic', 'ANTHROPIC_API_KEY');
    return key
      ? new AnthropicProvider({ apiKey: key, baseUrl: process.env.ANTHROPIC_BASE_URL, fetchImpl })
      : null;
  }
  if (model.provider === 'gemini') {
    const key = vault.resolveSecret('gemini', 'GEMINI_API_KEY');
    return key
      ? new GeminiProvider({ apiKey: key, baseUrl: process.env.GEMINI_BASE_URL, fetchImpl })
      : null;
  }
  if (model.provider === 'ollama' || model.provider === 'lmstudio') {
    const src = catalog.sources.find((s) => s.id === model.provider && s.available && s.baseUrl);
    return src?.baseUrl
      ? new OpenAIProvider({
          id: src.id,
          apiKey: 'local-no-key-required',
          baseUrl: src.baseUrl,
          fetchImpl,
        })
      : null;
  }
  return null;
}

function buildOfflineHumanFallback(input: GhostChatTurnInput): GhostChatTurnResult {
  const jc = input.jobContext;
  if (!jc) {
    return {
      reply: `Hey! I'm ready to help with ${input.projectName}. I couldn't reach a live AI model just yet — check that Antigravity (\`agy\`), Claude/Codex CLI, Ollama, or an API key is connected in the Agents panel, or click "New Idea" anytime to kick off a feature.`,
      modelLabel: 'Offline Assistant',
      durationMs: 0,
    };
  }
  const { job } = jc;
  if (job.errorMessage) {
    return {
      reply: `Right now "${job.issueTitle}" is paused because it hit an issue: ${job.errorMessage}. Once that's resolved, you can hit Retry below to pick right back up.`,
      suggestedAction: { type: 'retry_stage', label: 'Retry now' },
      modelLabel: 'Offline Assistant',
      durationMs: 0,
    };
  }
  return {
    reply: `"${job.issueTitle}" is currently in progress on ${input.projectName}. I couldn't reach a live AI model for a full reply right now — check your connected model in the Agents panel on the left and try again!`,
    modelLabel: 'Offline Assistant',
    durationMs: 0,
  };
}

export async function runGhostChatTurn(input: GhostChatTurnInput): Promise<GhostChatTurnResult> {
  const started = Date.now();
  const redactor = input.redactor ?? new SecretRedactor();
  input.vault.registerSecrets(redactor);

  const chosen = pickConversationalModel(input.catalog, input.config);
  if (!chosen) {
    return buildOfflineHumanFallback(input);
  }

  const systemPrompt = buildGhostSystemPrompt();
  const contextText = buildContextSummary(input, redactor);
  const historyLines = (input.history ?? [])
    .slice(-10)
    .map((h) => `${h.role === 'user' ? 'User' : 'Ghost'}: ${redactor.redact(h.text.slice(0, 800))}`)
    .join('\n');

  const userPromptParts = [
    '=== LIVE PROJECT & TASK CONTEXT ===',
    contextText,
  ];
  if (historyLines) {
    userPromptParts.push('', '=== RECENT CONVERSATION ===', historyLines);
  }
  userPromptParts.push('', '=== NEW MESSAGE FROM USER ===', redactor.redact(input.message.trim()));
  if (input.attachmentContext?.trim()) {
    userPromptParts.push(
      '',
      '=== ATTACHED FILES ===',
      redactor.redact(input.attachmentContext.trim().slice(0, 8000)),
    );
  }
  const userPrompt = userPromptParts.join('\n');

  try {
    // 1. CLI runtimes (Antigravity, Claude CLI, Codex CLI, Gemini CLI)
    if (
      chosen.runtime === 'antigravity' ||
      chosen.runtime === 'claude-cli' ||
      chosen.runtime === 'codex-cli' ||
      chosen.runtime === 'gemini-cli'
    ) {
      const runtime =
        chosen.runtime === 'antigravity'
          ? new AntigravityCliRuntime({ redactor, runner: input.runner })
          : chosen.runtime === 'claude-cli'
            ? new ClaudeCliRuntime({ redactor, runner: input.runner })
            : chosen.runtime === 'codex-cli'
              ? new CodexCliRuntime({ redactor, runner: input.runner })
              : new GeminiCliRuntime({ redactor, runner: input.runner });

      const res = await runtime.run({
        jobId: input.jobContext?.job.id ?? 'ghost-chat',
        round: 0,
        role: 'intake',
        model: chosen.id,
        capability: GHOST_READONLY_CAPABILITY,
        workspaceDir: input.repoRoot ?? process.cwd(),
        systemPrompt,
        userPrompt,
        outputSchema: GHOST_CHAT_SCHEMA,
        validateOutput: validateGhostResponse,
        timeoutMs: 60_000,
      });

      return {
        reply: redactor.redact(res.output.reply),
        ...(res.output.suggestedAction ? { suggestedAction: res.output.suggestedAction } : {}),
        modelLabel: chosen.label,
        durationMs: Date.now() - started,
      };
    }

    // 2. Native cloud / local OpenAI-compatible providers
    const provider = buildNativeProviderForModel(chosen, input.vault, input.catalog, input.fetchImpl);
    if (!provider) {
      return buildOfflineHumanFallback(input);
    }

    const response = await provider.complete({
      model: chosen.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      maxOutputTokens: 1200,
      temperature: 0.4,
    });

    const rawText = (response.text ?? '').trim();
    let validated: { reply: string; suggestedAction?: GhostSuggestedAction };
    try {
      validated = validateGhostResponse(extractJsonFromCliStdout(rawText));
    } catch {
      validated = { reply: rawText || buildOfflineHumanFallback(input).reply };
    }

    return {
      reply: redactor.redact(validated.reply),
      ...(validated.suggestedAction ? { suggestedAction: validated.suggestedAction } : {}),
      modelLabel: chosen.label,
      durationMs: Date.now() - started,
    };
  } catch {
    return buildOfflineHumanFallback(input);
  }
}
