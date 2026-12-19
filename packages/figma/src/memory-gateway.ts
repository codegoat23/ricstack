import type { FigmaDesignSnapshot, FigmaMcpGateway } from './types.js';
import { parseFigmaUrl } from './url.js';

export interface MockFigmaDesignData {
  designContext: string;
  metadata?: string | null;
  variableDefs?: string | null;
}

export class InMemoryFigmaMcpGateway implements FigmaMcpGateway {
  readonly transport = 'memory' as const;
  readonly inspectedUrls: string[] = [];
  private readonly designs = new Map<string, MockFigmaDesignData>();
  private readonly defaultDesign: MockFigmaDesignData;

  constructor(defaultDesign?: MockFigmaDesignData) {
    this.defaultDesign = defaultDesign ?? {
      designContext: 'Frame: Dashboard (1440x900)\nHeader, Sidebar, Main Content Card with primary CTA.',
      metadata: '<frame id="1:2" name="Dashboard" width="1440" height="900" />',
      variableDefs: JSON.stringify({
        'color/primary': '#2563EB',
        'color/background': '#0F172A',
        'font/heading': 'Inter 24px/32px 600',
        'radius/card': '12px',
      }),
    };
  }

  seedDesign(fileKey: string, data: MockFigmaDesignData): void {
    this.designs.set(fileKey, data);
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<string> {
    const fileKey = String(args.fileKey ?? '');
    const data = this.designs.get(fileKey) ?? this.defaultDesign;
    if (toolName === 'get_design_context') return data.designContext;
    if (toolName === 'get_metadata') return data.metadata ?? '';
    if (toolName === 'get_variable_defs') return data.variableDefs ?? '';
    return '';
  }

  async inspectDesign(figmaUrl: string): Promise<FigmaDesignSnapshot> {
    const ref = parseFigmaUrl(figmaUrl);
    this.inspectedUrls.push(figmaUrl);
    const data = this.designs.get(ref.fileKey) ?? this.defaultDesign;
    return {
      ref,
      designContext: data.designContext,
      metadata: data.metadata ?? null,
      variableDefs: data.variableDefs ?? null,
    };
  }
}
