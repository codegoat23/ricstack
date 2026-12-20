import { SecretRedactor } from '@ricstack/core';

export interface ParsedFigmaDesignUrl {
  valid: boolean;
  fileKey?: string;
  nodeId?: string;
  mode?: string;
  error?: string;
}

export function parseFigmaDesignUrl(rawUrl: string): ParsedFigmaDesignUrl {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { valid: false, error: 'Empty URL' };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid URL format' };
  }
  if (!/^(?:www\.)?figma\.com$/i.test(url.hostname)) {
    return { valid: false, error: 'Host must be figma.com' };
  }
  const parts = url.pathname.split('/').filter(Boolean);
  const mode = parts[0];
  if (!mode || !['design', 'file', 'board', 'proto', 'make'].includes(mode)) {
    return { valid: false, error: 'Expected a /design/, /file/, /board/, or /proto/ Figma link' };
  }
  const branchIdx = parts.indexOf('branch');
  const fileKey = branchIdx >= 0 ? parts[branchIdx + 1] : parts[1];
  if (!fileKey) {
    return { valid: false, error: 'Missing Figma file key in URL' };
  }
  const nodeParam = url.searchParams.get('node-id');
  const nodeId = nodeParam ? nodeParam.replace(/-/g, ':') : undefined;
  return { valid: true, fileKey, nodeId, mode };
}

export interface McpProbeOptions {
  url: string;
  accessToken?: string;
  authEnvVar?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface McpProbeResult {
  ok: boolean;
  latencyMs: number;
  serverInfo?: { name?: string; version?: string };
  toolsCount: number;
  toolNames: string[];
  error?: string;
  httpStatus?: number;
  authRequired?: boolean;
  wwwAuthenticate?: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: any;
  error?: { code: number; message: string };
}

function parseSseJsonRpc(body: string): JsonRpcResponse {
  const lines = body.split(/\r?\n/);
  const dataLines: string[] = [];
  let lastParsed: JsonRpcResponse | null = null;
  for (const line of lines) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    } else if (!line.trim() && dataLines.length > 0) {
      const payload = dataLines.join('\n').trim();
      dataLines.length = 0;
      if (payload && payload !== '[DONE]') {
        try {
          lastParsed = JSON.parse(payload) as JsonRpcResponse;
        } catch {
          // ignore non-json SSE lines
        }
      }
    }
  }
  if (dataLines.length > 0) {
    const payload = dataLines.join('\n').trim();
    if (payload && payload !== '[DONE]') {
      lastParsed = JSON.parse(payload) as JsonRpcResponse;
    }
  }
  if (!lastParsed) {
    throw new Error('SSE stream did not contain a JSON-RPC response');
  }
  return lastParsed;
}

export async function probeHttpMcpServer(options: McpProbeOptions): Promise<McpProbeResult> {
  const started = Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const redactor = new SecretRedactor();

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(options.url);
  } catch {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      toolsCount: 0,
      toolNames: [],
      error: 'Invalid MCP server URL',
    };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      toolsCount: 0,
      toolNames: [],
      error: 'MCP URL must start with http:// or https://',
    };
  }

  const token =
    options.accessToken?.trim() ||
    (options.authEnvVar ? process.env[options.authEnvVar]?.trim() : undefined);
  if (token) redactor.register(token);

  let sessionId: string | null = null;
  let nextId = 1;
  let lastHttpStatus: number | undefined;
  let lastWwwAuthenticate: string | undefined;

  const rpc = async (
    method: string,
    params?: Record<string, unknown>,
    isNotification = false,
  ): Promise<any> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        ...(options.headers ?? {}),
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      if (token) {
        if (token.startsWith('figd_')) {
          headers['X-Figma-Token'] = token;
        } else {
          headers.Authorization = `Bearer ${token}`;
        }
      }
      if (sessionId) {
        headers['Mcp-Session-Id'] = sessionId;
      }

      const res = await fetchImpl(parsedUrl.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          method,
          ...(params !== undefined ? { params } : {}),
          ...(isNotification ? {} : { id: nextId++ }),
        }),
        signal: controller.signal,
      });

      const sid = res.headers.get('mcp-session-id');
      if (sid) sessionId = sid;

      if (isNotification && (res.status === 202 || res.status === 204 || res.ok)) {
        return undefined;
      }

      if (!res.ok) {
        lastHttpStatus = res.status;
        const wwwAuth = res.headers.get('www-authenticate');
        if (wwwAuth) lastWwwAuthenticate = wwwAuth;
        const errText = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${redactor.redact(errText.slice(0, 220))}`);
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const rawText = await res.text();
      if (!rawText.trim()) return undefined;

      const parsed: JsonRpcResponse = contentType.includes('text/event-stream')
        ? parseSseJsonRpc(rawText)
        : (JSON.parse(rawText) as JsonRpcResponse);

      if (parsed.error) {
        throw new Error(`MCP error (${parsed.error.code}): ${redactor.redact(parsed.error.message)}`);
      }
      return parsed.result;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const initResult = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'ricstack-dashboard', version: '0.1.0' },
    });
    await rpc('notifications/initialized', undefined, true).catch(() => undefined);

    let toolNames: string[] = [];
    try {
      const listResult = await rpc('tools/list', {});
      if (Array.isArray(listResult?.tools)) {
        toolNames = listResult.tools
          .map((t: any) => (typeof t?.name === 'string' ? t.name : ''))
          .filter(Boolean);
      }
    } catch {
      // Some MCP endpoints succeed on initialize even if tools/list requires auth or session state
    }

    return {
      ok: true,
      latencyMs: Date.now() - started,
      serverInfo:
        initResult?.serverInfo && typeof initResult.serverInfo === 'object'
          ? {
              name: typeof initResult.serverInfo.name === 'string' ? initResult.serverInfo.name : undefined,
              version:
                typeof initResult.serverInfo.version === 'string' ? initResult.serverInfo.version : undefined,
            }
          : undefined,
      toolsCount: toolNames.length,
      toolNames,
    };
  } catch (err) {
    const authRequired = lastHttpStatus === 401 || lastHttpStatus === 403;
    return {
      ok: false,
      latencyMs: Date.now() - started,
      toolsCount: 0,
      toolNames: [],
      error: redactor.redact((err as Error).message),
      ...(lastHttpStatus !== undefined ? { httpStatus: lastHttpStatus } : {}),
      ...(authRequired ? { authRequired: true } : {}),
      ...(lastWwwAuthenticate ? { wwwAuthenticate: lastWwwAuthenticate } : {}),
    };
  }
}
