import { describe, expect, it } from 'vitest';
import {
  FIGMA_REMOTE_MCP_URL,
  HttpFigmaMcpGateway,
  InMemoryFigmaMcpGateway,
  parseFigmaUrl,
} from '../src/index.js';

describe('@ricstack/figma', () => {
  it('parses standard, branch, and node-id Figma URLs and rejects non-Figma domains', () => {
    expect(parseFigmaUrl('https://www.figma.com/design/AbCdEf1234/My-App?node-id=12-34')).toEqual({
      url: 'https://www.figma.com/design/AbCdEf1234/My-App?node-id=12-34',
      fileKey: 'AbCdEf1234',
      nodeId: '12:34',
      fileName: 'My-App',
    });

    expect(
      parseFigmaUrl('https://www.figma.com/design/RootKey123/branch/BranchKey99/Dashboard?node-id=1%3A9'),
    ).toMatchObject({
      fileKey: 'BranchKey99',
      nodeId: '1:9',
      fileName: 'Dashboard',
    });

    expect(() => parseFigmaUrl('https://evil.example.com/design/AbCd1234/App')).toThrow(/not a valid Figma domain/);
  });

  it('communicates over Streamable HTTP MCP (JSON + SSE) with session reuse and X-Figma-Token for figd_ PATs', async () => {
    const methods: string[] = [];
    let receivedSession = '';
    let receivedFigmaHeader = '';
    let receivedAuth = '';

    const fakeFetch: typeof fetch = async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers['X-Figma-Token']) receivedFigmaHeader = headers['X-Figma-Token'];
      if (headers.Authorization) receivedAuth = headers.Authorization;
      if (headers['Mcp-Session-Id']) receivedSession = headers['Mcp-Session-Id'];

      const body = JSON.parse(String(init?.body));
      methods.push(body.method);

      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-123' },
          },
        );
      }
      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      if (body.method === 'tools/call') {
        const toolName = body.params?.name;
        if (toolName === 'get_design_context') {
          // Verify SSE response parsing too!
          const sse = `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: 'Hero Screen with CTA Button' }] },
          })}\n\n`;
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: `result:${toolName}` }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const gw = new HttpFigmaMcpGateway({
      mcpUrl: FIGMA_REMOTE_MCP_URL,
      accessToken: 'figd_testtoken1234567890123456',
      fetchImpl: fakeFetch,
    });

    const snap = await gw.inspectDesign('https://www.figma.com/design/FileKey99/Landing?node-id=2-5');
    expect(snap.designContext).toBe('Hero Screen with CTA Button');
    expect(snap.metadata).toBe('result:get_metadata');
    expect(snap.variableDefs).toBe('result:get_variable_defs');
    expect(receivedFigmaHeader).toBe('figd_testtoken1234567890123456');
    expect(receivedAuth).toBe('');
    expect(receivedSession).toBe('sess-123');
    expect(methods[0]).toBe('initialize');

    // Non-figd OAuth tokens still use Authorization: Bearer
    receivedFigmaHeader = '';
    receivedAuth = '';
    const oauthGw = new HttpFigmaMcpGateway({
      mcpUrl: FIGMA_REMOTE_MCP_URL,
      accessToken: 'oauth_figma_token_abc123',
      fetchImpl: fakeFetch,
    });
    await oauthGw.inspectDesign('https://www.figma.com/design/FileKey99/Landing?node-id=2-5');
    expect(receivedAuth).toBe('Bearer oauth_figma_token_abc123');
    expect(receivedFigmaHeader).toBe('');
  });

  it('supports deterministic InMemoryFigmaMcpGateway for tests', async () => {
    const fake = new InMemoryFigmaMcpGateway();
    fake.seedDesign('DemoKey12', { designContext: 'Custom Checkout Screen' });
    const snap = await fake.inspectDesign('https://www.figma.com/design/DemoKey12/Checkout?node-id=3-7');
    expect(snap.designContext).toBe('Custom Checkout Screen');
    expect(fake.inspectedUrls.length).toBe(1);
  });
});
