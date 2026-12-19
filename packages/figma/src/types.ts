export interface FigmaNodeRef {
  url: string;
  fileKey: string;
  nodeId: string | null;
  fileName: string | null;
}

export interface FigmaScreenshotData {
  mimeType: string;
  base64: string;
}

export interface FigmaDesignSnapshot {
  ref: FigmaNodeRef;
  designContext: string;
  metadata: string | null;
  variableDefs: string | null;
  screenshot?: FigmaScreenshotData | null;
}

export interface FigmaMcpGateway {
  readonly transport: 'http' | 'memory';
  inspectDesign(figmaUrl: string): Promise<FigmaDesignSnapshot>;
  callTool(toolName: string, args: Record<string, unknown>): Promise<string>;
}
