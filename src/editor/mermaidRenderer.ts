export type ResolvedMermaidTheme = 'light' | 'dark';

export interface MermaidRenderSuccess {
  ok: true;
  svg: string;
  naturalWidth: number | null;
}

export interface MermaidRenderFailure {
  ok: false;
  error: string;
}

export type MermaidRenderResult = MermaidRenderSuccess | MermaidRenderFailure;

const SANS_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

let mermaidModulePromise: Promise<typeof import('mermaid')['default']> | null = null;
let renderQueue: Promise<unknown> = Promise.resolve();
let renderCounter = 0;

function loadMermaid() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid').then((mod) => mod.default);
  }
  return mermaidModulePromise;
}

function getThemeConfig(theme: ResolvedMermaidTheme) {
  if (theme === 'dark') {
    return {
      theme: 'base' as const,
      themeVariables: {
        darkMode: true,
        fontFamily: SANS_FONT_STACK,
        fontSize: '14px',
        background: '#141417',
        primaryColor: '#1f1f24',
        primaryTextColor: '#f4f4f5',
        primaryBorderColor: '#52525b',
        secondaryColor: '#1a1a1f',
        secondaryTextColor: '#f4f4f5',
        secondaryBorderColor: '#3f3f46',
        tertiaryColor: '#222228',
        tertiaryTextColor: '#e4e4e7',
        tertiaryBorderColor: '#3f3f46',
        lineColor: '#a1a1aa',
        textColor: '#f4f4f5',
        mainBkg: '#1f1f24',
        nodeBorder: '#52525b',
        clusterBkg: '#1a1a1f',
        clusterBorder: '#3f3f46',
        edgeLabelBackground: '#141417',
        actorBkg: '#1f1f24',
        actorBorder: '#52525b',
        actorTextColor: '#f4f4f5',
        actorLineColor: '#71717a',
        signalColor: '#d4d4d8',
        signalTextColor: '#f4f4f5',
        labelBoxBkgColor: '#1a1a1f',
        labelBoxBorderColor: '#3f3f46',
        labelTextColor: '#f4f4f5',
        noteBkgColor: '#27272d',
        noteBorderColor: '#52525b',
        noteTextColor: '#f4f4f5'
      }
    };
  }

  return {
    theme: 'base' as const,
    themeVariables: {
      darkMode: false,
      fontFamily: SANS_FONT_STACK,
      fontSize: '14px',
      background: '#ffffff',
      primaryColor: '#f4f4f5',
      primaryTextColor: '#171717',
      primaryBorderColor: '#a1a1aa',
      secondaryColor: '#fafafa',
      secondaryTextColor: '#171717',
      secondaryBorderColor: '#d4d4d8',
      tertiaryColor: '#eff6ff',
      tertiaryTextColor: '#171717',
      tertiaryBorderColor: '#bfdbfe',
      lineColor: '#525252',
      textColor: '#171717',
      mainBkg: '#f4f4f5',
      nodeBorder: '#a1a1aa',
      clusterBkg: '#fafafa',
      clusterBorder: '#d4d4d8',
      edgeLabelBackground: '#ffffff',
      actorBkg: '#f4f4f5',
      actorBorder: '#a1a1aa',
      actorTextColor: '#171717',
      actorLineColor: '#737373',
      signalColor: '#525252',
      signalTextColor: '#171717',
      labelBoxBkgColor: '#fafafa',
      labelBoxBorderColor: '#d4d4d8',
      labelTextColor: '#171717',
      noteBkgColor: '#fef3c7',
      noteBorderColor: '#d97706',
      noteTextColor: '#171717'
    }
  };
}

function formatMermaidError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === 'object' && error !== null && 'str' in error && typeof error.str === 'string') {
    return error.str.trim();
  }
  return typeof error === 'string' && error.trim()
    ? error.trim()
    : 'Unable to parse Mermaid diagram syntax.';
}

export function getResolvedDocumentTheme(): ResolvedMermaidTheme {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return 'light';
  }
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark' || attr === 'light') {
    return attr;
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function extractSvgNaturalWidth(svg: string): number | null {
  const viewBoxMatch = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(svg);
  if (viewBoxMatch) {
    const parts = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && parts[2] > 0) {
      return Math.ceil(parts[2]);
    }
  }
  const maxWidthMatch = /max-width:\s*([0-9.]+)px/i.exec(svg);
  if (maxWidthMatch) {
    const parsed = Number(maxWidthMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }
  return null;
}

export function renderMermaidSvg(
  source: string,
  theme: ResolvedMermaidTheme
): Promise<MermaidRenderResult> {
  const trimmed = source.trim();
  if (!trimmed) {
    return Promise.resolve({
      ok: false,
      error: 'Diagram source is empty. Add Mermaid syntax to render a diagram.'
    });
  }

  const job = renderQueue.then(async (): Promise<MermaidRenderResult> => {
    const id = `focus-mermaid-${++renderCounter}`;
    try {
      const mermaid = await loadMermaid();
      const themeCfg = getThemeConfig(theme);
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        fontFamily: SANS_FONT_STACK,
        flowchart: {
          htmlLabels: true,
          useMaxWidth: true
        },
        ...themeCfg
      });

      const rendered = await mermaid.render(id, trimmed);
      return {
        ok: true,
        svg: rendered.svg,
        naturalWidth: extractSvgNaturalWidth(rendered.svg)
      };
    } catch (error) {
      if (typeof document !== 'undefined') {
        document.getElementById(`d${id}`)?.remove();
        document.getElementById(id)?.remove();
      }
      return { ok: false, error: formatMermaidError(error) };
    }
  });

  renderQueue = job.then(
    () => undefined,
    () => undefined
  );
  return job;
}
