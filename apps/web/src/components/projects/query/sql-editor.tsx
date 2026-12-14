'use client';

import Editor, { loader, type OnMount } from '@monaco-editor/react';
import type { SchemaCatalog } from '@pg-pilot/types';
import type * as Monaco from 'monaco-editor';
import { useTheme } from 'next-themes';
import { useEffect, useRef, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { formatSql } from '@/lib/query/format';
import { buildCompletions } from '@/lib/query/completions';
import { readMonacoTheme, type MonacoPalette } from '@/lib/query/monaco-theme';

// Monaco is served from our own origin (apps/web/scripts/copy-monaco.mjs), never a CDN.
loader.config({ paths: { vs: '/monaco/vs' } });

type MonacoApi = Parameters<OnMount>[1];
type CodeEditor = Parameters<OnMount>[0];

export interface EditorMarker {
  /** 0-based offset into the editor text. */
  offset: number;
  message: string;
}

export interface SqlEditorHandle {
  /** Moves the cursor to a 0-based offset and focuses the editor. */
  reveal(offset: number): void;
  getSelectionText(): { text: string; startOffset: number } | null;
}

/** Monaco with Postgres highlighting, schema autocomplete and the PG Pilot themes. */
export default function SqlEditor({
  path,
  value,
  onChange,
  onRun,
  onRunSelection,
  catalog,
  marker,
  handleRef,
  label,
}: {
  /** One Monaco model per tab keeps undo history and cursor position when switching. */
  path: string;
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  onRunSelection: () => void;
  catalog: SchemaCatalog | undefined;
  marker: EditorMarker | null;
  handleRef: React.MutableRefObject<SqlEditorHandle | null>;
  label: string;
}) {
  const { resolvedTheme } = useTheme();
  const [ready, setReady] = useState<{ editor: CodeEditor; monaco: MonacoApi } | null>(null);
  const [palette, setPalette] = useState<MonacoPalette | null>(null);
  const callbacks = useRef({ onRun, onRunSelection });
  const catalogRef = useRef(catalog);

  useEffect(() => {
    callbacks.current = { onRun, onRunSelection };
    catalogRef.current = catalog;
  });

  // Colors follow the theme and the accent: recompute when either changes.
  useEffect(() => {
    const update = () => setPalette(readMonacoTheme());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-accent', 'style'],
    });
    return () => observer.disconnect();
  }, [resolvedTheme]);

  useEffect(() => {
    if (!ready || !palette) return;
    const { monaco } = ready;
    monaco.editor.defineTheme('spernix', {
      base: palette.dark ? 'vs-dark' : 'vs',
      inherit: false,
      rules: [
        { token: 'keyword', foreground: palette.keyword },
        { token: 'keyword.sql', foreground: palette.keyword },
        { token: 'string', foreground: palette.string },
        { token: 'string.sql', foreground: palette.string },
        { token: 'number', foreground: palette.number },
        { token: 'comment', foreground: palette.comment, fontStyle: 'italic' },
        { token: 'operator', foreground: palette.foreground },
        { token: 'predefined', foreground: palette.keyword },
      ],
      colors: {
        'editor.background': palette.background,
        'editor.foreground': palette.foreground,
        'editorLineNumber.foreground': palette.muted,
        'editorLineNumber.activeForeground': palette.primary,
        'editorCursor.foreground': palette.primary,
        'editor.selectionBackground': palette.selection,
        'editor.lineHighlightBackground': palette.lineHighlight,
        'editorWidget.background': palette.widget,
        'editorSuggestWidget.background': palette.widget,
        'editorSuggestWidget.selectedBackground': palette.selection,
        'editorSuggestWidget.highlightForeground': palette.primary,
      },
    });
    monaco.editor.setTheme('spernix');
  }, [ready, palette]);

  // Autocomplete from the schema cache. One provider per editor, reading the latest catalog.
  useEffect(() => {
    if (!ready) return;
    const { monaco } = ready;
    const completion = monaco.languages.registerCompletionItemProvider('sql', {
      triggerCharacters: ['.', ' '],
      provideCompletionItems: (model: Monaco.editor.ITextModel, position: Monaco.Position) => {
        const word = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        const before = model.getValueInRange({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        });
        const kinds = monaco.languages.CompletionItemKind;
        return {
          suggestions: buildCompletions(catalogRef.current, before).map((item) => ({
            label: item.label,
            detail: item.detail,
            insertText: item.insertText,
            sortText: item.sortText,
            kind:
              item.kind === 'table'
                ? kinds.Struct
                : item.kind === 'column'
                  ? kinds.Field
                  : item.kind === 'function'
                    ? kinds.Function
                    : item.kind === 'schema'
                      ? kinds.Module
                      : kinds.Keyword,
            range,
          })),
        };
      },
    });
    const formatting = monaco.languages.registerDocumentFormattingEditProvider('sql', {
      provideDocumentFormattingEdits: (model: Monaco.editor.ITextModel) => [
        { range: model.getFullModelRange(), text: formatSql(model.getValue()) },
      ],
    });
    return () => {
      completion.dispose();
      formatting.dispose();
    };
  }, [ready]);

  // Error position: a red squiggle at the failing token.
  useEffect(() => {
    if (!ready) return;
    const { editor, monaco } = ready;
    const model = editor.getModel();
    if (!model) return;
    if (!marker) {
      monaco.editor.setModelMarkers(model, 'spernix', []);
      return;
    }
    const start = model.getPositionAt(Math.min(marker.offset, model.getValueLength()));
    const word = model.getWordAtPosition(start);
    monaco.editor.setModelMarkers(model, 'spernix', [
      {
        severity: monaco.MarkerSeverity.Error,
        message: marker.message,
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: start.lineNumber,
        endColumn: word && word.endColumn > start.column ? word.endColumn : start.column + 1,
      },
    ]);
  }, [ready, marker, value]);

  const mount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () =>
      callbacks.current.onRun(),
    );
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () =>
      callbacks.current.onRunSelection(),
    );
    handleRef.current = {
      reveal(offset) {
        const model = editor.getModel();
        if (!model) return;
        const position = model.getPositionAt(Math.min(offset, model.getValueLength()));
        editor.setPosition(position);
        editor.revealPositionInCenter(position);
        editor.focus();
      },
      getSelectionText() {
        const model = editor.getModel();
        const selection = editor.getSelection();
        if (!model || !selection || selection.isEmpty()) return null;
        return {
          text: model.getValueInRange(selection),
          startOffset: model.getOffsetAt(selection.getStartPosition()),
        };
      },
    };
    setReady({ editor, monaco });
  };

  const fontFamily =
    typeof document === 'undefined'
      ? 'monospace'
      : getComputedStyle(document.documentElement).getPropertyValue('--font-jetbrains-mono') ||
        'monospace';

  return (
    <div className="h-full min-h-40 w-full font-mono" data-testid="sql-editor">
      <Editor
        height="100%"
        language="sql"
        path={path}
        theme={palette?.dark ? 'vs-dark' : 'vs'}
        value={value}
        onChange={(next) => onChange(next ?? '')}
        onMount={mount}
        loading={<Skeleton className="h-full w-full rounded-none" />}
        options={{
          ariaLabel: label,
          fontFamily: `${fontFamily}, ui-monospace, monospace`,
          fontSize: 13,
          lineHeight: 20,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          automaticLayout: true,
          tabSize: 2,
          wordWrap: 'on',
          padding: { top: 8, bottom: 8 },
          renderLineHighlight: 'none',
          fixedOverflowWidgets: true,
          suggest: { showWords: false },
          quickSuggestions: { other: true, comments: false, strings: false },
        }}
      />
    </div>
  );
}
