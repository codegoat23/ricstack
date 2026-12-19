import { spawn } from 'node:child_process';
import { sanitizeEnv, SecretRedactor } from '@ricstack/core';

export interface PreviewConfig {
  command: string;
  readyPath?: string;
  startupTimeoutSec?: number;
  routes?: string[];
}

export interface CapturedScreenshot {
  name: string;
  route: string;
  viewport: { width: number; height: number };
  mimeType: string;
  base64: string;
}

export interface PreviewCaptureResult {
  available: boolean;
  url: string;
  consoleErrors: string[];
  pageErrors: string[];
  screenshots: CapturedScreenshot[];
  note?: string;
}

async function waitForHttpReady(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(url, { method: 'GET', signal: controller.signal });
        if (res.status < 500) return true;
      } finally {
        clearTimeout(t);
      }
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

/**
 * Boots the repository's configured preview/dev server on an isolated port,
 * captures desktop (1280x800) and mobile (390x844) PNG screenshots plus
 * console/page errors via Playwright (if installed), and tears down cleanly.
 */
export async function captureVisualPreview(options: {
  worktreeDir: string;
  preview: PreviewConfig;
  port: number;
  redactor?: SecretRedactor;
}): Promise<PreviewCaptureResult> {
  const redactor = options.redactor ?? new SecretRedactor();
  const readyPath = options.preview.readyPath?.startsWith('/')
    ? options.preview.readyPath
    : `/${options.preview.readyPath ?? ''}`;
  const baseUrl = `http://127.0.0.1:${options.port}`;
  const readyUrl = `${baseUrl}${readyPath}`;
  const startupMs = Math.max(3, Math.min(120, options.preview.startupTimeoutSec ?? 25)) * 1000;
  const routes = options.preview.routes && options.preview.routes.length > 0 ? options.preview.routes : ['/'];

  // Dynamically load optional Playwright peer without forcing it on non-UI repos
  let playwright: any = null;
  try {
    const modName = 'playwright';
    playwright = await import(modName);
  } catch {
    return {
      available: false,
      url: readyUrl,
      consoleErrors: [],
      pageErrors: [],
      screenshots: [],
      note: 'Playwright is not installed in this environment. Install `playwright` to enable automated visual preview screenshots.',
    };
  }

  const env = sanitizeEnv(process.env, {
    PORT: String(options.port),
    RICSTACK_PORT: String(options.port),
  });

  const child = spawn(options.preview.command, {
    cwd: options.worktreeDir,
    env,
    shell: true,
    stdio: 'ignore',
    windowsHide: true,
  });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const screenshots: CapturedScreenshot[] = [];

  try {
    const ready = await waitForHttpReady(readyUrl, startupMs);
    if (!ready) {
      return {
        available: false,
        url: readyUrl,
        consoleErrors,
        pageErrors,
        screenshots,
        note: `Preview server did not respond at ${readyUrl} within ${Math.round(startupMs / 1000)}s.`,
      };
    }

    const browser = await playwright.chromium.launch({ headless: true });
    try {
      const viewports = [
        { key: 'desktop', width: 1280, height: 800 },
        { key: 'mobile', width: 390, height: 844 },
      ];

      for (const vp of viewports) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await context.newPage();
        page.on('console', (msg: any) => {
          if (msg.type?.() === 'error') {
            consoleErrors.push(redactor.redact(String(msg.text?.() ?? 'console error')));
          }
        });
        page.on('pageerror', (err: any) => {
          pageErrors.push(redactor.redact(String(err?.message ?? err)));
        });

        for (let rIdx = 0; rIdx < routes.length; rIdx++) {
          const route = routes[rIdx]!.startsWith('/') ? routes[rIdx]! : `/${routes[rIdx]!}`;
          await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle', timeout: 15_000 }).catch(() => undefined);
          const buf = (await page.screenshot({ type: 'png', fullPage: false })) as Buffer;
          const suffix = routes.length === 1 ? '' : `-${rIdx + 1}`;
          screenshots.push({
            name: `preview-${vp.key}${suffix}.png`,
            route,
            viewport: { width: vp.width, height: vp.height },
            mimeType: 'image/png',
            base64: buf.toString('base64'),
          });
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }

    return {
      available: true,
      url: readyUrl,
      consoleErrors,
      pageErrors,
      screenshots,
    };
  } catch (err) {
    return {
      available: false,
      url: readyUrl,
      consoleErrors,
      pageErrors,
      screenshots,
      note: redactor.redact((err as Error).message),
    };
  } finally {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore teardown errors
    }
  }
}
