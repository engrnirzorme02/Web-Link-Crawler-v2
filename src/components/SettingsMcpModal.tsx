import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  KeyRound,
  Terminal,
  FlaskConical,
  ScrollText,
  Plus,
  Copy,
  Check,
  Eye,
  EyeOff,
  Trash2,
  Edit3,
  Download,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Play,
  RotateCw,
  Clock,
  Globe,
  Cpu,
  CheckCircle2,
  XCircle,
  PauseCircle,
  FolderInput,
  Sliders,
} from 'lucide-react';
import {
  ALL_MCP_SCOPE_IDS,
  hasCredentialScope,
  isCredentialExpired,
  MCP_SCOPE_CATALOG,
  MCP_SCOPE_PRESETS,
  type McpAuditLogEntry,
  type McpCredentialProfile,
  type McpEnvironmentType,
  type McpScopeId,
} from '../config/mcpScopes';
import { cn } from '../lib/utils';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { doc, setDoc, deleteDoc } from 'firebase/firestore';

export const MCP_LOCAL_STORAGE_KEY = 'wlc_mcp_credentials_v1';

interface CatalogTool {
  name: string;
  requiredScope: McpScopeId;
  description: string;
  inputSchema: Record<string, any>;
  exampleArgs: Record<string, any>;
}

interface AgentSessionItem {
  id: string;
  title: string;
  type: string;
  url?: string;
  resultsCount: number;
  results: string[];
  tags?: string[];
  notes?: string;
  aiSummary?: string;
  createdAt?: string;
  createdByCredential?: string;
}

interface SettingsMcpModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string | null;
  credentials: McpCredentialProfile[];
  onCredentialsChange: (next: McpCredentialProfile[]) => void;
  onImportAgentSession?: (session: AgentSessionItem) => Promise<void> | void;
  onForceSyncSessions?: () => Promise<void> | void;
}

type ModalSection = 'credentials' | 'connect' | 'sandbox' | 'logs';
type TransportTab = 'mcp-http' | 'mcp-stdio' | 'rest-cli';
type ExpiryPreset = 'never' | '7d' | '30d' | '90d' | 'custom';

const ENV_LABELS: Record<McpEnvironmentType, string> = {
  multi_env: 'Multi-Environment (All Transports)',
  cli_terminal: 'CLI & Terminal Agent (Gemini CLI / cURL)',
  ide_agent: 'IDE Agent (Cursor / Claude / Windsurf)',
  cloud_agent: 'Remote / Cloud AI Agent',
  custom_script: 'Custom Automation / CI Script',
};

const SCOPE_CATEGORIES = [
  'Crawling',
  'Filtering & Processing',
  'Content & Media',
  'Workspace Data',
] as const;

function computeExpiryIso(preset: ExpiryPreset, customDate: string): string | null {
  const now = Date.now();
  if (preset === 'never') return null;
  if (preset === '7d') return new Date(now + 7 * 86400_000).toISOString();
  if (preset === '30d') return new Date(now + 30 * 86400_000).toISOString();
  if (preset === '90d') return new Date(now + 90 * 86400_000).toISOString();
  if (preset === 'custom' && customDate) {
    const parsed = new Date(customDate);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function maskToken(token: string): string {
  if (token.length <= 16) return token;
  return `${token.slice(0, 12)}••••••••••••••••${token.slice(-6)}`;
}

export const SettingsMcpModal: React.FC<SettingsMcpModalProps> = ({
  isOpen,
  onClose,
  userId,
  credentials,
  onCredentialsChange,
  onImportAgentSession,
  onForceSyncSessions,
}) => {
  const [section, setSection] = useState<ModalSection>('credentials');
  const [statusNotice, setStatusNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Credential editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formEnv, setFormEnv] = useState<McpEnvironmentType>('multi_env');
  const [formAllowAll, setFormAllowAll] = useState(false);
  const [formScopes, setFormScopes] = useState<McpScopeId[]>(['processor:filter', 'extractor:clean']);
  const [formExpiryPreset, setFormExpiryPreset] = useState<ExpiryPreset>('never');
  const [formCustomExpiry, setFormCustomExpiry] = useState('');
  const [savingCred, setSavingCred] = useState(false);

  // List interaction state
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Connection hub state
  const [selectedCredId, setSelectedCredId] = useState<string>('');
  const [transportTab, setTransportTab] = useState<TransportTab>('mcp-http');
  const [baseUrl, setBaseUrl] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000'
  );

  // Sandbox & catalog state
  const [toolsCatalog, setToolsCatalog] = useState<CatalogTool[]>([]);
  const [sandboxTool, setSandboxTool] = useState<string>('process_urls');
  const [sandboxTransport, setSandboxTransport] = useState<'mcp-http' | 'rest-cli'>('mcp-http');
  const [sandboxArgsText, setSandboxArgsText] = useState<string>('');
  const [sandboxRunning, setSandboxRunning] = useState(false);
  const [sandboxOutput, setSandboxOutput] = useState<{
    httpStatus: number;
    ok: boolean;
    durationMs: number;
    mode: string;
    body: string;
  } | null>(null);

  // Logs & agent sessions state
  const [auditLogs, setAuditLogs] = useState<McpAuditLogEntry[]>([]);
  const [logCredFilter, setLogCredFilter] = useState<string>('all');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [agentSessions, setAgentSessions] = useState<AgentSessionItem[]>([]);
  const [importingSessionId, setImportingSessionId] = useState<string | null>(null);

  const flashNotice = useCallback((kind: 'success' | 'error', text: string) => {
    setStatusNotice({ kind, text });
    window.setTimeout(() => {
      setStatusNotice((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  }, []);

  const copyText = useCallback(
    async (key: string, value: string) => {
      try {
        await navigator.clipboard.writeText(value);
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      } catch {
        flashNotice('error', 'Clipboard copy failed in this browser context.');
      }
    },
    [flashNotice]
  );

  const persistToLocal = useCallback((list: McpCredentialProfile[]) => {
    try {
      localStorage.setItem(MCP_LOCAL_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const persistSingleToFirestore = useCallback(
    async (cred: McpCredentialProfile) => {
      if (!userId) return;
      try {
        await setDoc(doc(db, 'mcp_credentials', cred.id), {
          ...cred,
          userId,
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `mcp_credentials/${cred.id}`);
      }
    },
    [userId]
  );

  const removeSingleFromFirestore = useCallback(
    async (credId: string) => {
      if (!userId) return;
      try {
        await deleteDoc(doc(db, 'mcp_credentials', credId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `mcp_credentials/${credId}`);
      }
    },
    [userId]
  );

  const fetchServerData = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const [catRes, credRes, logRes, sessRes] = await Promise.all([
        fetch('/api/mcp/tools-catalog'),
        fetch('/api/mcp/credentials'),
        fetch('/api/mcp/audit-logs?limit=150'),
        fetch('/api/mcp/agent-sessions'),
      ]);

      if (catRes.ok) {
        const data = await catRes.json();
        if (Array.isArray(data.tools)) {
          setToolsCatalog(data.tools);
        }
      }
      if (credRes.ok) {
        const data = await credRes.json();
        if (Array.isArray(data.credentials)) {
          onCredentialsChange(data.credentials);
          persistToLocal(data.credentials);
        }
      }
      if (logRes.ok) {
        const data = await logRes.json();
        setAuditLogs(Array.isArray(data.logs) ? data.logs : []);
      }
      if (sessRes.ok) {
        const data = await sessRes.json();
        setAgentSessions(Array.isArray(data.sessions) ? data.sessions : []);
      }
    } catch {
      // non-fatal during background refresh
    } finally {
      setLoadingLogs(false);
    }
  }, [onCredentialsChange, persistToLocal]);

  useEffect(() => {
    if (!isOpen) return;
    fetchServerData();
  }, [isOpen, fetchServerData]);

  // Keep selectedCredId valid
  useEffect(() => {
    if (credentials.length === 0) {
      setSelectedCredId('');
      return;
    }
    if (!selectedCredId || !credentials.some((c) => c.id === selectedCredId)) {
      setSelectedCredId(credentials[0].id);
    }
  }, [credentials, selectedCredId]);

  // Populate sandbox example args when selected tool changes
  useEffect(() => {
    const found = toolsCatalog.find((t) => t.name === sandboxTool);
    if (found) {
      setSandboxArgsText(JSON.stringify(found.exampleArgs || {}, null, 2));
    }
  }, [sandboxTool, toolsCatalog]);

  const selectedCredential = useMemo(
    () => credentials.find((c) => c.id === selectedCredId) || credentials[0] || null,
    [credentials, selectedCredId]
  );

  const summaryStats = useMemo(() => {
    let active = 0;
    let totalCalls = 0;
    let blockedCalls = 0;
    for (const c of credentials) {
      if (c.enabled && !isCredentialExpired(c)) active++;
      totalCalls += c.totalCalls || 0;
      blockedCalls += c.blockedCalls || 0;
    }
    return { total: credentials.length, active, totalCalls, blockedCalls };
  }, [credentials]);

  const openCreateForm = () => {
    setEditingId(null);
    setFormName('');
    setFormDescription('');
    setFormEnv('multi_env');
    setFormAllowAll(false);
    setFormScopes(['processor:filter', 'extractor:clean']);
    setFormExpiryPreset('never');
    setFormCustomExpiry('');
    setEditorOpen(true);
  };

  const openEditForm = (cred: McpCredentialProfile) => {
    setEditingId(cred.id);
    setFormName(cred.name);
    setFormDescription(cred.description || '');
    setFormEnv(cred.environmentHint);
    setFormAllowAll(cred.allowAllScopes);
    setFormScopes(cred.allowAllScopes ? [...ALL_MCP_SCOPE_IDS] : [...cred.scopes]);
    if (!cred.expiresAt) {
      setFormExpiryPreset('never');
      setFormCustomExpiry('');
    } else {
      setFormExpiryPreset('custom');
      setFormCustomExpiry(cred.expiresAt.slice(0, 16));
    }
    setEditorOpen(true);
  };

  const applyPreset = (presetId: string) => {
    const preset = MCP_SCOPE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setFormAllowAll(preset.allowAllScopes);
    setFormScopes([...preset.scopes]);
  };

  const toggleScope = (scopeId: McpScopeId) => {
    if (formAllowAll) {
      setFormAllowAll(false);
      setFormScopes(ALL_MCP_SCOPE_IDS.filter((s) => s !== scopeId));
      return;
    }
    setFormScopes((prev) =>
      prev.includes(scopeId) ? prev.filter((s) => s !== scopeId) : [...prev, scopeId]
    );
  };

  const handleSaveCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      flashNotice('error', 'Please enter a descriptive name for this credential.');
      return;
    }
    if (!formAllowAll && formScopes.length === 0) {
      flashNotice('error', 'Select at least one permission scope or toggle All Permissions.');
      return;
    }

    setSavingCred(true);
    try {
      const expiresAt = computeExpiryIso(formExpiryPreset, formCustomExpiry);
      const payload = {
        name: formName.trim(),
        description: formDescription.trim(),
        environmentHint: formEnv,
        allowAllScopes: formAllowAll,
        scopes: formAllowAll ? ALL_MCP_SCOPE_IDS : formScopes,
        expiresAt,
        userId: userId || undefined,
      };

      const resp = await fetch(editingId ? `/api/mcp/credentials/${editingId}` : '/api/mcp/credentials', {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not save credential.');
      }

      const saved: McpCredentialProfile = data.credential;
      const nextList = editingId
        ? credentials.map((c) => (c.id === saved.id ? saved : c))
        : [saved, ...credentials];

      onCredentialsChange(nextList);
      persistToLocal(nextList);
      await persistSingleToFirestore(saved);
      setSelectedCredId(saved.id);
      setEditorOpen(false);
      setRevealedIds((prev) => new Set(prev).add(saved.id));
      flashNotice(
        'success',
        editingId
          ? `Updated scopes and settings for "${saved.name}".`
          : `Created scoped credential "${saved.name}". Copy its token or open Connection Hub.`
      );
    } catch (err: any) {
      flashNotice('error', err?.message || 'Failed to save credential.');
    } finally {
      setSavingCred(false);
    }
  };

  const handleToggleEnabled = async (cred: McpCredentialProfile) => {
    try {
      const resp = await fetch(`/api/mcp/credentials/${cred.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !cred.enabled }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Update failed');
      const updated: McpCredentialProfile = data.credential;
      const next = credentials.map((c) => (c.id === updated.id ? updated : c));
      onCredentialsChange(next);
      persistToLocal(next);
      await persistSingleToFirestore(updated);
      flashNotice('success', `"${updated.name}" is now ${updated.enabled ? 'Active' : 'Paused'}.`);
    } catch (err: any) {
      flashNotice('error', err?.message || 'Could not toggle credential.');
    }
  };

  const handleRotateToken = async (cred: McpCredentialProfile) => {
    try {
      const resp = await fetch(`/api/mcp/credentials/${cred.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rotateToken: true }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Rotation failed');
      const updated: McpCredentialProfile = data.credential;
      const next = credentials.map((c) => (c.id === updated.id ? updated : c));
      onCredentialsChange(next);
      persistToLocal(next);
      await persistSingleToFirestore(updated);
      setRevealedIds((prev) => new Set(prev).add(updated.id));
      flashNotice('success', `Rotated token for "${updated.name}". Update connected clients.`);
    } catch (err: any) {
      flashNotice('error', err?.message || 'Token rotation failed.');
    }
  };

  const handleDeleteCredential = async (credId: string) => {
    try {
      const resp = await fetch(`/api/mcp/credentials/${credId}`, { method: 'DELETE' });
      if (!resp.ok) throw new Error('Delete failed');
      const next = credentials.filter((c) => c.id !== credId);
      onCredentialsChange(next);
      persistToLocal(next);
      await removeSingleFromFirestore(credId);
      setConfirmDeleteId(null);
      flashNotice('success', 'Credential permanently revoked.');
    } catch (err: any) {
      flashNotice('error', err?.message || 'Failed to delete credential.');
    }
  };

  const handleClearAuditLogs = async () => {
    try {
      const resp = await fetch('/api/mcp/audit-logs', { method: 'DELETE' });
      if (resp.ok) {
        setAuditLogs([]);
        flashNotice('success', 'Audit logs cleared.');
      }
    } catch {
      flashNotice('error', 'Failed to clear logs.');
    }
  };

  const handleRunSandboxTest = async (mode: 'tool_call' | 'tools_list') => {
    if (!selectedCredential) {
      flashNotice('error', 'Create at least one credential first to run a live sandbox test.');
      return;
    }

    setSandboxRunning(true);
    setSandboxOutput(null);
    const started = performance.now();

    try {
      let resp: Response;
      if (mode === 'tools_list') {
        if (sandboxTransport === 'mcp-http') {
          resp = await fetch('/api/mcp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${selectedCredential.token}`,
              'x-mcp-transport': 'mcp-http',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: Date.now(),
              method: 'tools/list',
              params: {},
            }),
          });
        } else {
          resp = await fetch('/api/v1/agent/tools', {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${selectedCredential.token}`,
              'x-mcp-transport': 'rest-cli',
            },
          });
        }
      } else {
        let parsedArgs: Record<string, any> = {};
        try {
          parsedArgs = sandboxArgsText.trim() ? JSON.parse(sandboxArgsText) : {};
        } catch (parseErr: any) {
          throw new Error(`Invalid JSON arguments: ${parseErr.message}`);
        }

        if (sandboxTransport === 'mcp-http') {
          resp = await fetch('/api/mcp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${selectedCredential.token}`,
              'x-mcp-transport': 'mcp-http',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: Date.now(),
              method: 'tools/call',
              params: {
                name: sandboxTool,
                arguments: parsedArgs,
              },
            }),
          });
        } else {
          resp = await fetch('/api/v1/agent/execute', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${selectedCredential.token}`,
              'x-mcp-transport': 'rest-cli',
            },
            body: JSON.stringify({
              tool: sandboxTool,
              arguments: parsedArgs,
            }),
          });
        }
      }

      const rawText = await resp.text();
      let formatted = rawText;
      try {
        formatted = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        // leave plain
      }

      setSandboxOutput({
        httpStatus: resp.status,
        ok: resp.ok,
        durationMs: Math.round(performance.now() - started),
        mode: mode === 'tools_list' ? `${sandboxTransport} · tools/list` : `${sandboxTransport} · ${sandboxTool}`,
        body: formatted,
      });

      // Refresh credential counters & audit logs
      fetchServerData();
    } catch (err: any) {
      setSandboxOutput({
        httpStatus: 0,
        ok: false,
        durationMs: Math.round(performance.now() - started),
        mode: 'validation_error',
        body: err?.message || 'Request error',
      });
    } finally {
      setSandboxRunning(false);
    }
  };

  // Generated Multi-Environment Connection Snippets
  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const mcpEndpoint = `${cleanBaseUrl}/api/mcp`;
  const restExecuteEndpoint = `${cleanBaseUrl}/api/v1/agent/execute`;
  const restToolsEndpoint = `${cleanBaseUrl}/api/v1/agent/tools`;

  const mcpHttpConfigJson = useMemo(() => {
    const token = selectedCredential?.token || 'wlc_mcp_YOUR_TOKEN';
    const slug = (selectedCredential?.name || 'web-link-crawler')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'web-link-crawler';
    return JSON.stringify(
      {
        mcpServers: {
          [`wlc-${slug}`]: {
            url: mcpEndpoint,
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        },
      },
      null,
      2
    );
  }, [selectedCredential, mcpEndpoint]);

  const stdioBridgeConfigJson = useMemo(() => {
    const token = selectedCredential?.token || 'wlc_mcp_YOUR_TOKEN';
    const slug = (selectedCredential?.name || 'web-link-crawler')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'web-link-crawler';
    return JSON.stringify(
      {
        mcpServers: {
          [`wlc-${slug}`]: {
            command: 'node',
            args: ['/path/to/mcp-bridge.mjs'],
            env: {
              WLC_MCP_URL: mcpEndpoint,
              WLC_MCP_TOKEN: token,
            },
          },
        },
      },
      null,
      2
    );
  }, [selectedCredential, mcpEndpoint]);

  const permittedToolsForSelected = useMemo(() => {
    if (!selectedCredential) return [];
    return toolsCatalog.filter((t) => hasCredentialScope(selectedCredential, t.requiredScope));
  }, [selectedCredential, toolsCatalog]);

  const dynamicCurlExample = useMemo(() => {
    const token = selectedCredential?.token || 'wlc_mcp_YOUR_TOKEN';
    const sampleTool = permittedToolsForSelected[0] || toolsCatalog[0];
    const toolName = sampleTool?.name || 'process_urls';
    const sampleArgs = sampleTool?.exampleArgs || {
      urls: ['https://example.com/docs?utm_source=x', 'https://example.com/docs?utm_source=x'],
      operation: 'polish',
    };
    const body = JSON.stringify({ tool: toolName, arguments: sampleArgs }, null, 2);
    return `curl -sS -X POST "${restExecuteEndpoint}" \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '${body.replace(/'/g, "'\\''")}'`;
  }, [selectedCredential, permittedToolsForSelected, toolsCatalog, restExecuteEndpoint]);

  const discoveryCurlExample = useMemo(() => {
    const token = selectedCredential?.token || 'wlc_mcp_YOUR_TOKEN';
    return `curl -sS "${restToolsEndpoint}" \\\n  -H "Authorization: Bearer ${token}"`;
  }, [selectedCredential, restToolsEndpoint]);

  const filteredLogs = useMemo(() => {
    if (logCredFilter === 'all') return auditLogs;
    return auditLogs.filter((l) => l.credentialId === logCredFilter);
  }, [auditLogs, logCredFilter]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-2 sm:p-4">
      <div
        className="w-full max-w-6xl h-[92vh] sm:h-[88vh] bg-white dark:bg-[#171B18] border border-zinc-200 dark:border-zinc-800 rounded-xl shadow-2xl flex flex-col overflow-hidden text-zinc-900 dark:text-zinc-100"
        role="dialog"
        aria-modal="true"
        aria-label="Settings & Scoped MCP Control Center"
      >
        {/* Top Modal Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#1C211D] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#287653]/12 dark:bg-[#75B992]/15 border border-[#287653]/25 flex items-center justify-center text-[#287653] dark:text-[#75B992] shrink-0">
              <Sliders className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight truncate">
                Settings · Scoped MCP & Agent Control Center
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                Generate isolated credentials with granular tool permissions for MCP HTTP, Stdio Bridge, and REST CLI agents
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors shrink-0"
            aria-label="Close Settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Transient inline feedback banner */}
        {statusNotice && (
          <div
            className={cn(
              'px-4 sm:px-6 py-2 text-xs font-medium flex items-center justify-between border-b shrink-0',
              statusNotice.kind === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900'
                : 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 border-red-200 dark:border-red-900'
            )}
          >
            <span className="flex items-center gap-2">
              {statusNotice.kind === 'success' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <XCircle className="w-3.5 h-3.5 shrink-0" />
              )}
              {statusNotice.text}
            </span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="opacity-70 hover:opacity-100"
              aria-label="Dismiss message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body: Left Rail Navigation + Right Main Console */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
          {/* Navigation Rail */}
          <aside className="md:w-56 border-b md:border-b-0 md:border-r border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-[#141815] shrink-0 flex md:flex-col justify-between">
            <nav className="flex md:flex-col overflow-x-auto md:overflow-visible p-2 gap-1">
              {[
                { id: 'credentials' as const, label: 'Credentials & Scopes', icon: KeyRound, count: credentials.length },
                { id: 'connect' as const, label: 'Connection Hub', icon: Terminal, count: null },
                { id: 'sandbox' as const, label: 'Live Scope Sandbox', icon: FlaskConical, count: null },
                { id: 'logs' as const, label: 'Audit Logs & Sessions', icon: ScrollText, count: auditLogs.length },
              ].map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={cn(
                      'flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors text-left',
                      active
                        ? 'bg-[#287653] text-white'
                        : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 hover:text-zinc-900 dark:hover:text-zinc-100'
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      {item.label}
                    </span>
                    {item.count !== null && (
                      <span
                        className={cn(
                          'font-mono tabular-nums text-[10px]',
                          active ? 'text-white/85' : 'text-zinc-400 dark:text-zinc-500'
                        )}
                      >
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Compact System Footnote on Desktop Rail */}
            <div className="hidden md:block p-3 border-t border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-500 dark:text-zinc-400 space-y-1.5">
              <div className="font-medium text-zinc-700 dark:text-zinc-300">Protocol Summary</div>
              <div className="font-mono text-[10px] space-y-0.5 text-zinc-500 dark:text-zinc-400">
                <div>MCP: JSON-RPC 2.0</div>
                <div>Scopes: {ALL_MCP_SCOPE_IDS.length} granular</div>
                <div>Tools: {toolsCatalog.length || 14} executable</div>
              </div>
              <div className="pt-1 text-[10px] leading-relaxed">
                {userId
                  ? 'Synced across Cloud Firestore & Server Engine.'
                  : 'Local + Server Engine mode. Sign in to sync across devices.'}
              </div>
            </div>
          </aside>

          {/* Main Workspace Area */}
          <main className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 custom-scrollbar">
            {/* ==================== SECTION 1: CREDENTIALS & SCOPES ==================== */}
            {section === 'credentials' && (
              <>
                {/* Top KPI Strip & Action */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-zinc-200 dark:border-zinc-800">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
                    <span>
                      Credentials:{' '}
                      <strong className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                        {summaryStats.total}
                      </strong>
                    </span>
                    <span>
                      Active:{' '}
                      <strong className="font-mono tabular-nums text-[#287653] dark:text-[#75B992]">
                        {summaryStats.active}
                      </strong>
                    </span>
                    <span>
                      Allowed Calls:{' '}
                      <strong className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                        {summaryStats.totalCalls}
                      </strong>
                    </span>
                    <span>
                      Blocked:{' '}
                      <strong className="font-mono tabular-nums text-amber-600 dark:text-amber-400">
                        {summaryStats.blockedCalls}
                      </strong>
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={fetchServerData}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                    >
                      <RefreshCw className={cn('w-3.5 h-3.5', loadingLogs && 'animate-spin')} />
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={openCreateForm}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#287653] hover:bg-[#226446] text-white text-xs font-medium transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      New Scoped Credential
                    </button>
                  </div>
                </div>

                {/* Create / Edit Form */}
                {editorOpen && (
                  <form
                    onSubmit={handleSaveCredential}
                    className="border border-zinc-200 dark:border-zinc-800 rounded-xl bg-zinc-50/60 dark:bg-[#1B201C] p-4 sm:p-5 space-y-4"
                  >
                    <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
                      <div>
                        <h3 className="text-sm font-semibold">
                          {editingId ? 'Edit Credential Scopes & Controls' : 'Generate New Scoped MCP Credential'}
                        </h3>
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          Each credential has its own isolated Bearer token and strict server-enforced permission boundary.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditorOpen(false)}
                        className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                      >
                        Cancel
                      </button>
                    </div>

                    {/* Metadata inputs */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium mb-1">Credential Name *</label>
                        <input
                          type="text"
                          value={formName}
                          onChange={(e) => setFormName(e.target.value)}
                          placeholder="e.g. Terminal Filter CLI or Cursor Research Agent"
                          className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:border-[#287653]"
                          required
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium mb-1">Target Environment Profile</label>
                        <select
                          value={formEnv}
                          onChange={(e) => setFormEnv(e.target.value as McpEnvironmentType)}
                          className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:border-[#287653]"
                        >
                          {Object.entries(ENV_LABELS).map(([k, label]) => (
                            <option key={k} value={k}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium mb-1">Description / Notes (Optional)</label>
                        <input
                          type="text"
                          value={formDescription}
                          onChange={(e) => setFormDescription(e.target.value)}
                          placeholder="Where this credential is deployed and what agent uses it..."
                          className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:border-[#287653]"
                        />
                      </div>
                    </div>

                    {/* Quick Presets + Master All Permissions Switch */}
                    <div className="space-y-3 pt-1">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold">Permission Scopes</div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            Toggle All Permissions or manually select exact capabilities for this credential.
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {MCP_SCOPE_PRESETS.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => applyPreset(preset.id)}
                              className="px-2 py-1 text-[11px] font-medium rounded-md border border-zinc-300 dark:border-zinc-700 hover:border-[#287653] hover:text-[#287653] dark:hover:text-[#75B992] transition-colors"
                              title={preset.description}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Master All-Permissions Toggle */}
                      <label className="flex items-start gap-3 p-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={formAllowAll}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setFormAllowAll(checked);
                            if (checked) setFormScopes([...ALL_MCP_SCOPE_IDS]);
                          }}
                          className="mt-0.5 accent-[#287653]"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold flex items-center gap-2">
                            <span>Grant All Permissions (*)</span>
                            <span className="font-mono text-[10px] text-[#287653] dark:text-[#75B992]">
                              ALL {ALL_MCP_SCOPE_IDS.length} SCOPES
                            </span>
                          </div>
                          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                            Allows the connected agent to invoke every crawler, filter, extractor, media analyzer, and workspace session tool.
                          </p>
                        </div>
                      </label>

                      {/* Grouped Granular Scope Checkboxes */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {SCOPE_CATEGORIES.map((category) => {
                          const items = MCP_SCOPE_CATALOG.filter((s) => s.category === category);
                          return (
                            <div
                              key={category}
                              className="border border-zinc-200 dark:border-zinc-800 rounded-lg bg-white dark:bg-zinc-900/70 p-3 space-y-2.5"
                            >
                              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                                {category}
                              </div>
                              <div className="space-y-2">
                                {items.map((scope) => {
                                  const checked = formAllowAll || formScopes.includes(scope.id);
                                  return (
                                    <label
                                      key={scope.id}
                                      className="flex items-start gap-2.5 cursor-pointer select-none group"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggleScope(scope.id)}
                                        className="mt-0.5 accent-[#287653]"
                                      />
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center flex-wrap gap-x-2">
                                          <span className="text-xs font-medium group-hover:text-[#287653] dark:group-hover:text-[#75B992]">
                                            {scope.label}
                                          </span>
                                          <code className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                                            {scope.id}
                                          </code>
                                        </div>
                                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5">
                                          {scope.description}
                                        </p>
                                        <div className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 mt-0.5">
                                          Tools: {scope.tools.join(', ')}
                                        </div>
                                      </div>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Expiration Control */}
                    <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium">Credential Expiration</label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              ['never', 'Never'],
                              ['7d', '7 Days'],
                              ['30d', '30 Days'],
                              ['90d', '90 Days'],
                              ['custom', 'Custom Date'],
                            ] as Array<[ExpiryPreset, string]>
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => setFormExpiryPreset(val)}
                              className={cn(
                                'px-2.5 py-1 rounded-md text-xs border transition-colors',
                                formExpiryPreset === val
                                  ? 'bg-[#287653] text-white border-[#287653]'
                                  : 'border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                              )}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {formExpiryPreset === 'custom' && (
                          <input
                            type="datetime-local"
                            value={formCustomExpiry}
                            onChange={(e) => setFormCustomExpiry(e.target.value)}
                            className="mt-1.5 px-2.5 py-1.5 text-xs font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                          />
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditorOpen(false)}
                          className="px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingCred}
                          className="px-4 py-2 rounded-lg bg-[#287653] hover:bg-[#226446] text-white text-xs font-semibold disabled:opacity-50"
                        >
                          {savingCred
                            ? 'Saving...'
                            : editingId
                              ? 'Save Changes'
                              : 'Generate Scoped Token'}
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                {/* Credentials List */}
                {credentials.length === 0 ? (
                  <div className="border border-dashed border-zinc-300 dark:border-zinc-700 rounded-xl p-8 text-center space-y-3">
                    <KeyRound className="w-7 h-7 mx-auto text-zinc-400" />
                    <div className="text-sm font-medium">No MCP credentials generated yet</div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                      Create separate credentials for each platform or agent — for example, a restricted CLI token with only{' '}
                      <code className="font-mono">processor:filter</code> and a full-access IDE token for Cursor or Claude.
                    </p>
                    <button
                      type="button"
                      onClick={openCreateForm}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#287653] hover:bg-[#226446] text-white text-xs font-medium"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Create First Scoped Credential
                    </button>
                  </div>
                ) : (
                  <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl divide-y divide-zinc-200 dark:divide-zinc-800 overflow-hidden">
                    {credentials.map((cred) => {
                      const expired = isCredentialExpired(cred);
                      const revealed = revealedIds.has(cred.id);
                      const statusLabel = expired ? 'Expired' : cred.enabled ? 'Active' : 'Paused';

                      return (
                        <div
                          key={cred.id}
                          className="p-4 bg-white dark:bg-[#171B18] hover:bg-zinc-50/70 dark:hover:bg-[#1C211D] transition-colors space-y-3"
                        >
                          {/* Row 1: Identity, status, metrics, primary controls */}
                          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                <span className="text-sm font-semibold truncate">{cred.name}</span>
                                <span
                                  className={cn(
                                    'inline-flex items-center gap-1 text-[11px] font-medium',
                                    expired
                                      ? 'text-red-600 dark:text-red-400'
                                      : cred.enabled
                                        ? 'text-[#287653] dark:text-[#75B992]'
                                        : 'text-amber-600 dark:text-amber-400'
                                  )}
                                >
                                  {expired ? (
                                    <ShieldAlert className="w-3 h-3" />
                                  ) : cred.enabled ? (
                                    <ShieldCheck className="w-3 h-3" />
                                  ) : (
                                    <PauseCircle className="w-3 h-3" />
                                  )}
                                  {statusLabel}
                                </span>
                                <span className="text-[11px] text-zinc-400">·</span>
                                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {ENV_LABELS[cred.environmentHint] || cred.environmentHint}
                                </span>
                              </div>

                              {cred.description && (
                                <p className="text-xs text-zinc-500 dark:text-zinc-400">{cred.description}</p>
                              )}

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
                                <span>
                                  Scopes:{' '}
                                  <strong className="text-zinc-800 dark:text-zinc-200">
                                    {cred.allowAllScopes
                                      ? `ALL (${ALL_MCP_SCOPE_IDS.length})`
                                      : `${cred.scopes.length}/${ALL_MCP_SCOPE_IDS.length}`}
                                  </strong>
                                </span>
                                <span>·</span>
                                <span>Expires: {formatShortDate(cred.expiresAt)}</span>
                                <span>·</span>
                                <span>Calls: {cred.totalCalls || 0}</span>
                                <span>·</span>
                                <span>Blocked: {cred.blockedCalls || 0}</span>
                                {cred.lastUsedAt && (
                                  <>
                                    <span>·</span>
                                    <span>Last used: {formatTime(cred.lastUsedAt)}</span>
                                  </>
                                )}
                              </div>
                            </div>

                            {/* Action Toolbar */}
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleEnabled(cred)}
                                className={cn(
                                  'px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                                  cred.enabled
                                    ? 'border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                    : 'border-[#287653] text-[#287653] dark:text-[#75B992] hover:bg-[#287653]/10'
                                )}
                              >
                                {cred.enabled ? 'Pause' : 'Activate'}
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedCredId(cred.id);
                                  setSection('connect');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#287653]/10 text-[#287653] dark:text-[#75B992] hover:bg-[#287653]/20 transition-colors"
                              >
                                <Terminal className="w-3.5 h-3.5" />
                                Connect
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedCredId(cred.id);
                                  setSection('sandbox');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                              >
                                <FlaskConical className="w-3.5 h-3.5" />
                                Test
                              </button>

                              <button
                                type="button"
                                onClick={() => openEditForm(cred)}
                                className="p-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                title="Edit scopes & expiration"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>

                              {confirmDeleteId === cred.id ? (
                                <div className="inline-flex items-center gap-1 border border-red-300 dark:border-red-800 rounded-lg px-2 py-1 bg-red-50 dark:bg-red-950/40">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteCredential(cred.id)}
                                    className="text-[11px] font-semibold text-red-700 dark:text-red-300"
                                  >
                                    Confirm Revoke
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="text-[11px] text-zinc-500 ml-1"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(cred.id)}
                                  className="p-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800"
                                  title="Revoke credential"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Row 2: Token bar + Granted scope list */}
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800/80">
                            <div className="flex items-center gap-1.5 min-w-0 font-mono text-[11px]">
                              <code className="px-2 py-1 rounded bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 truncate max-w-[260px] sm:max-w-[360px]">
                                {revealed ? cred.token : maskToken(cred.token)}
                              </code>
                              <button
                                type="button"
                                onClick={() =>
                                  setRevealedIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(cred.id)) next.delete(cred.id);
                                    else next.add(cred.id);
                                    return next;
                                  })
                                }
                                className="p-1.5 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500"
                                title={revealed ? 'Hide token' : 'Reveal token'}
                              >
                                {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => copyText(`tok-${cred.id}`, cred.token)}
                                className="p-1.5 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500"
                                title="Copy Bearer token"
                              >
                                {copiedKey === `tok-${cred.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-[#287653]" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRotateToken(cred)}
                                className="p-1.5 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500"
                                title="Rotate token (invalidates old token immediately)"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                              {cred.allowAllScopes ? '* (all scopes)' : cred.scopes.join(' · ')}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {/* ==================== SECTION 2: MULTI-ENV CONNECTION HUB ==================== */}
            {section === 'connect' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pb-4 border-b border-zinc-200 dark:border-zinc-800">
                  <div>
                    <label className="block text-xs font-medium mb-1">Active Credential Profile</label>
                    <select
                      value={selectedCredId}
                      onChange={(e) => setSelectedCredId(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    >
                      {credentials.length === 0 ? (
                        <option value="">No credentials created yet</option>
                      ) : (
                        credentials.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.allowAllScopes ? 'ALL *' : `${c.scopes.length} scopes`})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium mb-1">
                      Application Base URL (Edit if using Deployed Cloud Run URL)
                    </label>
                    <input
                      type="text"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    />
                  </div>
                </div>

                {/* Environment Notice */}
                <div className="text-xs text-zinc-600 dark:text-zinc-400 bg-zinc-50 dark:bg-[#1C211D] border border-zinc-200 dark:border-zinc-800 rounded-lg px-3.5 py-2.5 flex items-start gap-2.5">
                  <Globe className="w-4 h-4 text-[#287653] dark:text-[#75B992] shrink-0 mt-0.5" />
                  <div className="leading-relaxed">
                    <strong className="text-zinc-900 dark:text-zinc-100">Multi-Environment Reachability:</strong>{' '}
                    Inside AI Studio preview, URLs require your browser session cookie. For external CLI terminals, Cursor, Claude Desktop, or cloud agents, deploy this app to Google Cloud Run (one click in AI Studio) and paste that public URL above — all three transport modes below will immediately work remotely.
                  </div>
                </div>

                {/* 3 Transport Mode Tabs */}
                <div className="flex flex-wrap items-center gap-1 border-b border-zinc-200 dark:border-zinc-800 pb-2">
                  {(
                    [
                      ['mcp-http', '1. Direct MCP HTTP (JSON-RPC 2.0)'],
                      ['mcp-stdio', '2. Local Stdio Bridge (mcp-bridge.mjs)'],
                      ['rest-cli', '3. REST & cURL CLI API'],
                    ] as Array<[TransportTab, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTransportTab(id)}
                      className={cn(
                        'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                        transportTab === id
                          ? 'bg-[#287653] text-white'
                          : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* Transport 1: Direct MCP HTTP */}
                {transportTab === 'mcp-http' && (
                  <div className="space-y-3">
                    <div className="text-xs text-zinc-600 dark:text-zinc-400">
                      Best for remote-capable MCP hosts (Cursor, Windsurf, Gemini CLI HTTP MCP, LangChain/CrewAI MCP clients). Endpoint:{' '}
                      <code className="font-mono text-zinc-900 dark:text-zinc-100">{mcpEndpoint}</code>
                    </div>
                    <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                      <div className="flex items-center justify-between px-3.5 py-2 bg-zinc-50 dark:bg-[#1C211D] border-b border-zinc-200 dark:border-zinc-800">
                        <span className="text-xs font-mono text-zinc-500">mcp.json (Streamable HTTP / JSON-RPC)</span>
                        <button
                          type="button"
                          onClick={() => copyText('mcp-http-cfg', mcpHttpConfigJson)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#287653] dark:text-[#75B992]"
                        >
                          {copiedKey === 'mcp-http-cfg' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === 'mcp-http-cfg' ? 'Copied' : 'Copy JSON'}
                        </button>
                      </div>
                      <pre className="p-3.5 text-xs font-mono overflow-x-auto bg-zinc-950 text-zinc-100 leading-relaxed">
                        {mcpHttpConfigJson}
                      </pre>
                    </div>
                  </div>
                )}

                {/* Transport 2: Local Stdio Bridge */}
                {transportTab === 'mcp-stdio' && (
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400">
                      <span>
                        Best for environments that ONLY support local <code className="font-mono">stdio</code> MCP servers (Claude Desktop, local terminals). Zero npm dependencies — requires Node.js 18+.
                      </span>
                      <a
                        href={`/api/mcp/bridge-script?url=${encodeURIComponent(mcpEndpoint)}`}
                        download="mcp-bridge.mjs"
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#287653] hover:bg-[#226446] text-white text-xs font-medium shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download mcp-bridge.mjs
                      </a>
                    </div>

                    <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                      <div className="flex items-center justify-between px-3.5 py-2 bg-zinc-50 dark:bg-[#1C211D] border-b border-zinc-200 dark:border-zinc-800">
                        <span className="text-xs font-mono text-zinc-500">claude_desktop_config.json / mcp.json (Stdio)</span>
                        <button
                          type="button"
                          onClick={() => copyText('mcp-stdio-cfg', stdioBridgeConfigJson)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#287653] dark:text-[#75B992]"
                        >
                          {copiedKey === 'mcp-stdio-cfg' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === 'mcp-stdio-cfg' ? 'Copied' : 'Copy JSON'}
                        </button>
                      </div>
                      <pre className="p-3.5 text-xs font-mono overflow-x-auto bg-zinc-950 text-zinc-100 leading-relaxed">
                        {stdioBridgeConfigJson}
                      </pre>
                    </div>
                  </div>
                )}

                {/* Transport 3: REST & cURL CLI */}
                {transportTab === 'rest-cli' && (
                  <div className="space-y-3">
                    <div className="text-xs text-zinc-600 dark:text-zinc-400">
                      Best for Bash scripts, Python agents, GitHub Actions, or CLI shells where MCP is not installed. Automatically enforces the exact same credential scopes.
                    </div>

                    <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                      <div className="flex items-center justify-between px-3.5 py-2 bg-zinc-50 dark:bg-[#1C211D] border-b border-zinc-200 dark:border-zinc-800">
                        <span className="text-xs font-mono text-zinc-500">
                          Execute Permitted Tool (POST /api/v1/agent/execute)
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText('rest-exec-curl', dynamicCurlExample)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#287653] dark:text-[#75B992]"
                        >
                          {copiedKey === 'rest-exec-curl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === 'rest-exec-curl' ? 'Copied' : 'Copy cURL'}
                        </button>
                      </div>
                      <pre className="p-3.5 text-xs font-mono overflow-x-auto bg-zinc-950 text-zinc-100 leading-relaxed">
                        {dynamicCurlExample}
                      </pre>
                    </div>

                    <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                      <div className="flex items-center justify-between px-3.5 py-2 bg-zinc-50 dark:bg-[#1C211D] border-b border-zinc-200 dark:border-zinc-800">
                        <span className="text-xs font-mono text-zinc-500">
                          List Permitted Tools (GET /api/v1/agent/tools)
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText('rest-list-curl', discoveryCurlExample)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#287653] dark:text-[#75B992]"
                        >
                          {copiedKey === 'rest-list-curl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === 'rest-list-curl' ? 'Copied' : 'Copy cURL'}
                        </button>
                      </div>
                      <pre className="p-3.5 text-xs font-mono overflow-x-auto bg-zinc-950 text-zinc-100 leading-relaxed">
                        {discoveryCurlExample}
                      </pre>
                    </div>
                  </div>
                )}

                {/* Effective Tools Exposed to Selected Credential */}
                {selectedCredential && (
                  <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5 space-y-2">
                    <div className="text-xs font-semibold flex items-center justify-between">
                      <span>Tools Exposed to "{selectedCredential.name}"</span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {permittedToolsForSelected.length} / {toolsCatalog.length} tools
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {permittedToolsForSelected.map((t) => (
                        <div
                          key={t.name}
                          className="px-2.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50"
                        >
                          <div className="font-mono text-xs font-medium text-[#287653] dark:text-[#75B992]">
                            {t.name}
                          </div>
                          <div className="text-[10px] font-mono text-zinc-500">{t.requiredScope}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ==================== SECTION 3: LIVE SCOPE SANDBOX ==================== */}
            {section === 'sandbox' && (
              <div className="space-y-4">
                <div className="text-xs text-zinc-600 dark:text-zinc-400">
                  Test your credential boundaries in real time against the live server. Try executing both an{' '}
                  <strong className="text-zinc-900 dark:text-zinc-100">allowed tool</strong> and a{' '}
                  <strong className="text-zinc-900 dark:text-zinc-100">blocked tool</strong> to verify strict scope enforcement and live audit logging.
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">Test As Credential</label>
                    <select
                      value={selectedCredId}
                      onChange={(e) => setSelectedCredId(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    >
                      {credentials.length === 0 ? (
                        <option value="">Create a credential first</option>
                      ) : (
                        credentials.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.enabled ? 'Active' : 'Paused'})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium mb-1">Tool To Invoke</label>
                    <select
                      value={sandboxTool}
                      onChange={(e) => setSandboxTool(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    >
                      {toolsCatalog.map((t) => {
                        const permitted = selectedCredential
                          ? hasCredentialScope(selectedCredential, t.requiredScope)
                          : false;
                        return (
                          <option key={t.name} value={t.name}>
                            {t.name} [{t.requiredScope}] {selectedCredential ? (permitted ? '— Allowed' : '— Denied') : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium mb-1">Transport Endpoint</label>
                    <select
                      value={sandboxTransport}
                      onChange={(e) => setSandboxTransport(e.target.value as 'mcp-http' | 'rest-cli')}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    >
                      <option value="mcp-http">MCP JSON-RPC (POST /api/mcp)</option>
                      <option value="rest-cli">Headless REST CLI (POST /api/v1/agent/execute)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">Tool Arguments (JSON)</label>
                  <textarea
                    rows={6}
                    value={sandboxArgsText}
                    onChange={(e) => setSandboxArgsText(e.target.value)}
                    className="w-full p-3 font-mono text-xs rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 focus:outline-none focus:border-[#287653]"
                    spellCheck={false}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={sandboxRunning || !selectedCredential}
                    onClick={() => handleRunSandboxTest('tool_call')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#287653] hover:bg-[#226446] text-white text-xs font-semibold disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {sandboxRunning ? 'Executing...' : 'Run Scoped Tool Call'}
                  </button>
                  <button
                    type="button"
                    disabled={sandboxRunning || !selectedCredential}
                    onClick={() => handleRunSandboxTest('tools_list')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Cpu className="w-3.5 h-3.5" />
                    Inspect Filtered tools/list
                  </button>
                </div>

                {sandboxOutput && (
                  <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-zinc-50 dark:bg-[#1C211D] border-b border-zinc-200 dark:border-zinc-800 text-xs font-mono">
                      <span className="flex items-center gap-2">
                        <span
                          className={cn(
                            'font-semibold',
                            sandboxOutput.ok
                              ? 'text-[#287653] dark:text-[#75B992]'
                              : 'text-red-600 dark:text-red-400'
                          )}
                        >
                          HTTP {sandboxOutput.httpStatus || 'ERR'} · {sandboxOutput.ok ? 'ALLOWED' : 'BLOCKED / ERROR'}
                        </span>
                        <span className="text-zinc-400">·</span>
                        <span className="text-zinc-500">{sandboxOutput.mode}</span>
                      </span>
                      <span className="text-zinc-500 tabular-nums">{sandboxOutput.durationMs}ms</span>
                    </div>
                    <pre className="p-3.5 text-xs font-mono overflow-x-auto max-h-80 bg-zinc-950 text-zinc-100 leading-relaxed">
                      {sandboxOutput.body}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* ==================== SECTION 4: AUDIT LOGS & AGENT SESSIONS ==================== */}
            {section === 'logs' && (
              <div className="space-y-5">
                {/* External Agent Sessions */}
                <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-zinc-50 dark:bg-[#1C211D] border-b border-zinc-200 dark:border-zinc-800">
                    <div>
                      <div className="text-xs font-semibold">Agent-Created Sessions (sessions:write)</div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Results saved by external MCP/CLI agents via <code className="font-mono">save_session</code>.
                      </div>
                    </div>
                    {onForceSyncSessions && (
                      <button
                        type="button"
                        onClick={async () => {
                          await onForceSyncSessions();
                          flashNotice('success', 'Workspace sessions synced to MCP server for sessions:read.');
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Sync Workspace to MCP
                      </button>
                    )}
                  </div>

                  {agentSessions.length === 0 ? (
                    <div className="p-4 text-xs text-zinc-500 dark:text-zinc-400">
                      No external agent sessions saved yet. Grant <code className="font-mono">sessions:write</code> to allow agents to push filtered results directly here.
                    </div>
                  ) : (
                    <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                      {agentSessions.map((sess) => (
                        <div key={sess.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="font-medium truncate">{sess.title}</div>
                            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                              {sess.resultsCount} items · type: {sess.type}
                              {sess.createdByCredential ? ` · by ${sess.createdByCredential}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {onImportAgentSession && (
                              <button
                                type="button"
                                disabled={importingSessionId === sess.id}
                                onClick={async () => {
                                  setImportingSessionId(sess.id);
                                  try {
                                    await onImportAgentSession(sess);
                                    flashNotice('success', `Imported "${sess.title}" into workspace sessions.`);
                                  } catch (err: any) {
                                    flashNotice('error', err?.message || 'Import failed.');
                                  } finally {
                                    setImportingSessionId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#287653] text-white text-[11px] font-medium hover:bg-[#226446] disabled:opacity-50"
                              >
                                <FolderInput className="w-3 h-3" />
                                Import
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                await fetch(`/api/mcp/agent-sessions/${sess.id}`, { method: 'DELETE' });
                                setAgentSessions((prev) => prev.filter((s) => s.id !== sess.id));
                              }}
                              className="p-1 text-zinc-400 hover:text-red-600"
                              title="Remove"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Live Execution & Scope Enforcement Audit Table */}
                <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-zinc-50 dark:bg-[#1C211D] border-b border-zinc-200 dark:border-zinc-800">
                    <div className="flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-zinc-500" />
                      <span className="text-xs font-semibold">Live Execution & Security Audit Log</span>
                      <span className="text-[11px] font-mono text-zinc-500">({filteredLogs.length})</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <select
                        value={logCredFilter}
                        onChange={(e) => setLogCredFilter(e.target.value)}
                        className="px-2 py-1 text-xs rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                      >
                        <option value="all">All Credentials</option>
                        {credentials.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={fetchServerData}
                        className="px-2 py-1 text-xs rounded-md border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        Refresh
                      </button>
                      <button
                        type="button"
                        onClick={handleClearAuditLogs}
                        className="px-2 py-1 text-xs rounded-md border border-zinc-300 dark:border-zinc-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {filteredLogs.length === 0 ? (
                    <div className="p-6 text-center text-xs text-zinc-500 dark:text-zinc-400">
                      No MCP or CLI agent calls recorded yet. Run a test in the Live Scope Sandbox or connect an external client.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-500 dark:text-zinc-400 bg-zinc-50/50 dark:bg-zinc-900/40">
                            <th className="py-2 px-3 font-medium">Time</th>
                            <th className="py-2 px-3 font-medium">Credential</th>
                            <th className="py-2 px-3 font-medium">Transport</th>
                            <th className="py-2 px-3 font-medium">Tool / Scope</th>
                            <th className="py-2 px-3 font-medium">Status</th>
                            <th className="py-2 px-3 font-medium text-right">Latency</th>
                            <th className="py-2 px-3 font-medium">Summary</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                          {filteredLogs.map((log) => (
                            <tr key={log.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                              <td className="py-2 px-3 font-mono tabular-nums text-[11px] text-zinc-500 whitespace-nowrap">
                                {formatTime(log.timestamp)}
                              </td>
                              <td className="py-2 px-3 font-medium whitespace-nowrap">{log.credentialName}</td>
                              <td className="py-2 px-3 font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                                {log.transport}
                              </td>
                              <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                                <div>{log.toolName}</div>
                                <div className="text-[10px] text-zinc-400">{log.requiredScope}</div>
                              </td>
                              <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                                <span
                                  className={cn(
                                    'font-semibold',
                                    log.status === 'allowed'
                                      ? 'text-[#287653] dark:text-[#75B992]'
                                      : log.status === 'error'
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-red-600 dark:text-red-400'
                                  )}
                                >
                                  {log.status}
                                </span>
                              </td>
                              <td className="py-2 px-3 font-mono tabular-nums text-[11px] text-right text-zinc-500 whitespace-nowrap">
                                {log.durationMs}ms
                              </td>
                              <td className="py-2 px-3 text-[11px] text-zinc-600 dark:text-zinc-400 max-w-xs truncate">
                                {log.summary}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
};
