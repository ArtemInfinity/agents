'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Database,
  RefreshCw,
  CheckCircle2,
  Lock,
  Pencil,
  Check,
  X,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

type TableName = 'posts' | 'messages' | 'chats' | 'users';

interface PostgresApiResponse {
  table: TableName;
  tables: TableName[];
  readOnlyColumns: string[];
  rows: Record<string, unknown>[];
  pagination: {
    page: number;
    limit: number;
    total: number;
  };
  error?: string;
}

interface EditingCell {
  rowId: number;
  column: string;
  value: string;
}

const TABLES: TableName[] = ['posts', 'messages', 'chats', 'users'];

export default function PostgresInspectorPage() {
  const [activeTable, setActiveTable] = useState<TableName>('posts');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [readOnlyColumns, setReadOnlyColumns] = useState<string[]>([
    'id',
    'chatId',
    'createdAt',
  ]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [limit] = useState(50);

  const [publishedOnly, setPublishedOnly] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  /**
   * Manual refresh handler triggered by the Refresh button.
   */
  const handleRefresh = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setEditingCell(null);

    try {
      const res = await fetch(
        `/api/dev/postgre?table=${activeTable}&page=${page}&limit=${limit}`
      );
      const data: PostgresApiResponse = await res.json();

      if (!res.ok) {
        setError(data.error || 'Failed to load database table.');
        setRows([]);
        return;
      }

      setRows(data.rows);
      setReadOnlyColumns(data.readOnlyColumns);
      setTotal(data.pagination.total);
    } catch (err) {
      console.error('Failed to fetch table:', err);
      setError('Network error while connecting to /api/dev/postgre.');
    } finally {
      setIsLoading(false);
    }
  }, [activeTable, page, limit]);

  /**
   * Synchronizes table rows whenever `activeTable` or `page` changes.
   */
  useEffect(() => {
    let ignore = false;

    async function loadTable() {
      try {
        const res = await fetch(
          `/api/dev/postgre?table=${activeTable}&page=${page}&limit=${limit}`
        );
        const data: PostgresApiResponse = await res.json();

        if (ignore) return;

        if (!res.ok) {
          setError(data.error || 'Failed to load database table.');
          setRows([]);
          return;
        }

        setRows(data.rows);
        setReadOnlyColumns(data.readOnlyColumns);
        setTotal(data.pagination.total);
      } catch (err) {
        if (!ignore) {
          console.error('Failed to fetch table:', err);
          setError('Network error while connecting to /api/dev/postgre.');
        }
      } finally {
        if (!ignore) {
          setIsLoading(false);
        }
      }
    }

    loadTable();

    return () => {
      ignore = true;
    };
  }, [activeTable, page, limit]);

  /**
   * Switches between allowed tables and resets pagination/filters.
   */
  const handleSelectTable = (tableName: TableName) => {
    if (tableName === activeTable) return;
    setIsLoading(true);
    setError(null);
    setEditingCell(null);
    setActiveTable(tableName);
    setPage(1);
    if (tableName !== 'messages') {
      setPublishedOnly(false);
    }
  };

  /**
   * Enters inline edit mode for any cell not listed in `readOnlyColumns`.
   */
  const startEditing = (rowId: number, column: string, currentValue: unknown) => {
    if (readOnlyColumns.includes(column)) return;
    setEditingCell({
      rowId,
      column,
      value: currentValue === null || currentValue === undefined ? '' : String(currentValue),
    });
  };

  /**
   * Submits a single-field update to PATCH /api/dev/postgre and updates local state.
   */
  const saveEdit = async () => {
    if (!editingCell || isSaving) return;
    setIsSaving(true);
    setError(null);

    try {
      const { rowId, column, value } = editingCell;
      let parsedValue: unknown = value;

      // Convert empty string to null for nullable columns (`postedAt`, `userId`)
      if (value.trim() === '' && (column === 'postedAt' || column === 'userId')) {
        parsedValue = null;
      } else if (column === 'userId') {
        const num = Number(value);
        if (!Number.isInteger(num) || num <= 0) {
          setError('userId must be a positive integer or empty.');
          setIsSaving(false);
          return;
        }
        parsedValue = num;
      }

      const res = await fetch('/api/dev/postgre', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          table: activeTable,
          id: rowId,
          updates: { [column]: parsedValue },
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setError(data.error || 'Failed to save cell edit.');
        return;
      }

      setRows((prev) =>
        prev.map((row) => (row.id === rowId ? (data.row as Record<string, unknown>) : row))
      );
      setEditingCell(null);
    } catch (err) {
      console.error('Failed to save cell:', err);
      setError('Network error while saving edit.');
    } finally {
      setIsSaving(false);
    }
  };

  const displayedRows =
    activeTable === 'messages' && publishedOnly
      ? rows.filter((row) => Boolean(row.postedAt))
      : rows;

  const DEFAULT_COLUMNS: Record<TableName, string[]> = {
  posts: [
    'id',
    'userId',
    'sourceMessageId',
    'target',
    'channelTitle',
    'channelChatId',
    'text',
    'imageUrl',
    'status',
    'telegramMessageId',
    'agentTrace',
    'scheduledFor',
    'publishedAt',
    'createdAt',
  ],
  messages: ['id', 'chatId', 'role', 'content', 'createdAt', 'postedAt'],
  chats: ['id', 'title', 'userId', 'createdAt'],
  users: ['id', 'name', 'telegramId', 'createdAt'],
};

const columns =
  rows.length > 0 ? Object.keys(rows[0]) : DEFAULT_COLUMNS[activeTable];


  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans">
      {/* Top Bar */}
      <header className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link
              href="/chat"
              className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800 transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Chat
            </Link>
            <span className="text-slate-300">|</span>
            <div className="flex items-center gap-2">
              <Database className="h-5 w-5 text-blue-600" />
              <h1 className="text-lg font-semibold tracking-tight text-slate-800">
                PostgreSQL Activity Inspector
              </h1>
              <span className="text-xs font-medium bg-amber-100 text-amber-800 px-2.5 py-0.5 rounded-full">
                DEV ONLY
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {activeTable === 'messages' && (
              <button
                type="button"
                onClick={() => setPublishedOnly((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                  publishedOnly
                    ? 'bg-emerald-600 text-white'
                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {publishedOnly ? 'Showing Published Only' : 'Published Only'}
              </button>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={handleRefresh}
              disabled={isLoading}
              className="gap-1.5 rounded-full"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-6 py-6 space-y-4">
        {/* Table Switcher Tabs */}
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div className="inline-flex rounded-full bg-slate-200/70 p-1">
            {TABLES.map((tableName) => {
              const isActive = tableName === activeTable;
              return (
                <button
                  key={tableName}
                  type="button"
                  onClick={() => handleSelectTable(tableName)}
                  className={`px-4 py-1.5 rounded-full text-sm font-medium capitalize transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tableName}
                </button>
              );
            })}
          </div>

          <div className="text-xs text-slate-500 flex items-center gap-4">
            <span className="inline-flex items-center gap-1">
              <Lock className="h-3.5 w-3.5 text-slate-400" />
              Read-only: {readOnlyColumns.join(', ')}
            </span>
            <span>Click any unlocked cell to edit inline</span>
          </div>
        </div>

        {/* Error Banner */}
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 flex items-center justify-between">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-red-500 hover:text-red-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        
        {/* Data Table */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-100/80 border-b border-slate-200 text-xs font-semibold text-slate-600 uppercase tracking-wider">
                  {columns.map((col) => {
                    const isLocked = readOnlyColumns.includes(col);
                    return (
                      <th key={col} className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{col}</span>
                          {isLocked ? (
                            <span title="Read-only column">
                                <Lock className="h-3 w-3 text-slate-400" />
                              </span>
                            ) : (
                              <span title="Editable column">
                                <Pencil className="h-3 w-3 text-blue-500/70" />
                              </span>
                          )}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100 text-sm">
                {isLoading ? (
                  <tr>
                    <td
                      colSpan={columns.length}
                      className="px-4 py-12 text-center text-slate-400"
                    >
                      Loading {activeTable} rows...
                    </td>
                  </tr>
                ) : displayedRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={columns.length}
                      className="px-4 py-12 text-center text-slate-400"
                    >
                      No rows found{publishedOnly ? ' with published status' : ''}.
                    </td>
                  </tr>
                ) : (
                  displayedRows.map((row) => {
                    const rowId = Number(row.id);
                    const isPublishedRow =
                      activeTable === 'messages' && Boolean(row.postedAt);

                    return (
                      <tr
                        key={rowId}
                        className={`transition-colors ${
                          isPublishedRow
                            ? 'bg-emerald-50/40 hover:bg-emerald-50/80'
                            : 'hover:bg-slate-50/80'
                        }`}
                      >
                        {columns.map((col) => {
                          const isLocked = readOnlyColumns.includes(col);
                          const isEditing =
                            editingCell?.rowId === rowId && editingCell?.column === col;
                          const cellVal = row[col];

                          return (
                            <td
                              key={col}
                              onClick={() => !isEditing && startEditing(rowId, col, cellVal)}
                              className={`px-4 py-3 align-top ${
                                isLocked
                                  ? 'text-slate-500 bg-slate-50/40 font-mono text-xs'
                                  : 'cursor-pointer hover:bg-blue-50/40'
                              } ${col === 'content' ? 'min-w-[320px] max-w-xl' : 'whitespace-nowrap'}`}
                            >
                              {isEditing ? (
                                <div
                                  className="flex items-start gap-1.5"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {col === 'content' ? (
                                    <textarea
                                      autoFocus
                                      rows={3}
                                      value={editingCell.value}
                                      onChange={(e) =>
                                        setEditingCell({ ...editingCell, value: e.target.value })
                                      }
                                      className="w-full rounded-lg border border-blue-400 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                    />
                                  ) : (
                                    <input
                                      autoFocus
                                      type="text"
                                      value={editingCell.value}
                                      onChange={(e) =>
                                        setEditingCell({ ...editingCell, value: e.target.value })
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') saveEdit();
                                        if (e.key === 'Escape') setEditingCell(null);
                                      }}
                                      className="w-full min-w-35 rounded-lg border border-blue-400 bg-white px-2.5 py-1 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                    />
                                  )}

                                  <button
                                    type="button"
                                    disabled={isSaving}
                                    onClick={saveEdit}
                                    className="p-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                                    title="Save"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isSaving}
                                    onClick={() => setEditingCell(null)}
                                    className="p-1.5 rounded-lg bg-slate-200 text-slate-700 hover:bg-slate-300"
                                    title="Cancel"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ) : col === 'postedAt' && cellVal ? (
                                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 bg-emerald-100/80 px-2.5 py-1 rounded-full">
                                  <CheckCircle2 className="h-3 w-3" />
                                  {String(cellVal)}
                                </span>
                              ) : cellVal === null || cellVal === undefined ? (
                                <span className="text-slate-300 italic text-xs">null</span>
                              ) : (
                                <div className="whitespace-pre-wrap wrap-break-words">
                                  {String(cellVal)}
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="bg-slate-50 border-t border-slate-200 px-4 py-3 flex items-center justify-between text-xs text-slate-600">
            <div>
              Showing <span className="font-medium">{displayedRows.length}</span> of{' '}
              <span className="font-medium">{total}</span> total rows in{' '}
              <span className="font-mono font-medium">{activeTable}</span>
            </div>

            <div className="flex items-center gap-2">
               <Button
                variant="outline"
                size="sm"
                disabled={page <= 1 || isLoading}
                onClick={() => {
                  setIsLoading(true);
                  setError(null);
                  setEditingCell(null);
                  setPage((p) => Math.max(1, p - 1));
                }}
                className="h-7 px-2.5 text-xs"
              >
                <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                Prev
              </Button>
              <span>
                Page {page} of {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages || isLoading}
                onClick={() => {
                  setIsLoading(true);
                  setError(null);
                  setEditingCell(null);
                  setPage((p) => p + 1);
                }}
                className="h-7 px-2.5 text-xs"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}