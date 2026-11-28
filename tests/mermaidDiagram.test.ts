import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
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

function resolveChromiumExecutablePath(): string | undefined {
  if (fs.existsSync(chromium.executablePath())) return undefined;
  for (const candidate of ['/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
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

  it('renders Mermaid diagrams in read/edit modes, supports editing, error recovery, toolbar insert, and dark theme', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'focuswiki-mermaid-browser-'));
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const initialDoc = [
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
    fs.writeFileSync(path.join(repo, 'README.md'), initialDoc, 'utf8');

    const hub = createHubApp({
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
    const server = http.createServer(hub.app);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

    const screenshotDir = process.env.FOCUSWIKI_MERMAID_SCREENSHOT_DIR;
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
    }

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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
      const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      const consoleErrors: string[] = [];
      page.on('pageerror', (err) => consoleErrors.push(err.message));

      await page.goto(base, { waitUntil: 'networkidle' });

      // 1. Read mode renders the user's exact flowchart diagram cleanly as SVG
      const diagramWrapper = page.locator('.mermaid-block-wrapper').first();
      await diagramWrapper.waitFor({ state: 'visible', timeout: 15000 });
      await page.locator('.mermaid-block-wrapper[data-mermaid-status="ready"] svg').first().waitFor({
        state: 'visible',
        timeout: 15000
      });

      const svgText = await diagramWrapper.locator('.mermaid-svg-host svg').textContent();
      expect(svgText).toContain('MikroTik router');
      expect(svgText).toContain('192.168.88.1');
      expect(svgText).toContain('Main LAN');
      expect(svgText).toContain('Forgejo sidecar');
      expect(svgText).toContain('encrypted paths');

      // Verify no horizontal document overflow at desktop
      const desktopOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(desktopOverflow).toBeLessThanOrEqual(1);

      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, '01-desktop-read-light.png') });
      }

      // 2. Toggle Source inspection in Read mode
      await diagramWrapper.getByRole('button', { name: 'Source' }).click();
      expect(await diagramWrapper.locator('.mermaid-source-readonly').textContent()).toContain(
        'MikroTik router'
      );
      await diagramWrapper.getByRole('button', { name: 'Hide source' }).click();
      expect(await diagramWrapper.locator('.mermaid-source-readonly').count()).toBe(0);

      // 3. Toggle Actual size / Fit to column width
      await diagramWrapper.getByRole('button', { name: 'View diagram at actual size' }).click();
      expect(await diagramWrapper.getAttribute('class')).toContain('is-actual-size');
      await diagramWrapper.getByRole('button', { name: 'Fit diagram to column width' }).click();
      expect(await diagramWrapper.getAttribute('class')).not.toContain('is-actual-size');

      // 4. Check responsive viewports (phone portrait & short landscape) have no page horizontal overflow
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(120);
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(mobileOverflow).toBeLessThanOrEqual(1);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, '02-mobile-portrait-read.png') });
      }

      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(120);
      const landscapeOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(landscapeOverflow).toBeLessThanOrEqual(1);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, '03-short-landscape-read.png') });
      }

      await page.setViewportSize({ width: 1280, height: 860 });

      // 5. Switch to Edit mode and test live editing, syntax error banner, recovery, and save
      await page.getByRole('button', { name: 'Edit' }).first().click();
      await diagramWrapper.getByRole('button', { name: 'Edit source' }).click();
      const textarea = diagramWrapper.getByRole('textbox', { name: 'Mermaid diagram source' });
      await textarea.waitFor({ state: 'visible' });

      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, '04-desktop-edit-source.png') });
      }

      // Introduce a syntax error -> must show visible role="alert" banner and keep source editable
      await textarea.fill('flowchart LR\n    A --> [broken syntax');
      const alertBanner = diagramWrapper.locator('[role="alert"]');
      await alertBanner.waitFor({ state: 'visible', timeout: 10000 });
      expect(await alertBanner.textContent()).toContain('Mermaid syntax error');
      expect(await textarea.isVisible()).toBe(true);

      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, '05-desktop-edit-error.png') });
      }

      // Recover with updated valid syntax
      const updatedDiagram = USER_NETWORK_DIAGRAM.replace('TP-Link device', 'TP-Link Switch');
      await textarea.fill(updatedDiagram);
      await diagramWrapper.locator('.mermaid-svg-host svg').waitFor({ state: 'visible', timeout: 10000 });
      expect(await alertBanner.count()).toBe(0);
      expect(await diagramWrapper.locator('.mermaid-svg-host svg').textContent()).toContain(
        'TP-Link Switch'
      );

      // Insert a second Mermaid diagram via the editor toolbar
      await page.getByRole('button', { name: 'Insert Mermaid diagram' }).click();
      expect(await page.locator('.mermaid-block-wrapper').count()).toBe(2);
      await page
        .locator('.mermaid-block-wrapper[data-mermaid-status="ready"] svg')
        .nth(1)
        .waitFor({ state: 'visible', timeout: 10000 });

      // Save changes and verify Markdown on disk
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(450);
      const savedOnDisk = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
      expect(savedOnDisk).toContain('```mermaid');
      expect(savedOnDisk).toContain('TP-Link Switch');
      expect(savedOnDisk).toContain('Closing operations note.');

      // 6. Verify dark mode re-renders diagrams cleanly
      await page.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.colorScheme = 'dark';
      });
      await page.waitForTimeout(250);
      await page
        .locator('.mermaid-block-wrapper[data-mermaid-status="ready"] svg')
        .first()
        .waitFor({ state: 'visible', timeout: 10000 });
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, '06-desktop-dark-mode.png') });
      }

      expect(consoleErrors).toEqual([]);
    } finally {
      await browser?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await hub.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 45000);
});
