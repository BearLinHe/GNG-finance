"use client";
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from "@tanstack/react-table";
type DataTableProps<T> = {
  data: T[];
  columns: ColumnDef<T>[];
  emptyText?: string;
  emptyColSpan?: number;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string;
  tableClassName?: string;
};

export default function DataTable<T>({
  data,
  columns,
  emptyText = "暂无数据",
  emptyColSpan,
  onRowClick,
  rowClassName,
  tableClassName
}: DataTableProps<T>) {
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel()
  });

  const headerGroups = table.getHeaderGroups();
  const rows = table.getRowModel().rows;

  return (
    <table className={tableClassName}>
      <thead>
        {headerGroups.map((headerGroup) => (
          <tr key={headerGroup.id}>
            {headerGroup.headers.map((header) => (
              <th key={header.id}>
                {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={row.id}
            tabIndex={onRowClick ? 0 : undefined}
            onKeyDown={onRowClick ? event => {
              if (event.target===event.currentTarget && (event.key==="Enter" || event.key===" ")) {
                event.preventDefault(); onRowClick(row.original);
              }
            } : undefined}
            className={rowClassName?.(row.original)}
            onClick={onRowClick ? () => onRowClick(row.original) : undefined}
          >
            {row.getVisibleCells().map((cell) => (
              <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
            ))}
          </tr>
        ))}
        {!rows.length ? (
          <tr>
            <td colSpan={emptyColSpan || columns.length} className="muted">
              {emptyText}
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}
