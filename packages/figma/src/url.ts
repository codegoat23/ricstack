import type { FigmaNodeRef } from './types.js';

export function parseFigmaUrl(rawUrl: string): FigmaNodeRef {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid Figma URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported Figma URL protocol: "${parsed.protocol}"`);
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'figma.com' && !host.endsWith('.figma.com')) {
    throw new Error(`URL host "${parsed.hostname}" is not a valid Figma domain`);
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  // Supported shapes:
  //   /design/:fileKey/:fileName
  //   /file/:fileKey/:fileName
  //   /design/:fileKey/branch/:branchKey/:fileName
  //   /board/:fileKey/:fileName
  const kind = segments[0];
  if (!kind || !['design', 'file', 'board', 'proto'].includes(kind)) {
    throw new Error(`Unsupported Figma URL path: "${parsed.pathname}"`);
  }

  let fileKey = segments[1] ?? '';
  let fileName: string | null = segments[2] ? decodeURIComponent(segments[2]) : null;

  if (segments[2] === 'branch' && segments[3]) {
    fileKey = segments[3];
    fileName = segments[4] ? decodeURIComponent(segments[4]) : null;
  }

  if (!fileKey || !/^[A-Za-z0-9_-]{4,}$/.test(fileKey)) {
    throw new Error(`Could not extract a valid Figma fileKey from URL: "${rawUrl}"`);
  }

  const rawNodeId = parsed.searchParams.get('node-id');
  const nodeId = rawNodeId ? decodeURIComponent(rawNodeId).replace(/-/g, ':') : null;

  return {
    url: parsed.toString(),
    fileKey,
    nodeId,
    fileName,
  };
}
