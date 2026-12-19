import { Ajv, type ValidateFunction } from 'ajv';
import type {
  ApproverOutput,
  ArchitectureOutput,
  BuilderOutput,
  DesignBriefOutput,
  IntakeOutput,
  ReviewOutput,
  SpecOutput,
} from './types.js';

const ajv = new Ajv({ allErrors: true, strict: false });

export const INTAKE_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['decision', 'risk', 'surfaces', 'rescoped', 'summary', 'scope', 'rationale', 'questions'],
  additionalProperties: false,
  properties: {
    decision: { type: 'string', enum: ['ACCEPT', 'NEEDS-INFO', 'REJECT'] },
    risk: { type: 'string', enum: ['low', 'medium', 'high'] },
    surfaces: { type: 'array', items: { type: 'string' } },
    rescoped: { type: 'boolean' },
    summary: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1 } },
    scope: { type: 'string' },
    rationale: { type: 'string', minLength: 1 },
    questions: { type: 'array', items: { type: 'string', minLength: 1 } },
  },
} as const;

export const SPEC_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['title', 'summary', 'context', 'requirements', 'acceptanceCriteria', 'outOfScope', 'assumptions'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1 },
    summary: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1 } },
    context: { type: 'string', minLength: 1 },
    requirements: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
    acceptanceCriteria: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['id', 'description', 'verification'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 },
          description: { type: 'string', minLength: 1 },
          verification: { type: 'string', minLength: 1 },
        },
      },
    },
    outOfScope: { type: 'array', items: { type: 'string' } },
    assumptions: { type: 'array', items: { type: 'string' } },
  },
} as const;

export const BUILDER_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['status', 'summary', 'changes', 'acceptanceCriteria', 'validationCommands', 'roundNotes'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['READY', 'BLOCKED'] },
    summary: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1 } },
    changes: { type: 'array', items: { type: 'string' } },
    acceptanceCriteria: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'met', 'evidence'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 },
          met: { type: 'boolean' },
          evidence: { type: 'string' },
        },
      },
    },
    validationCommands: {
      type: 'array',
      items: {
        type: 'object',
        required: ['command', 'passed'],
        additionalProperties: false,
        properties: {
          command: { type: 'string', minLength: 1 },
          passed: { type: 'boolean' },
          notes: { type: 'string' },
        },
      },
    },
    roundNotes: { type: 'string' },
    blockedReason: { type: 'string' },
  },
} as const;

export const REVIEW_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['verdict', 'summary', 'findings', 'notes'],
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'CHANGES'] },
    summary: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1 } },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'location', 'issue', 'suggestedFix'],
        additionalProperties: false,
        properties: {
          severity: { type: 'string', enum: ['blocking', 'note'] },
          location: { type: 'string', minLength: 1 },
          issue: { type: 'string', minLength: 1 },
          suggestedFix: { type: 'string', minLength: 1 },
        },
      },
    },
    notes: { type: 'array', items: { type: 'string' } },
  },
} as const;

export const APPROVER_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['decision', 'summary', 'rationale', 'acceptanceCriteriaChecks'],
  additionalProperties: false,
  properties: {
    decision: { type: 'string', enum: ['APPROVE', 'ESCALATE'] },
    summary: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1 } },
    rationale: { type: 'string', minLength: 1 },
    acceptanceCriteriaChecks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'met', 'evidence'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 },
          met: { type: 'boolean' },
          evidence: { type: 'string' },
        },
      },
    },
    humanQuestion: { type: 'string' },
    filesToInspect: { type: 'array', items: { type: 'string' } },
  },
} as const;

export class StructuredOutputValidationError extends Error {
  readonly details: string[];

  constructor(schemaName: string, details: string[]) {
    super(`Invalid ${schemaName} output:\n${details.map((d) => `  - ${d}`).join('\n')}`);
    this.name = 'StructuredOutputValidationError';
    this.details = details;
  }
}

function makeValidator<T>(schemaName: string, schema: object): (data: unknown) => T {
  const fn: ValidateFunction = ajv.compile(schema);
  return (data: unknown): T => {
    if (!fn(data)) {
      const details = (fn.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`);
      throw new StructuredOutputValidationError(schemaName, details);
    }
    return data as T;
  };
}

export const DESIGN_BRIEF_OUTPUT_SCHEMA = {
  type: 'object',
  required: [
    'summary',
    'figmaUrl',
    'screens',
    'designTokens',
    'components',
    'layoutGuidelines',
    'interactions',
    'openQuestions',
  ],
  additionalProperties: false,
  properties: {
    summary: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1 } },
    figmaUrl: { type: 'string', minLength: 1 },
    screens: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'purpose', 'keyElements'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1 },
          purpose: { type: 'string', minLength: 1 },
          keyElements: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    designTokens: {
      type: 'object',
      required: ['colors', 'typography', 'spacing', 'radii'],
      additionalProperties: false,
      properties: {
        colors: { type: 'array', items: { type: 'string' } },
        typography: { type: 'array', items: { type: 'string' } },
        spacing: { type: 'array', items: { type: 'string' } },
        radii: { type: 'array', items: { type: 'string' } },
      },
    },
    components: { type: 'array', items: { type: 'string' } },
    layoutGuidelines: { type: 'array', items: { type: 'string' } },
    interactions: { type: 'array', items: { type: 'string' } },
    openQuestions: { type: 'array', items: { type: 'string' } },
  },
} as const;

export const ARCHITECTURE_OUTPUT_SCHEMA = {
  type: 'object',
  required: [
    'summary',
    'stackDecisions',
    'directoryLayout',
    'modules',
    'dataModel',
    'apiEndpoints',
    'verificationPlan',
    'risks',
  ],
  additionalProperties: false,
  properties: {
    summary: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1 } },
    stackDecisions: { type: 'array', items: { type: 'string' } },
    directoryLayout: { type: 'array', items: { type: 'string' } },
    modules: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'responsibility', 'paths'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1 },
          responsibility: { type: 'string', minLength: 1 },
          paths: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    dataModel: { type: 'array', items: { type: 'string' } },
    apiEndpoints: { type: 'array', items: { type: 'string' } },
    verificationPlan: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' } },
    milestones: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        required: ['id', 'title', 'goal', 'deliverables', 'verification'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1 },
          goal: { type: 'string', minLength: 1 },
          deliverables: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
          verification: { type: 'string', minLength: 1 },
        },
      },
    },
  },
} as const;

export const validateIntakeOutput = makeValidator<IntakeOutput>('IntakeOutput', INTAKE_OUTPUT_SCHEMA);
export const validateDesignBriefOutput = makeValidator<DesignBriefOutput>(
  'DesignBriefOutput',
  DESIGN_BRIEF_OUTPUT_SCHEMA,
);
export const validateSpecOutput = makeValidator<SpecOutput>('SpecOutput', SPEC_OUTPUT_SCHEMA);
export const validateArchitectureOutput = makeValidator<ArchitectureOutput>(
  'ArchitectureOutput',
  ARCHITECTURE_OUTPUT_SCHEMA,
);
export const validateBuilderOutput = makeValidator<BuilderOutput>('BuilderOutput', BUILDER_OUTPUT_SCHEMA);
export const validateReviewOutput = makeValidator<ReviewOutput>('ReviewOutput', REVIEW_OUTPUT_SCHEMA);
export const validateApproverOutput = makeValidator<ApproverOutput>('ApproverOutput', APPROVER_OUTPUT_SCHEMA);
