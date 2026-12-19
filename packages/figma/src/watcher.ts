import crypto from 'node:crypto';
import {
  SecretRedactor,
  type FigmaBaselineSnapshot,
  type FigmaWatchNodeInfo,
} from '@ricstack/core';
import { HttpFigmaMcpGateway } from './http-mcp-gateway.js';
import { parseFigmaUrl } from './url.js';

export function makeFigmaWatchKey(fileKey: string, nodeId?: string | null): string {
  return nodeId ? `${fileKey}:${nodeId}` : fileKey;
}

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function collectJsonNodes(node: unknown, out: FigmaWatchNodeInfo[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 4 || out.length >= 250) return;
  const rec = node as Record<string, unknown>;
  if (typeof rec.id === 'string' && typeof rec.name === 'string' && typeof rec.type === 'string') {
    if (rec.type !== 'DOCUMENT') {
      out.push({ id: rec.id, name: rec.name, type: rec.type });
    }
  }
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      collectJsonNodes(child, out, depth + 1);
    }
  }
}

export function extractNodesFromMetadata(metadataText: string | null): FigmaWatchNodeInfo[] {
  if (!metadataText || !metadataText.trim()) return [];
  const trimmed = metadataText.trim();
  const nodes: FigmaWatchNodeInfo[] = [];

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const item of parsed) collectJsonNodes(item, nodes);
      } else {
        collectJsonNodes(parsed, nodes);
      }
      if (nodes.length > 0) return nodes;
    } catch {
      // fall through to XML/tag parser
    }
  }

  // Parse Figma MCP XML-style metadata lines like <frame id="1:2" name="Header" ...>
  const tagRegex = /<([a-zA-Z0-9_-]+)\s+([^>]+)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(trimmed)) !== null && nodes.length < 250) {
    const type = match[1]!.toUpperCase();
    const attrs = match[2]!;
    const idMatch = /\bid="([^"]+)"/.exec(attrs);
    const nameMatch = /\bname="([^"]+)"/.exec(attrs);
    if (idMatch && nameMatch) {
      nodes.push({ id: idMatch[1]!, name: nameMatch[1]!, type });
    }
  }

  return nodes;
}

export function extractVariablesFromText(variableDefsText: string | null): Record<string, string> {
  if (!variableDefsText || !variableDefsText.trim()) return {};
  const trimmed = variableDefsText.trim();
  const out: Record<string, string> = {};

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        out[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
      return out;
    } catch {
      // fall through to line parser
    }
  }

  for (const line of trimmed.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9_./-]+)\s*[:=]\s*(.+?)\s*$/.exec(line);
    if (m) {
      out[m[1]!] = m[2]!;
    }
  }
  return out;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export interface CaptureFigmaBaselineOptions {
  figmaUrl: string;
  mcpUrl: string;
  accessToken?: string;
  restApiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  redactor?: SecretRedactor;
}

async function fetchFigmaRest(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<Response> {
  let res = await fetchImpl(url, {
    method: 'GET',
    headers: { 'X-Figma-Token': token, Accept: 'application/json' },
  });
  if (res.status === 401 || res.status === 403) {
    res = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  }
  return res;
}

export async function captureFigmaBaseline(
  options: CaptureFigmaBaselineOptions,
): Promise<FigmaBaselineSnapshot> {
  const ref = parseFigmaUrl(options.figmaUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const redactor = options.redactor ?? new SecretRedactor();
  if (options.accessToken) redactor.register(options.accessToken);

  const capturedAt = new Date().toISOString();
  const restBase = (options.restApiBaseUrl ?? 'https://api.figma.com').replace(/\/+$/, '');

  // Mode 1: Fast Figma REST /versions + shallow tree check when a Figma token is available
  if (options.accessToken) {
    const versionsRes = await fetchFigmaRest(
      `${restBase}/v1/files/${encodeURIComponent(ref.fileKey)}/versions?page_size=5`,
      options.accessToken,
      fetchImpl,
    );

    if (versionsRes.ok) {
      const versionsData = (await versionsRes.json()) as {
        versions?: Array<{
          id?: string;
          label?: string | null;
          description?: string | null;
          created_at?: string;
          user?: { handle?: string };
        }>;
      };
      const latest = versionsData.versions?.[0];

      // Fetch shallow structural outline (depth=2) to summarize added/removed/renamed frames
      let nodes: FigmaWatchNodeInfo[] = [];
      let lastModified: string | null = latest?.created_at ?? null;
      let metadataRaw = '';

      try {
        const treeUrl = ref.nodeId
          ? `${restBase}/v1/files/${encodeURIComponent(ref.fileKey)}/nodes?ids=${encodeURIComponent(ref.nodeId)}&depth=2`
          : `${restBase}/v1/files/${encodeURIComponent(ref.fileKey)}?depth=2`;
        const treeRes = await fetchFigmaRest(treeUrl, options.accessToken, fetchImpl);
        if (treeRes.ok) {
          const treeJson = (await treeRes.json()) as Record<string, any>;
          if (typeof treeJson.lastModified === 'string') {
            lastModified = treeJson.lastModified;
          }
          if (treeJson.document) {
            collectJsonNodes(treeJson.document, nodes);
          } else if (treeJson.nodes && typeof treeJson.nodes === 'object') {
            for (const entry of Object.values(treeJson.nodes)) {
              if (entry && typeof entry === 'object' && 'document' in entry) {
                collectJsonNodes((entry as { document: unknown }).document, nodes);
              }
            }
          }
          metadataRaw = canonicalJson({ nodes, lastModified, version: treeJson.version ?? latest?.id });
        }
      } catch {
        // Versions check alone is still sufficient for drift detection
      }

      const versionLabel = latest?.label?.trim() || latest?.description?.trim() || null;

      return {
        fileKey: ref.fileKey,
        nodeId: ref.nodeId ?? null,
        figmaUrl: ref.url,
        source: 'rest_versions',
        versionId: latest?.id ? String(latest.id) : lastModified,
        versionLabel,
        lastModified,
        author: latest?.user?.handle ?? null,
        metadataHash: metadataRaw ? sha256(metadataRaw) : null,
        variablesHash: null,
        nodes,
        variables: {},
        capturedAt,
      };
    }

    // If REST check failed and we don't have a local Desktop MCP fallback, throw a clean error
    const isLocalDesktop =
      options.mcpUrl.includes('127.0.0.1') || options.mcpUrl.includes('localhost');
    if (!isLocalDesktop) {
      const errBody = await versionsRes.text().catch(() => '');
      throw new Error(
        `Figma REST version check failed (HTTP ${versionsRes.status}): ${redactor.redact(errBody.slice(0, 180))}`,
      );
    }
  }

  // Mode 2: Local Figma Desktop MCP (or Streamable HTTP MCP) structural fingerprint
  const gateway = new HttpFigmaMcpGateway({
    mcpUrl: options.mcpUrl,
    accessToken: options.accessToken,
    redactor,
    fetchImpl,
    timeoutMs: 12_000,
  });

  const toolArgs: Record<string, unknown> = {
    fileKey: ref.fileKey,
    ...(ref.nodeId ? { nodeId: ref.nodeId } : {}),
  };

  let metadataText: string | null = null;
  try {
    metadataText = await gateway.callTool('get_metadata', toolArgs);
  } catch {
    metadataText = await gateway.callTool('get_design_context', toolArgs);
  }

  let variableDefsText: string | null = null;
  try {
    variableDefsText = await gateway.callTool('get_variable_defs', toolArgs);
  } catch {
    variableDefsText = null;
  }

  const nodes = extractNodesFromMetadata(metadataText);
  const variables = extractVariablesFromText(variableDefsText);
  const normalizedMeta = (metadataText ?? '').replace(/\r\n/g, '\n').trim();
  const metadataHash = normalizedMeta ? sha256(normalizedMeta) : null;
  const variablesHash =
    Object.keys(variables).length > 0 ? sha256(canonicalJson(variables)) : null;

  return {
    fileKey: ref.fileKey,
    nodeId: ref.nodeId ?? null,
    figmaUrl: ref.url,
    source: 'desktop_mcp',
    versionId: metadataHash ? metadataHash.slice(0, 12) : null,
    versionLabel: null,
    lastModified: null,
    author: null,
    metadataHash,
    variablesHash,
    nodes,
    variables,
    capturedAt,
  };
}

export interface FigmaSnapshotDiff {
  changed: boolean;
  title: string;
  summary: string[];
  diffMarkdown: string;
}

export function diffFigmaSnapshots(
  prev: FigmaBaselineSnapshot,
  next: FigmaBaselineSnapshot,
): FigmaSnapshotDiff {
  const versionChanged = Boolean(
    next.versionId && prev.versionId && next.versionId !== prev.versionId,
  );
  const metaChanged = Boolean(
    next.metadataHash && prev.metadataHash && next.metadataHash !== prev.metadataHash,
  );
  const varsChanged = Boolean(
    next.variablesHash && prev.variablesHash && next.variablesHash !== prev.variablesHash,
  );

  const prevNodes = new Map(prev.nodes.map((n) => [n.id, n]));
  const nextNodes = new Map(next.nodes.map((n) => [n.id, n]));

  const addedNodes: FigmaWatchNodeInfo[] = [];
  const removedNodes: FigmaWatchNodeInfo[] = [];
  const renamedNodes: Array<{ id: string; from: string; to: string; type: string }> = [];

  for (const [id, node] of nextNodes.entries()) {
    const old = prevNodes.get(id);
    if (!old) {
      addedNodes.push(node);
    } else if (old.name !== node.name) {
      renamedNodes.push({ id, from: old.name, to: node.name, type: node.type });
    }
  }
  for (const [id, node] of prevNodes.entries()) {
    if (!nextNodes.has(id)) {
      removedNodes.push(node);
    }
  }

  const varChanges: Array<{ key: string; from?: string; to?: string }> = [];
  const allVarKeys = new Set([...Object.keys(prev.variables), ...Object.keys(next.variables)]);
  for (const key of allVarKeys) {
    const a = prev.variables[key];
    const b = next.variables[key];
    if (a !== b) {
      varChanges.push({ key, from: a, to: b });
    }
  }

  const changed =
    versionChanged ||
    metaChanged ||
    varsChanged ||
    addedNodes.length > 0 ||
    removedNodes.length > 0 ||
    renamedNodes.length > 0 ||
    varChanges.length > 0;

  if (!changed) {
    return { changed: false, title: 'No Figma changes detected', summary: [], diffMarkdown: '' };
  }

  const summary: string[] = [];
  if (next.versionLabel) {
    summary.push(
      `Figma version "${next.versionLabel}"${next.author ? ` by ${next.author}` : ''}`,
    );
  } else if (versionChanged && next.source === 'rest_versions') {
    summary.push(
      `New Figma file version ${next.versionId?.slice(0, 10)}${next.author ? ` by ${next.author}` : ''}`,
    );
  }

  if (addedNodes.length > 0) {
    const sample = addedNodes
      .slice(0, 3)
      .map((n) => `"${n.name}"`)
      .join(', ');
    summary.push(
      `Added ${addedNodes.length} element${addedNodes.length === 1 ? '' : 's'} (${sample}${addedNodes.length > 3 ? ', ...' : ''})`,
    );
  }
  if (removedNodes.length > 0) {
    const sample = removedNodes
      .slice(0, 3)
      .map((n) => `"${n.name}"`)
      .join(', ');
    summary.push(
      `Removed ${removedNodes.length} element${removedNodes.length === 1 ? '' : 's'} (${sample}${removedNodes.length > 3 ? ', ...' : ''})`,
    );
  }
  if (renamedNodes.length > 0) {
    const sample = renamedNodes
      .slice(0, 2)
      .map((r) => `"${r.from}" -> "${r.to}"`)
      .join(', ');
    summary.push(
      `Renamed ${renamedNodes.length} element${renamedNodes.length === 1 ? '' : 's'} (${sample})`,
    );
  }
  if (varChanges.length > 0) {
    summary.push(
      `Updated ${varChanges.length} design variable${varChanges.length === 1 ? '' : 's'}/token${varChanges.length === 1 ? '' : 's'}`,
    );
  }
  if (summary.length === 0) {
    summary.push('Layout, styling, or copy updated in the watched Figma design');
  }

  const title = next.versionLabel
    ? `Figma Sync: ${next.versionLabel}`
    : addedNodes.length > 0
      ? `Figma Sync: +${addedNodes.length} element${addedNodes.length === 1 ? '' : 's'} updated`
      : varChanges.length > 0
        ? `Figma Sync: ${varChanges.length} design token${varChanges.length === 1 ? '' : 's'} changed`
        : `Figma Sync: Design updated (${next.fileKey.slice(0, 8)})`;

  const lines: string[] = [
    `# Figma Design Change Summary`,
    '',
    `- **Figma URL:** ${next.figmaUrl}`,
    `- **Detection mode:** ${next.source === 'rest_versions' ? 'Figma REST Versions API' : 'Figma Desktop MCP Fingerprint'}`,
    ...(next.author ? [`- **Author:** ${next.author}`] : []),
    ...(next.versionId ? [`- **Version:** ${prev.versionId ?? 'baseline'} -> ${next.versionId}`] : []),
    '',
    '## Detected Changes',
    ...summary.map((s) => `- ${s}`),
  ];

  if (addedNodes.length > 0) {
    lines.push('', '### Added Frames / Elements');
    for (const n of addedNodes.slice(0, 20)) {
      lines.push(`- \`+${n.type}\` **${n.name}** (\`${n.id}\`)`);
    }
  }
  if (removedNodes.length > 0) {
    lines.push('', '### Removed Frames / Elements');
    for (const n of removedNodes.slice(0, 20)) {
      lines.push(`- \`-${n.type}\` **${n.name}** (\`${n.id}\`)`);
    }
  }
  if (renamedNodes.length > 0) {
    lines.push('', '### Renamed Frames / Elements');
    for (const r of renamedNodes.slice(0, 20)) {
      lines.push(`- \`~${r.type}\` "${r.from}" -> "${r.to}" (\`${r.id}\`)`);
    }
  }
  if (varChanges.length > 0) {
    lines.push('', '### Design Variables / Tokens');
    for (const v of varChanges.slice(0, 30)) {
      lines.push(`- \`${v.key}\`: \`${v.from ?? '(new)'}\` -> \`${v.to ?? '(removed)'}\``);
    }
  }

  lines.push(
    '',
    '## Implementation Directive',
    'Inspect the latest Figma design via Figma MCP, reconcile the application UI and design tokens to match these updates, preserve existing functionality, and ensure all gate checks pass.',
  );

  return {
    changed: true,
    title,
    summary,
    diffMarkdown: lines.join('\n'),
  };
}
