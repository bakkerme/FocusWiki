import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHubApp } from '../server/app.js';
import { parseMarkdownReviewBlocks } from '../shared/changeReview.js';

const USER_NETWORK_DIAGRAM = `flowchart LR
    Internet((Internet)) --> Router["MikroTik router\\n192.168.88.1"]
    Router --> LAN["Main LAN\\n192.168.88.0/24"]
    LAN --> Clients["Client devices\\nApple / Nintendo / unknown"]
    LAN --> Servers["Servers\\naio / Raspberry Pi / Ubuntu"]
    LAN --> Storage["ASUSTOR NAS\\nstorage + containers"]
    LAN --> IoT["IoT\\nHue bridge"]
    LAN --> NetworkDevice["TP-Link device"]
    Tailscale["Tailscale overlay"] -. encrypted paths .-> Servers
    Tailscale -. HTTPS .-> Forgejo["Forgejo sidecar\\non ASUSTOR"]`;

const INITIAL_DOC = [
  '# Home Network Topology',
  '',
  'Primary LAN topology and Tailscale overlay routing.',
  '',
  '```mermaid',
  USER_NETWORK_DIAGRAM,
  '```',
  '',
  'Closing operations note.',
  ''
].join('\n');

function resolveChromiumExecutablePath(): string | undefined {
  if (fs.existsSync(chromium.executablePath())) return undefined;
  for (const candidate of ['/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function waitForLayoutFrame(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

describe('Mermaid diagram rendering, editing, and inert review', () => {
  it('keeps mermaid blocks inert in change review diffs', () => {
    const markdown = `# Topology\n\n\`\`\`mermaid\nflowchart LR\n    A --> B\n\`\`\`\n`;
    const blocks = parseMarkdownReviewBlocks(markdown);
    const codeBlock = blocks.find((block) => block.kind === 'code');
    expect(codeBlock).toBeTruthy();
    expect(codeBlock?.kind === 'code' ? codeBlock.language : null).toBe('mermaid');
    expect(JSON.stringify(blocks)).not.toContain('<svg');
  });

  describe('browser flows', () => {
    let root = '';
    let repo = '';
    let hub: ReturnType<typeof createHubApp> | undefined;
    let server: http.Server | undefined;
    let base = '';
    let browser: Browser | undefined;
    let page: Page | undefined;
    let pageErrors: string[] = [];

    beforeAll(async () => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'focuswiki-mermaid-browser-'));
      repo = path.join(root, 'repo');
      fs.mkdirSync(repo, { recursive: true });
      fs.writeFileSync(path.join(repo, 'README.md'), INITIAL_DOC, 'utf8');

      hub = createHubApp({
        projects: [
          {
            id: 'homelab',
            name: 'Home Network Docs',
            description: '',
            rootPath: repo,
            defaultDoc: 'README.md'
          }
        ],
        clientDistDir: path.resolve('dist/client'),
        enableWatcher: false
      });
      server = http.createServer(hub.app);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const channel =
        process.platform === 'linux' && process.env.RUNNER_ENVIRONMENT === 'github-hosted'
          ? 'chrome'
          : undefined;
      browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        channel,
        executablePath: channel ? undefined : resolveChromiumExecutablePath()
      });
    }, 45000);

    beforeEach(async () => {
      fs.writeFileSync(path.join(repo, 'README.md'), INITIAL_DOC, 'utf8');
      pageErrors = [];
      page = await browser!.newPage({ viewport: { width: 1280, height: 860 } });
      page.on('pageerror', (err) => pageErrors.push(err.message));
      await page.goto(base, { waitUntil: 'networkidle' });
      await page.locator('.mermaid-block-wrapper[data-mermaid-status="ready"] svg').first().waitFor({
        state: 'visible',
        timeout: 15000
      });
    });

    afterEach(async () => {
      const currentErrors = [...pageErrors];
      await page?.close();
      page = undefined;
      expect(currentErrors).toEqual([]);
    });

    afterAll(async () => {
      await browser?.close();
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      await hub?.close();
      if (root) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('renders Mermaid diagrams in Read mode with source inspection, zoom toggle, and no responsive overflow', async () => {
      const activePage = page!;
      const diagramWrapper = activePage.locator('.mermaid-block-wrapper').first();

      const svgText = await diagramWrapper.locator('.mermaid-svg-host svg').textContent();
      expect(svgText).toContain('MikroTik router');
      expect(svgText).toContain('192.168.88.1');
      expect(svgText).toContain('Main LAN');
      expect(svgText).toContain('Forgejo sidecar');
      expect(svgText).toContain('encrypted paths');

      // Source inspection toggle in Read mode
      await diagramWrapper.getByRole('button', { name: 'Source' }).click();
      expect(await diagramWrapper.locator('.mermaid-source-readonly').textContent()).toContain(
        'MikroTik router'
      );
      await diagramWrapper.getByRole('button', { name: 'Hide source' }).click();
      expect(await diagramWrapper.locator('.mermaid-source-readonly').count()).toBe(0);

      // Actual size / Fit to column width toggle
      await diagramWrapper.getByRole('button', { name: 'View diagram at actual size' }).click();
      expect(await diagramWrapper.getAttribute('class')).toContain('is-actual-size');
      await diagramWrapper.getByRole('button', { name: 'Fit diagram to column width' }).click();
      expect(await diagramWrapper.getAttribute('class')).not.toContain('is-actual-size');

      // Responsive viewports have no horizontal document overflow
      for (const viewport of [
        { width: 1280, height: 860 },
        { width: 390, height: 844 },
        { width: 844, height: 390 }
      ]) {
        await activePage.setViewportSize(viewport);
        await waitForLayoutFrame(activePage);
        const overflow = await activePage.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflow).toBeLessThanOrEqual(1);
      }
    });

    it('supports live source editing, syntax error recovery, toolbar insertion, and immediate Ctrl+S save from the diagram textarea', async () => {
      const activePage = page!;
      const diagramWrapper = activePage.locator('.mermaid-block-wrapper').first();

      await activePage.getByRole('button', { name: 'Edit' }).first().click();
      await diagramWrapper.getByRole('button', { name: 'Edit source' }).click();
      const textarea = diagramWrapper.getByRole('textbox', { name: 'Mermaid diagram source' });
      await textarea.waitFor({ state: 'visible' });

      // Introduce a syntax error -> visible role="alert" banner while keeping source editable
      await textarea.fill('flowchart LR\n    A --> [broken syntax');
      const alertBanner = diagramWrapper.locator('[role="alert"]');
      await alertBanner.waitFor({ state: 'visible', timeout: 10000 });
      expect(await alertBanner.textContent()).toContain('Mermaid syntax error');
      expect(await textarea.isVisible()).toBe(true);

      // Recover with valid updated syntax
      const updatedDiagram = USER_NETWORK_DIAGRAM.replace('TP-Link device', 'TP-Link Switch');
      await textarea.fill(updatedDiagram);
      await diagramWrapper.locator('.mermaid-svg-host svg').waitFor({ state: 'visible', timeout: 10000 });
      expect(await alertBanner.count()).toBe(0);
      expect(await diagramWrapper.locator('.mermaid-svg-host svg').textContent()).toContain(
        'TP-Link Switch'
      );

      // Insert a second Mermaid diagram via the editor toolbar
      await activePage.getByRole('button', { name: 'Insert Mermaid diagram' }).click();
      expect(await activePage.locator('.mermaid-block-wrapper').count()).toBe(2);
      await activePage
        .locator('.mermaid-block-wrapper[data-mermaid-status="ready"] svg')
        .nth(1)
        .waitFor({ state: 'visible', timeout: 10000 });

      // Ensure focus is inside the Mermaid source textarea when pressing Ctrl+S
      // and verify the shortcut is intercepted and triggers an immediate PUT save
      await textarea.focus();
      await activePage.evaluate(() => {
        (window as unknown as { __ctrlSPrevented?: boolean }).__ctrlSPrevented = false;
        const onKeyDown = (event: KeyboardEvent) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            (window as unknown as { __ctrlSPrevented?: boolean }).__ctrlSPrevented =
              event.defaultPrevented;
            window.removeEventListener('keydown', onKeyDown);
          }
        };
        window.addEventListener('keydown', onKeyDown);
      });

      const [saveResponse] = await Promise.all([
        activePage.waitForResponse(
          (res) => res.request().method() === 'PUT' && res.url().includes('/api/projects/homelab/doc'),
          { timeout: 5000 }
        ),
        activePage.keyboard.press('Control+s')
      ]);
      expect(saveResponse.ok()).toBe(true);
      expect(
        await activePage.evaluate(
          () => (window as unknown as { __ctrlSPrevented?: boolean }).__ctrlSPrevented
        )
      ).toBe(true);
      await activePage.locator('[data-save-state="saved"]').waitFor({ state: 'attached', timeout: 5000 });

      const savedOnDisk = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
      expect((savedOnDisk.match(/```mermaid/g) ?? []).length).toBe(2);
      expect(savedOnDisk).toContain('TP-Link Switch');
      expect(savedOnDisk).toContain('Start["Start"] --> Next["Next step"]');
      expect(savedOnDisk).toContain('Closing operations note.');
    });

    it('re-renders Mermaid SVG with the dark theme palette when data-theme changes to dark', async () => {
      const activePage = page!;
      const svgLocator = activePage.locator('.mermaid-block-wrapper .mermaid-svg-host svg').first();

      const lightSvgId = await svgLocator.getAttribute('id');
      const lightSvgHtml = await activePage
        .locator('.mermaid-block-wrapper .mermaid-svg-host')
        .first()
        .innerHTML();
      expect(lightSvgId).toBeTruthy();
      expect(lightSvgHtml).toContain('#171717');

      await activePage.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.colorScheme = 'dark';
      });

      // Wait for Mermaid to render a genuinely new SVG rather than matching the existing light SVG
      await activePage.waitForFunction(
        (previousId) => {
          const svg = document.querySelector('.mermaid-block-wrapper .mermaid-svg-host svg');
          return Boolean(svg && svg.id && svg.id !== previousId);
        },
        lightSvgId,
        { timeout: 10000 }
      );

      const darkSvgHtml = await activePage
        .locator('.mermaid-block-wrapper .mermaid-svg-host')
        .first()
        .innerHTML();
      expect(darkSvgHtml).toContain('#f4f4f5');
      expect(darkSvgHtml).toContain('#1f1f24');
    });
  });
});
