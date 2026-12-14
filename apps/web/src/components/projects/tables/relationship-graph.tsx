'use client';
import { useState } from 'react';
import type { EditorTable } from '@pg-pilot/types';
import { Button } from '@/components/ui/button';
export function RelationshipGraph({
  tables,
  onTable,
}: {
  tables: EditorTable[];
  onTable: (table: EditorTable) => void;
}) {
  const [zoom, setZoom] = useState(1),
    [pan, setPan] = useState({ x: 20, y: 20 }),
    [drag, setDrag] = useState<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const positions = new Map(
    tables.map((table, index) => [
      `${table.schema}.${table.name}`,
      { x: (index % 3) * 300, y: Math.floor(index / 3) * 190 },
    ]),
  );
  return (
    <section aria-label="Relationship diagram" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          onClick={() => setZoom(Math.min(2.5, zoom + 0.2))}
          aria-label="Zoom in"
        >
          +
        </Button>
        <Button
          variant="outline"
          onClick={() => setZoom(Math.max(0.2, zoom - 0.2))}
          aria-label="Zoom out"
        >
          −
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            setZoom(1);
            setPan({ x: 20, y: 20 });
          }}
        >
          Reset diagram
        </Button>
        <span className="text-muted-foreground text-xs">
          Drag to pan · {Math.round(zoom * 100)}% · Select a table to open it.
        </span>
      </div>
      <svg
        role="group"
        aria-label="Tables and foreign-key relationships"
        className="bg-muted/30 h-[540px] w-full touch-none rounded-lg border"
        onPointerDown={(event) => {
          if ((event.target as Element).closest('[data-graph-table]')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y });
        }}
        onPointerMove={(event) => {
          if (drag)
            setPan({
              x: drag.panX + event.clientX - drag.x,
              y: drag.panY + event.clientY - drag.y,
            });
        }}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
      >
        <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
          {tables.flatMap((table) =>
            table.foreignKeys.map((key) => {
              const from = positions.get(`${table.schema}.${table.name}`),
                to = positions.get(`${key.schema}.${key.table}`);
              if (!from || !to) return null;
              return (
                <g key={`${table.schema}.${table.name}.${key.name}`}>
                  <path
                    d={`M${from.x + 240} ${from.y + 45} C${from.x + 280} ${from.y + 45},${to.x - 40} ${to.y + 45},${to.x} ${to.y + 45}`}
                    fill="none"
                    className="stroke-primary"
                    strokeWidth={2}
                  />
                  <text
                    x={(from.x + to.x + 240) / 2}
                    y={(from.y + to.y) / 2 + 36}
                    className="fill-muted-foreground text-[10px]"
                  >
                    {key.columns.join(',')} → {key.references.join(',')}
                  </text>
                </g>
              );
            }),
          )}
          {tables.map((table) => {
            const point = positions.get(`${table.schema}.${table.name}`)!;
            return (
              <g
                data-graph-table
                key={`${table.schema}.${table.name}`}
                transform={`translate(${point.x} ${point.y})`}
                role="button"
                tabIndex={0}
                className="group cursor-pointer outline-none"
                onClick={() => onTable(table)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onTable(table);
                  }
                }}
              >
                <rect
                  width={240}
                  height={140}
                  rx={10}
                  className="fill-card stroke-border group-focus:stroke-primary group-focus:stroke-[4px]"
                  strokeWidth={2}
                />
                <text x={14} y={26} className="fill-foreground text-sm font-semibold">
                  {table.schema}.{table.name.slice(0, 22)}
                </text>
                {table.columns.slice(0, 4).map((column, index) => (
                  <text
                    key={column.name}
                    x={14}
                    y={50 + index * 19}
                    className="fill-muted-foreground text-[11px]"
                  >
                    {table.primaryKey.includes(column.name) ? 'PK ' : ''}
                    {column.name.slice(0, 22)} : {column.type.slice(0, 16)}
                  </text>
                ))}
              </g>
            );
          })}
        </g>
      </svg>
      {!tables.length && (
        <p className="text-muted-foreground text-sm">
          No tables yet. Create a table to start a relationship diagram.
        </p>
      )}
    </section>
  );
}
