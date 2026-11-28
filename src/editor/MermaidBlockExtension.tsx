import { Node, mergeAttributes } from '@tiptap/core';
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps
} from '@tiptap/react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Code2,
  Maximize2,
  Minimize2,
  Trash2
} from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useEditorBridge } from './EmbedContext';
import {
  getResolvedDocumentTheme,
  renderMermaidSvg,
  type ResolvedMermaidTheme
} from './mermaidRenderer';

export const DEFAULT_MERMAID_TEMPLATE = `flowchart LR
    Start["Start"] --> Next["Next step"]`;

function useResolvedTheme(): ResolvedMermaidTheme {
  const [theme, setTheme] = useState<ResolvedMermaidTheme>(() => getResolvedDocumentTheme());

  useEffect(() => {
    const sync = () => setTheme(getResolvedDocumentTheme());
    sync();

    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });

    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', sync);

    return () => {
      observer.disconnect();
      media?.removeEventListener?.('change', sync);
    };
  }, []);

  return theme;
}

function MermaidNodeView(props: NodeViewProps) {
  const { node, updateAttributes, deleteNode, editor, getPos } = props;
  const { isEditing } = useEditorBridge();
  const theme = useResolvedTheme();

  const code = String(node.attrs.code ?? '');
  const [draftCode, setDraftCode] = useState<string>(code);
  const [sourceOpen, setSourceOpen] = useState<boolean>(false);
  const [actualSize, setActualSize] = useState<boolean>(false);
  const [confirmRemove, setConfirmRemove] = useState<boolean>(false);

  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [naturalWidth, setNaturalWidth] = useState<number | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState<boolean>(true);
  const renderSeqRef = useRef<number>(0);

  useEffect(() => {
    setDraftCode(code);
  }, [code]);

  useEffect(() => {
    if (!isEditing) {
      setConfirmRemove(false);
    }
  }, [isEditing]);

  useEffect(() => {
    if (!confirmRemove) return;
    const timer = window.setTimeout(() => setConfirmRemove(false), 3200);
    return () => window.clearTimeout(timer);
  }, [confirmRemove]);

  useEffect(() => {
    const seq = ++renderSeqRef.current;
    setIsRendering(true);

    const delayMs = isEditing && sourceOpen ? 180 : 0;
    const timer = window.setTimeout(() => {
      void renderMermaidSvg(draftCode, theme).then((result) => {
        if (renderSeqRef.current !== seq) return;
        setIsRendering(false);
        if (result.ok) {
          setSvgMarkup(result.svg);
          setNaturalWidth(result.naturalWidth);
          setRenderError(null);
        } else {
          setSvgMarkup('');
          setNaturalWidth(null);
          setRenderError(result.error);
        }
      });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [draftCode, theme, isEditing, sourceOpen]);

  function moveBlock(direction: -1 | 1) {
    if (typeof getPos !== 'function') return;
    const pos = getPos();
    if (typeof pos !== 'number') return;
    const { doc, tr } = editor.state;
    const $pos = doc.resolve(pos);
    const index = $pos.index(0);
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= doc.childCount) return;

    const currentNode = doc.child(index);
    const siblingNode = doc.child(targetIndex);

    if (direction === -1) {
      const siblingStart = pos - siblingNode.nodeSize;
      tr.replaceWith(siblingStart, pos + currentNode.nodeSize, [currentNode, siblingNode]);
    } else {
      const currentEnd = pos + currentNode.nodeSize;
      tr.replaceWith(pos, currentEnd + siblingNode.nodeSize, [siblingNode, currentNode]);
    }
    editor.view.dispatch(tr.scrollIntoView());
  }

  function handleCodeChange(next: string) {
    setDraftCode(next);
    updateAttributes({ code: next });
  }

  const showSourcePanel = sourceOpen || Boolean(renderError);
  const lineCount = Math.min(18, Math.max(4, draftCode.split('\n').length + 1));

  return (
    <NodeViewWrapper
      className={`mermaid-block-wrapper ${isEditing ? 'is-edit-mode' : 'is-read-mode'}${actualSize ? ' is-actual-size' : ''}`}
      data-mermaid-status={renderError ? 'error' : isRendering && !svgMarkup ? 'loading' : 'ready'}
      contentEditable={false}
    >
      <div className="mermaid-block-header">
        <div className="mermaid-title-group">
          <span className="mermaid-block-title">Mermaid</span>
        </div>

        <div className="mermaid-block-actions">
          {!renderError && svgMarkup && naturalWidth && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setActualSize((v) => !v)}
              aria-label={actualSize ? 'Fit diagram to column width' : 'View diagram at actual size'}
              title={actualSize ? 'Fit diagram to column width' : 'View diagram at actual size'}
            >
              {actualSize ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          )}
          {!renderError && (
            <button
              type="button"
              className={`btn btn-compact ${sourceOpen ? 'is-active-btn' : ''}`}
              onClick={() => setSourceOpen((v) => !v)}
              aria-expanded={showSourcePanel}
            >
              <Code2 size={13} aria-hidden="true" />
              <span>
                {isEditing
                  ? sourceOpen
                    ? 'Hide source'
                    : 'Edit source'
                  : sourceOpen
                    ? 'Hide source'
                    : 'Source'}
              </span>
            </button>
          )}

          {isEditing && (
            <>
              <button
                type="button"
                className="icon-btn"
                onClick={() => moveBlock(-1)}
                aria-label="Move Mermaid diagram up"
                title="Move block up"
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => moveBlock(1)}
                aria-label="Move Mermaid diagram down"
                title="Move block down"
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                className={confirmRemove ? 'btn btn-compact btn-danger' : 'icon-btn icon-btn-danger'}
                onClick={() => {
                  if (confirmRemove) {
                    deleteNode();
                  } else {
                    setConfirmRemove(true);
                  }
                }}
                aria-label={confirmRemove ? 'Confirm remove Mermaid diagram' : 'Remove Mermaid diagram'}
                title={confirmRemove ? 'Click again to remove diagram' : 'Remove Mermaid diagram'}
              >
                <Trash2 size={14} />
                {confirmRemove && <span>Confirm</span>}
              </button>
            </>
          )}
        </div>
      </div>

      {showSourcePanel && (
        <div className="mermaid-source-drawer">
          {isEditing ? (
            <textarea
              className="mermaid-source-textarea"
              aria-label="Mermaid diagram source"
              spellCheck={false}
              rows={lineCount}
              value={draftCode}
              onChange={(e) => handleCodeChange(e.target.value)}
            />
          ) : (
            <pre className="mermaid-source-readonly">
              <code>{draftCode}</code>
            </pre>
          )}
        </div>
      )}

      {renderError && (
        <div className="mermaid-error-banner" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <div className="mermaid-error-text">
            <strong>Mermaid syntax error</strong>
            <span>{renderError}</span>
          </div>
        </div>
      )}

      {!renderError && (
        <div
          className="mermaid-diagram-stage"
          role="figure"
          aria-label="Mermaid diagram"
          style={
            naturalWidth
              ? ({ '--mermaid-natural-width': `${naturalWidth}px` } as CSSProperties)
              : undefined
          }
        >
          {svgMarkup ? (
            <div
              className="mermaid-svg-host"
              dangerouslySetInnerHTML={{ __html: svgMarkup }}
            />
          ) : (
            <div className="mermaid-loading-state">Rendering diagram…</div>
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const MermaidBlockExtension = Node.create({
  name: 'mermaidBlock',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      code: { default: DEFAULT_MERMAID_TEMPLATE }
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-mermaid-block]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-mermaid-block': 'true' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MermaidNodeView);
  }
});
