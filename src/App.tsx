import { useState, useEffect, useRef, useMemo } from 'react';
import Crawler from './components/Crawler';
import Extractor from './components/Extractor';
import { SmartCrawler } from './components/SmartCrawler';
import { DataExtractor } from './components/DataExtractor';
import BulkFetcher from './components/BulkFetcher';
import { FileMerger } from './components/FileMerger';
import { AIChat } from './components/AIChat';
import URLProcessor from './components/URLProcessor';
import YouTubeSearch from './components/youtube/YouTubeSearch';
import YouTubeAnalyzer from './components/youtube/YouTubeAnalyzer';
import { SchedulerDashboard } from './components/SchedulerDashboard';
import { HistoryDashboard } from './components/HistoryDashboard';
import { 
  Globe, FileText, Plus, History, Loader2, Menu, X, LogIn, 
  Sparkles, DownloadCloud, Trash2, Edit2, Search, Settings2, 
  Hash, Youtube, LayoutGrid, Brain, Layers, Info, Link, Merge,
  Pin, Archive, ArchiveRestore, CheckSquare, Square, RefreshCw,
  PanelLeft, Download, Upload, Clock, CalendarClock, BarChart3, Settings, ChevronDown
} from 'lucide-react';
import { ApiUsageMonitor } from './components/ApiUsageMonitor';
import { cn, getMillis } from './lib/utils';
import { db, auth, Session, signInWithGoogle, handleFirestoreError, OperationType } from './lib/firebase';
import { collection, query, where, onSnapshot, deleteDoc, doc, updateDoc, getDocs, addDoc, serverTimestamp } from 'firebase/firestore';
import { InfoModal } from './components/InfoModal';
import { TabInfoBanner } from './components/TabInfoBanner';
import { AboutPage } from './components/AboutPage';
import { GlobalExport } from './components/GlobalExport';
import { SessionNotesModal } from './components/SessionNotesModal';
import { GlobalScrollButtons } from './components/GlobalScrollButtons';
import { SettingsMcpModal, MCP_LOCAL_STORAGE_KEY } from './components/SettingsMcpModal';
import type { McpCredentialProfile } from './config/mcpScopes';
import { formatDistanceToNow } from 'date-fns';

export default function App() {
  const [activeTab, setActiveTab] = useState<'crawler' | 'extractor' | 'url_processor' | 'bulk' | 'file_merge' | 'ai_chat' | 'smart_crawler' | 'data_extractor' | 'scheduler' | 'history'>('crawler');
  const [appMode, setAppMode] = useState<'general' | 'youtube' | 'about'>('general');
  const [ytActiveTab, setYtActiveTab] = useState<'search' | 'analyzer'>('search');
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedToolFilter, setSelectedToolFilter] = useState<string>('all');
  const [infoModalOpen, setInfoModalOpen] = useState(false);
  const [sessionTab, setSessionTab] = useState<'active' | 'archived'>('active');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set());
  const [selectedNotesSession, setSelectedNotesSession] = useState<Session | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [mobileExploreMenuOpen, setMobileExploreMenuOpen] = useState(false);
  const [crawlerInitialUrl, setCrawlerInitialUrl] = useState<string>('');
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [mcpCredentials, setMcpCredentials] = useState<McpCredentialProfile[]>([]);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initialLoadRef = useRef(false);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
    };
    if (toolsMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [toolsMenuOpen]);

  useEffect(() => {
    const unsubscribeAuth = auth.onAuthStateChanged((user) => {
      if (user) {
        setUserId(user.uid);
      } else {
        setUserId(null);
        setLoading(false);
      }
    });
    return () => unsubscribeAuth();
  }, []);

  useEffect(() => {
    if (!userId) return;
    const q = query(
      collection(db, 'sessions'),
      where('userId', '==', userId)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const loadedSessions: Session[] = [];
      snapshot.forEach((doc) => {
        loadedSessions.push({ id: doc.id, ...doc.data() } as Session);
      });
      // Sort on client side: pinned sessions first, then by createdAt desc
      loadedSessions.sort((a, b) => {
        const pinA = a.isPinned ? 1 : 0;
        const pinB = b.isPinned ? 1 : 0;
        if (pinA !== pinB) return pinB - pinA;
        const timeA = getMillis(a.createdAt);
        const timeB = getMillis(b.createdAt);
        return timeB - timeA;
      });
      setSessions(loadedSessions);
      setLoading(false);

      if (!initialLoadRef.current) {
        initialLoadRef.current = true;
        const urlParams = new URLSearchParams(window.location.search);
        const sessionParam = urlParams.get('session');
        if (sessionParam) {
          const targetSession = loadedSessions.find(s => s.id === sessionParam);
          if (targetSession) {
            setActiveSessionId(targetSession.id!);
            setActiveTab(targetSession.type as any);
          }
        }
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'sessions');
      setLoading(false);
    });

    return () => unsubscribe();
  }, [userId]);

  // Hydrate MCP credentials from localStorage + Firestore and sync with Express server registry
  useEffect(() => {
    let cancelled = false;
    const hydrateMcpCredentials = async () => {
      const merged = new Map<string, McpCredentialProfile>();
      try {
        const localRaw = localStorage.getItem(MCP_LOCAL_STORAGE_KEY);
        if (localRaw) {
          const parsed = JSON.parse(localRaw);
          if (Array.isArray(parsed)) {
            for (const c of parsed) {
              if (c?.id && c?.token) merged.set(c.id, c);
            }
          }
        }
      } catch {
        // ignore localStorage read errors
      }

      if (userId) {
        try {
          const q = query(collection(db, 'mcp_credentials'), where('userId', '==', userId));
          const snap = await getDocs(q);
          snap.forEach((docSnap) => {
            const data = docSnap.data() as McpCredentialProfile;
            if (data?.id && data?.token) {
              merged.set(data.id, data);
            }
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, 'mcp_credentials');
        }
      }

      try {
        const resp = await fetch('/api/mcp/credentials/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credentials: Array.from(merged.values()) }),
        });
        if (resp.ok && !cancelled) {
          const data = await resp.json();
          if (Array.isArray(data.credentials)) {
            setMcpCredentials(data.credentials);
            try {
              localStorage.setItem(MCP_LOCAL_STORAGE_KEY, JSON.stringify(data.credentials));
            } catch {
              // ignore quota error
            }
          }
        }
      } catch {
        if (!cancelled && merged.size > 0) {
          setMcpCredentials(Array.from(merged.values()));
        }
      }
    };

    hydrateMcpCredentials();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Sync current workspace sessions to MCP backend so sessions:read tools can inspect them
  const syncSessionsToMcp = async (sessionList: Session[]) => {
    try {
      const payload = sessionList.slice(0, 100).map((s) => ({
        id: s.id || '',
        title: s.title || 'Untitled Session',
        type: s.type || 'crawler',
        url: s.url || '',
        instruction: s.instruction || '',
        aiSummary: s.aiSummary || '',
        tags: s.tags || [],
        notes: s.notes || '',
        isPinned: Boolean(s.isPinned),
        isArchived: Boolean(s.isArchived),
        resultsCount: Array.isArray(s.results) ? s.results.length : 0,
        results: Array.isArray(s.results)
          ? s.results.slice(0, 1000).map((r: any) => (typeof r === 'string' ? r : r?.url || JSON.stringify(r)))
          : [],
        createdAt: s.createdAt ? new Date(getMillis(s.createdAt)).toISOString() : '',
        updatedAt: s.updatedAt ? new Date(getMillis(s.updatedAt)).toISOString() : '',
      }));
      await fetch('/api/mcp/sessions-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessions: payload }),
      });
    } catch {
      // non-fatal background sync
    }
  };

  useEffect(() => {
    if (sessions.length > 0) {
      syncSessionsToMcp(sessions);
    }
  }, [sessions]);

  const handleImportAgentSession = async (agentSess: {
    id: string;
    title: string;
    type: string;
    url?: string;
    results: string[];
    tags?: string[];
    notes?: string;
    aiSummary?: string;
  }) => {
    const newSessionData: any = {
      userId: userId || 'offline',
      title: agentSess.title,
      type: agentSess.type || 'crawler',
      url: agentSess.url || '',
      results: agentSess.results || [],
      tags: Array.from(new Set([...(agentSess.tags || []), 'mcp-agent'])),
      notes: agentSess.notes || '',
      aiSummary: agentSess.aiSummary || '',
      logs: [`Imported from MCP Agent session (${agentSess.id})`],
      isPinned: false,
      isArchived: false,
      createdAt: userId ? serverTimestamp() : new Date().toISOString(),
      updatedAt: userId ? serverTimestamp() : new Date().toISOString(),
    };

    if (userId) {
      try {
        const ref = await addDoc(collection(db, 'sessions'), newSessionData);
        setActiveSessionId(ref.id);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'sessions');
      }
    } else {
      const localId = `offline_mcp_${Date.now()}`;
      setSessions((prev) => [{ id: localId, ...newSessionData }, ...prev]);
      setActiveSessionId(localId);
    }
  };

  const activeSession = sessions.find(s => s.id === activeSessionId) || null;
  const [sessionKey, setSessionKey] = useState(0);

  const handleNewSession = () => {
    setActiveSessionId(null);
    setSessionKey(prev => prev + 1);
    if (window.innerWidth < 1280) {
      setSidebarOpen(false);
    }
    
    // Clear URL param
    const newUrl = window.location.protocol + "//" + window.location.host + window.location.pathname;
    window.history.pushState({path:newUrl}, '', newUrl);
  };

  const handleSelectSession = (session: Session) => {
    setActiveSessionId(session.id!);
    if (session.type && session.type !== ('history' as any)) {
      setActiveTab(session.type as any);
    }
    setSessionKey(prev => prev + 1);

    if (appMode === 'youtube') {
      setAppMode('general');
    }

    const url = new URL(window.location.href);
    url.searchParams.set('session', session.id!);
    window.history.pushState({}, '', url.toString());

    if (window.innerWidth < 1280) {
      setSidebarOpen(false);
    }
  };

  const deleteSession = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirm('Are you sure you want to delete this session?')) {
      try {
        await deleteDoc(doc(db, 'sessions', id));
        if (activeSessionId === id) {
          handleNewSession();
        }
      } catch (err) {
        console.error('Failed to delete session', err);
      }
    }
  };

  const copySessionUrl = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const url = new URL(window.location.href);
    url.searchParams.set('session', id);
    navigator.clipboard.writeText(url.toString());
    alert('Session URL copied to clipboard!');
  };

  const handleExportBackup = () => {
    if (sessions.length === 0) {
      alert('No sessions available to export.');
      return;
    }
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(sessions, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `webtools-sessions-backup-${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !userId) return;
    try {
      const text = await file.text();
      const imported = JSON.parse(text);
      if (!Array.isArray(imported)) {
        alert('Invalid backup file format: Expected an array of sessions.');
        return;
      }
      const { collection, addDoc, serverTimestamp } = await import('firebase/firestore');
      let count = 0;
      for (const item of imported) {
        if (item.title && item.type) {
          const { id, ...dataToSave } = item;
          await addDoc(collection(db, 'sessions'), {
            ...dataToSave,
            userId,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          count++;
        }
      }
      alert(`Successfully imported ${count} session(s)!`);
    } catch (err) {
      console.error(err);
      alert('Failed to parse and import backup file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRecovery = async () => {
    if (!userId) return;
    setIsRefreshing(true);
    
    try {
      // Force a server fetch to bypass cache
      const { getDocs } = await import('firebase/firestore');
      const q = query(collection(db, 'sessions'), where('userId', '==', userId));
      const snapshot = await getDocs(q);
      
      const loadedSessions: Session[] = [];
      snapshot.forEach((doc) => {
        loadedSessions.push({ id: doc.id, ...doc.data() } as Session);
      });
      loadedSessions.sort((a, b) => {
        const pinA = a.isPinned ? 1 : 0;
        const pinB = b.isPinned ? 1 : 0;
        if (pinA !== pinB) return pinB - pinA;
        const timeA = getMillis(a.createdAt);
        const timeB = getMillis(b.createdAt);
        return timeB - timeA;
      });
      
      setSessions(loadedSessions);
    } catch (err) {
      console.error("Recovery failed", err);
      alert("Failed to recover sessions from server. Please check your network connection.");
    } finally {
      setIsRefreshing(false);
    }
  };

  const renameSession = async (id: string, currentTitle: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const newTitle = prompt('Enter new session name (Use #tag to add tags):', currentTitle);
    if (newTitle && newTitle.trim() !== '' && newTitle !== currentTitle) {
      try {
        const tags = newTitle.match(/#\w+/g)?.map(t => t.slice(1)) || [];
        await updateDoc(doc(db, 'sessions', id), {
          title: newTitle.trim(),
          tags
        });
      } catch (err) {
        console.error('Failed to rename session', err);
      }
    }
  };

  const togglePinSession = async (id: string, currentPinned: boolean = false, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    try {
      await updateDoc(doc(db, 'sessions', id), {
        isPinned: !currentPinned
      });
    } catch (err) {
      console.error('Failed to toggle pin', err);
    }
  };

  const toggleArchiveSession = async (id: string, currentArchived: boolean = false, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    try {
      await updateDoc(doc(db, 'sessions', id), {
        isArchived: !currentArchived
      });
      if (activeSessionId === id && !currentArchived) {
        handleNewSession();
      }
    } catch (err) {
      console.error('Failed to toggle archive', err);
    }
  };

  const toggleSelectSession = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSelectedSessionIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const validIds = filteredSessions.map(s => s.id!).filter(Boolean);
    if (selectedSessionIds.size === validIds.length && validIds.length > 0) {
      setSelectedSessionIds(new Set());
    } else {
      setSelectedSessionIds(new Set(validIds));
    }
  };

  const handleBulkDeleteSessions = async () => {
    if (selectedSessionIds.size === 0) return;
    if (confirm(`Are you sure you want to permanently delete ${selectedSessionIds.size} session(s)?`)) {
      try {
        const deletePromises = Array.from(selectedSessionIds).map(id => deleteDoc(doc(db, 'sessions', id)));
        await Promise.all(deletePromises);
        if (activeSessionId && selectedSessionIds.has(activeSessionId)) {
          handleNewSession();
        }
        setSelectedSessionIds(new Set());
        setIsSelectMode(false);
      } catch (err) {
        console.error('Failed to bulk delete sessions', err);
      }
    }
  };

  const handleBulkArchiveSessions = async (archive: boolean) => {
    if (selectedSessionIds.size === 0) return;
    try {
      const updatePromises = Array.from(selectedSessionIds).map(id =>
        updateDoc(doc(db, 'sessions', id), { isArchived: archive })
      );
      await Promise.all(updatePromises);
      if (activeSessionId && selectedSessionIds.has(activeSessionId) && archive) {
        handleNewSession();
      }
      setSelectedSessionIds(new Set());
      setIsSelectMode(false);
    } catch (err) {
      console.error('Failed to bulk archive sessions', err);
    }
  };

  const allTags = useMemo(() => {
    const relevant = sessions.filter(s => sessionTab === 'active' ? !s.isArchived : !!s.isArchived);
    return Array.from(new Set(relevant.flatMap(s => s.tags || []).filter(Boolean)));
  }, [sessions, sessionTab]);

  const TOOL_FILTERS = [
    { id: 'all', label: 'All' },
    { id: 'crawler', label: 'Crawler' },
    { id: 'scheduler', label: 'Schedule' },
    { id: 'smart_crawler', label: 'Smart' },
    { id: 'bulk', label: 'Fetch' },
    { id: 'extractor', label: 'Extractor' },
    { id: 'url_processor', label: 'Processor' },
    { id: 'data_extractor', label: 'Local' },
    { id: 'file_merge', label: 'Merge' },
    { id: 'ai_chat', label: 'Chat' },
  ];

  const getToolIcon = (type?: string) => {
    switch (type) {
      case 'crawler':
        return <Globe className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />;
      case 'scheduler':
        return <CalendarClock className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />;
      case 'smart_crawler':
        return <Brain className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />;
      case 'data_extractor':
        return <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />;
      case 'extractor':
        return <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />;
      case 'url_processor':
        return <Settings2 className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />;
      case 'bulk':
        return <DownloadCloud className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />;
      case 'file_merge':
        return <Merge className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />;
      case 'ai_chat':
        return <Sparkles className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />;
      default:
        return <Globe className="w-3.5 h-3.5 text-zinc-500" />;
    }
  };

  const getToolName = (type?: string) => {
    switch (type) {
      case 'crawler': return 'Crawler';
      case 'scheduler': return 'Schedule';
      case 'smart_crawler': return 'Smart';
      case 'data_extractor': return 'Local';
      case 'extractor': return 'Extractor';
      case 'url_processor': return 'Processor';
      case 'bulk': return 'Fetch';
      case 'file_merge': return 'Merge';
      case 'ai_chat': return 'Chat';
      case 'history': return 'Insights';
      default: return type || 'Tool';
    }
  };

  const filteredSessions = useMemo(() => {
    return sessions.filter(session => {
      if (sessionTab === 'active' && session.isArchived) return false;
      if (sessionTab === 'archived' && !session.isArchived) return false;

      if (selectedToolFilter !== 'all' && session.type !== selectedToolFilter) return false;

      if (selectedTag && (!session.tags || !session.tags.includes(selectedTag))) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = session.title?.toLowerCase().includes(q);
        const matchTag = session.tags?.some(tag => tag.toLowerCase().includes(q));
        if (!matchTitle && !matchTag) return false;
      }

      return true;
    });
  }, [sessions, sessionTab, selectedToolFilter, selectedTag, searchQuery]);

  const groupedSessions = useMemo(() => {
    const groups: {
      pinned: Session[];
      today: Session[];
      yesterday: Session[];
      previous7Days: Session[];
      older: Session[];
    } = {
      pinned: [],
      today: [],
      yesterday: [],
      previous7Days: [],
      older: [],
    };

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
    const startOf7Days = startOfToday - 7 * 24 * 60 * 60 * 1000;

    for (const session of filteredSessions) {
      if (session.isPinned && sessionTab === 'active') {
        groups.pinned.push(session);
        continue;
      }
      const millis = getMillis(session.createdAt) || Date.now();
      if (millis >= startOfToday) {
        groups.today.push(session);
      } else if (millis >= startOfYesterday) {
        groups.yesterday.push(session);
      } else if (millis >= startOf7Days) {
        groups.previous7Days.push(session);
      } else {
        groups.older.push(session);
      }
    }

    return groups;
  }, [filteredSessions, sessionTab]);

  const renderSessionCard = (session: Session) => {
    const isSelected = selectedSessionIds.has(session.id!);
    const isActive = activeSessionId === session.id;

    return (
      <div
        key={session.id}
        onClick={() => {
          if (isSelectMode) {
            toggleSelectSession(session.id!);
          } else {
            handleSelectSession(session);
          }
        }}
        className={cn(
          "w-full flex flex-col text-left px-2.5 py-2 rounded-xl border transition-all text-xs group cursor-pointer relative select-none",
          isActive 
            ? "bg-blue-50/90 dark:bg-blue-950/40 border-blue-400 dark:border-blue-700 shadow-2xs ring-1 ring-blue-500/20" 
            : session.isPinned
              ? "bg-amber-50/40 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-800/40 hover:border-amber-300"
              : "bg-white/80 dark:bg-zinc-900/60 border-zinc-200/70 dark:border-zinc-800/70 hover:bg-zinc-100 dark:hover:bg-zinc-800/90 hover:border-zinc-300 dark:hover:border-zinc-700 shadow-2xs"
        )}
      >
        <div className="flex items-center justify-between gap-1.5 mb-1.5">
          <div className="flex items-center gap-2 truncate flex-1 pr-14">
            {isSelectMode && (
              <button
                type="button"
                onClick={(e) => toggleSelectSession(session.id!, e)}
                className="text-blue-600 shrink-0"
              >
                {isSelected ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5 text-zinc-400" />}
              </button>
            )}
            
            <div className="w-6 h-6 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center shrink-0 border border-zinc-200/60 dark:border-zinc-700/60">
              {getToolIcon(session.type)}
            </div>

            <span className={cn(
              "font-medium truncate text-xs",
              isActive ? "text-blue-700 dark:text-blue-300 font-semibold" : "text-zinc-800 dark:text-zinc-200"
            )}>
              {session.title || 'Untitled Session'}
            </span>
          </div>

          {/* Active Badge */}
          {isActive && (
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-blue-600 text-white shrink-0 shadow-2xs">
              Active
            </span>
          )}

          {/* Action buttons on hover */}
          <div className="absolute right-2 top-2 hidden group-hover:flex items-center gap-0.5 bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 p-0.5 rounded-lg shadow-xs z-10">
            <button 
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedNotesSession(session);
              }}
              className={cn(
                "p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors",
                session.notes ? "text-amber-500 hover:text-amber-600" : "text-zinc-400 hover:text-amber-500"
              )}
              title={session.notes ? "View/Edit Notes (has notes)" : "Add Session Notes"}
            >
              <FileText className="w-3 h-3" />
            </button>

            <button 
              type="button"
              onClick={(e) => togglePinSession(session.id!, session.isPinned, e)}
              className={cn(
                "p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors",
                session.isPinned ? "text-amber-500 hover:text-amber-600" : "text-zinc-400 hover:text-amber-500"
              )}
              title={session.isPinned ? "Unpin session" : "Pin to top"}
            >
              <Pin className={cn("w-3 h-3", session.isPinned && "fill-current")} />
            </button>

            <button 
              type="button"
              onClick={(e) => renameSession(session.id!, session.title, e)}
              className="p-1 hover:text-blue-600 text-zinc-400 rounded hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
              title="Rename Session"
            >
              <Edit2 className="w-3 h-3" />
            </button>

            <button 
              type="button"
              onClick={(e) => toggleArchiveSession(session.id!, session.isArchived, e)}
              className="p-1 hover:text-zinc-900 dark:hover:text-zinc-100 text-zinc-400 rounded hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
              title={session.isArchived ? "Restore to active" : "Archive session"}
            >
              {session.isArchived ? <ArchiveRestore className="w-3 h-3" /> : <Archive className="w-3 h-3" />}
            </button>

            <button 
              type="button"
              onClick={(e) => copySessionUrl(session.id!, e)}
              className="p-1 hover:text-emerald-600 text-zinc-400 rounded hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
              title="Copy Session URL"
            >
              <Link className="w-3 h-3" />
            </button>

            <button 
              type="button"
              onClick={(e) => deleteSession(session.id!, e)}
              className="p-1 hover:text-red-600 text-zinc-400 rounded hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
              title="Delete"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Tags */}
        {session.tags && session.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 mb-1.5 pl-8">
            {session.tags.map((tag, tagIdx) => (
              <span key={`${tag}-${tagIdx}`} className="inline-flex items-center text-[9px] bg-blue-50 dark:bg-blue-900/40 text-blue-600 dark:text-blue-300 px-1.5 py-0.2 rounded font-medium">
                <Hash className="w-2 h-2 mr-0.5" />
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* Bottom meta row */}
        <div className="text-[11px] text-zinc-400 dark:text-zinc-500 flex items-center justify-between pl-8">
          <div className="flex items-center gap-2">
            <span className="font-medium text-zinc-500 dark:text-zinc-400">
              {getToolName(session.type)}
            </span>
            <span>•</span>
            <span>{session.results?.length || 0} items</span>
            {session.notes && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedNotesSession(session);
                }}
                className="inline-flex items-center text-amber-600 dark:text-amber-400 text-[10px] font-semibold hover:underline" 
                title="Has session notes"
              >
                <FileText className="w-2.5 h-2.5 mr-0.5 fill-current opacity-70" />
                Note
              </button>
            )}
          </div>
          <span>
            {formatDistanceToNow(getMillis(session.createdAt) || Date.now(), { addSuffix: true })}
          </span>
        </div>
      </div>
    );
  };

  const renderSessionGroup = (title: string, list: Session[], icon?: React.ReactNode) => {
    if (list.length === 0) return null;
    return (
      <div key={title} className="space-y-1.5">
        <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
          {icon}
          <span>{title}</span>
          <span className="ml-auto text-[10px] font-normal text-zinc-400">({list.length})</span>
        </div>
        <div className="space-y-1.5">
          {list.map(renderSessionCard)}
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex h-[100dvh] items-center justify-center bg-zinc-200 dark:bg-zinc-900">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
      </div>
    );
  }

  if (!userId) {
    return (
      <div className="flex h-[100dvh] items-center justify-center bg-zinc-200 dark:bg-zinc-900 p-4">
        <div className="bg-white dark:bg-zinc-950 p-8 rounded-3xl shadow-xl max-w-sm w-full text-center">
          <div className="w-16 h-16 bg-blue-100 dark:bg-blue-900/30 text-blue-600 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <Globe className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-semibold text-zinc-900 dark:text-white mb-2">Web Tools</h1>
          <p className="text-zinc-500 dark:text-zinc-400 mb-8">Sign in to save your crawling and extraction history.</p>
          <button
            onClick={signInWithGoogle}
            className="w-full flex items-center justify-center gap-3 bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 font-medium py-3 rounded-xl transition-all shadow-lg hover:scale-[1.02] active:scale-[0.98]"
          >
            <LogIn className="w-5 h-5" />
            Continue with Google
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-[100dvh] bg-[#F7F8F6] dark:bg-[#171B18] font-sans antialiased text-[#202522] dark:text-[#F0F2EF] overflow-hidden">
      
      {/* Sidebar Overlay for Mobile, Tablet & Split-Pane (< 1280px) */}
      {sidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-40 xl:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <div className={cn(
        "fixed xl:static inset-y-0 left-0 z-50 bg-white dark:bg-[#1F2420] border-r border-[#DCE2DC] dark:border-[#3A443D] flex flex-col transition-all duration-300 ease-in-out shadow-2xl xl:shadow-none",
        sidebarOpen ? "translate-x-0 w-72 sm:w-80" : "-translate-x-full xl:translate-x-0",
        desktopSidebarOpen ? "xl:w-72 2xl:w-80" : "xl:w-0 xl:border-r-0 xl:overflow-hidden xl:p-0"
      )}>
        {/* Top bar: Mode Switch + Close Drawer */}
        <div className="flex items-center justify-between p-3 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
          <div className="flex bg-zinc-100 dark:bg-zinc-900 rounded-lg p-1 w-full mr-2">
            <button
              onClick={() => {
                setAppMode('general');
                setActiveSessionId(null);
              }}
              className={cn(
                "flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-all",
                appMode === 'general' ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-xs" : "text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300"
              )}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              General
            </button>
            <button
              onClick={() => {
                setAppMode('youtube');
                setActiveSessionId(null);
              }}
              className={cn(
                "flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-medium transition-all",
                appMode === 'youtube' ? "bg-red-500 text-white shadow-xs" : "text-zinc-500 hover:text-red-500 dark:hover:text-red-400"
              )}
            >
              <Youtube className="w-3.5 h-3.5" />
              YouTube
            </button>
          </div>

          <button 
            className="xl:hidden p-2 text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 shrink-0 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-900" 
            onClick={() => setSidebarOpen(false)}
            aria-label="Close Sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        
        {/* New Session Action & Search */}
        <div className="p-3 flex flex-col gap-2.5 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
          <button
            onClick={handleNewSession}
            className={cn(
              "w-full flex items-center justify-center gap-2 font-semibold py-2.5 px-4 rounded-xl transition-all shadow-xs text-xs",
              activeSessionId === null
                ? "bg-blue-600 hover:bg-blue-700 text-white ring-2 ring-blue-500/30"
                : "bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 hover:opacity-90"
            )}
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>New Session</span>
            {activeSessionId === null && (
              <span className="ml-auto text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-blue-500/40 text-blue-100">
                Fresh
              </span>
            )}
          </button>
          
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input 
              type="text" 
              placeholder="Search sessions or #tag..." 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg pl-8 pr-7 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/50"
            />
            {searchQuery && (
              <button 
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Tool Filter Chips */}
        <div className="px-3 py-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-zinc-100 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/20 shrink-0">
          {TOOL_FILTERS.map(tf => {
            const count = sessions.filter(s => (sessionTab === 'active' ? !s.isArchived : !!s.isArchived) && (tf.id === 'all' || s.type === tf.id)).length;
            return (
              <button
                key={tf.id}
                onClick={() => setSelectedToolFilter(tf.id)}
                className={cn(
                  "px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors flex items-center gap-1 shrink-0",
                  selectedToolFilter === tf.id
                    ? "bg-zinc-800 dark:bg-zinc-200 text-white dark:text-zinc-900 font-semibold"
                    : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                )}
              >
                <span>{tf.label}</span>
                <span className="text-[10px] opacity-70">({count})</span>
              </button>
            );
          })}
        </div>

        {/* Active vs Archived Tabs & Select Mode Toggle */}
        <div className="px-3 py-2 flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 text-xs shrink-0">
          <div className="flex items-center gap-1 bg-zinc-200/70 dark:bg-zinc-800/80 p-0.5 rounded-lg">
            <button
              onClick={() => {
                setSessionTab('active');
                setSelectedSessionIds(new Set());
              }}
              className={cn(
                "px-2 py-0.5 rounded-md font-medium transition-all text-xs",
                sessionTab === 'active'
                  ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-white shadow-2xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              )}
            >
              Active ({sessions.filter(s => !s.isArchived).length})
            </button>
            <button
              onClick={() => {
                setSessionTab('archived');
                setSelectedSessionIds(new Set());
              }}
              className={cn(
                "px-2 py-0.5 rounded-md font-medium transition-all flex items-center gap-1 text-xs",
                sessionTab === 'archived'
                  ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-white shadow-2xs"
                  : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
              )}
            >
              <Archive className="w-3 h-3" />
              Archived ({sessions.filter(s => !!s.isArchived).length})
            </button>
          </div>

          <button
            onClick={() => {
              setIsSelectMode(!isSelectMode);
              setSelectedSessionIds(new Set());
            }}
            className={cn(
              "px-2 py-0.5 rounded text-xs font-medium transition-colors",
              isSelectMode
                ? "bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 font-semibold"
                : "text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300"
            )}
            title={isSelectMode ? "Exit selection mode" : "Select sessions"}
          >
            {isSelectMode ? "Done" : "Select"}
          </button>
        </div>

        {/* Bulk Action Controls Bar */}
        {isSelectMode && (
          <div className="mx-3 mt-2 p-2 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 rounded-lg flex items-center justify-between text-xs animate-in fade-in duration-150 shrink-0">
            <button
              onClick={toggleSelectAll}
              className="flex items-center gap-1.5 text-blue-700 dark:text-blue-300 font-medium hover:underline"
            >
              {selectedSessionIds.size === filteredSessions.length && filteredSessions.length > 0 ? (
                <CheckSquare className="w-3.5 h-3.5 text-blue-600" />
              ) : (
                <Square className="w-3.5 h-3.5 text-blue-600" />
              )}
              <span>{selectedSessionIds.size === filteredSessions.length && filteredSessions.length > 0 ? 'Deselect All' : 'Select All'}</span>
              <span className="text-zinc-500 dark:text-zinc-400">({selectedSessionIds.size})</span>
            </button>

            {selectedSessionIds.size > 0 && (
              <div className="flex items-center gap-1">
                <button
                  onClick={() => handleBulkArchiveSessions(sessionTab === 'active')}
                  className="p-1 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-zinc-700 dark:text-zinc-300 rounded transition-colors"
                  title={sessionTab === 'active' ? "Archive Selected" : "Restore Selected"}
                >
                  {sessionTab === 'active' ? <Archive className="w-3.5 h-3.5" /> : <ArchiveRestore className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={handleBulkDeleteSessions}
                  className="p-1 hover:bg-red-100 dark:hover:bg-red-900/50 text-red-600 rounded transition-colors"
                  title="Delete Selected Permanently"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Tags Filter Chips Bar */}
        {allTags.length > 0 && (
          <div className="px-3 py-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-zinc-100 dark:border-zinc-800/80 shrink-0">
            <button
              onClick={() => setSelectedTag(null)}
              className={cn(
                "px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap transition-colors shrink-0",
                selectedTag === null
                  ? "bg-zinc-800 dark:bg-zinc-200 text-white dark:text-zinc-900"
                  : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200"
              )}
            >
              All
            </button>
            {allTags.map(tag => {
              const count = sessions.filter(s => (sessionTab === 'active' ? !s.isArchived : !!s.isArchived) && s.tags?.includes(tag)).length;
              if (count === 0) return null;
              return (
                <button
                  key={tag}
                  onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
                  className={cn(
                    "px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap transition-colors flex items-center gap-0.5 shrink-0",
                    selectedTag === tag
                      ? "bg-blue-600 text-white"
                      : "bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 hover:bg-blue-100"
                  )}
                >
                  <Hash className="w-2.5 h-2.5" />
                  {tag} ({count})
                </button>
              );
            })}
          </div>
        )}

        {/* Sessions List (Grouped by Date & Pin status) */}
        <div className="flex-1 overflow-y-auto p-2.5 space-y-3 custom-scrollbar">
          {/* Active fresh session placeholder indicator if activeSessionId is null */}
          {activeSessionId === null && (
            <div className="px-3 py-2 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-dashed border-blue-300 dark:border-blue-800/60 text-xs flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="font-medium text-blue-900 dark:text-blue-200">Current Draft (Unsaved)</span>
              </div>
              <span className="text-[10px] text-blue-600 dark:text-blue-400 font-semibold uppercase">Live</span>
            </div>
          )}

          {filteredSessions.length === 0 ? (
            <div className="p-6 text-center text-xs text-zinc-500 dark:text-zinc-400 space-y-2.5 my-2 bg-zinc-50/70 dark:bg-zinc-900/50 rounded-2xl border border-dashed border-zinc-200 dark:border-zinc-800">
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
                <History className="w-4 h-4" />
              </div>
              <div>
                <p className="font-semibold text-zinc-800 dark:text-zinc-200">
                  {sessionTab === 'archived' ? 'No archived sessions' : 'No saved sessions'}
                </p>
                <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">
                  {sessionTab === 'archived'
                    ? 'Archived sessions will appear here.'
                    : 'Every extraction session is automatically saved here for quick resume.'}
                </p>
              </div>
              {sessionTab === 'active' && activeSessionId !== null && (
                <button
                  onClick={handleNewSession}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs transition-colors shadow-2xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New Session
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3.5">
              {renderSessionGroup("Pinned", groupedSessions.pinned, <Pin className="w-3 h-3 text-amber-500 fill-current" />)}
              {renderSessionGroup("Today", groupedSessions.today, <Clock className="w-3 h-3 text-blue-500" />)}
              {renderSessionGroup("Yesterday", groupedSessions.yesterday, <Clock className="w-3 h-3 text-zinc-400" />)}
              {renderSessionGroup("Previous 7 Days", groupedSessions.previous7Days, <Clock className="w-3 h-3 text-zinc-400" />)}
              {renderSessionGroup("Older", groupedSessions.older, <Clock className="w-3 h-3 text-zinc-400" />)}
            </div>
          )}
        </div>
        
        {/* Sidebar Footer: Sync + Backup Tools + Info */}
        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/80 shrink-0 space-y-2">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400 px-1">
            <span className="font-medium text-[11px]">
              {sessions.length} total session{sessions.length !== 1 ? 's' : ''}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={handleRecovery}
                disabled={isRefreshing}
                className="p-1 text-zinc-400 hover:text-blue-600 rounded hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors"
                title="Sync & refresh sessions from cloud"
              >
                <RefreshCw className={cn("w-3.5 h-3.5", isRefreshing && "animate-spin text-blue-600")} />
              </button>
              <button
                onClick={handleExportBackup}
                className="p-1 text-zinc-400 hover:text-emerald-600 rounded hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors"
                title="Export all sessions to JSON backup"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="p-1 text-zinc-400 hover:text-indigo-600 rounded hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors"
                title="Import sessions from JSON backup"
              >
                <Upload className="w-3.5 h-3.5" />
              </button>
              <input 
                type="file" 
                ref={fileInputRef} 
                onChange={handleImportBackup} 
                accept=".json" 
                className="hidden" 
              />
            </div>
          </div>

          <div className="space-y-1.5 w-full">
            {/* Row 1: Compact Blueprint & Plan markdown downloads */}
            <div className="grid grid-cols-2 gap-1.5 w-full">
              <a
                href="/api/download-blueprint"
                download="architectural_blueprint.md"
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 bg-indigo-50/80 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/60 font-semibold rounded-xl text-[11px] transition-all shadow-2xs truncate"
                title="Download Full Architectural Blueprint Markdown file"
              >
                <Download className="w-3 h-3 text-indigo-500 shrink-0" />
                <span className="truncate">Blueprint (MD)</span>
              </a>

              <a
                href="/api/download-plan"
                download="implementation_plan.md"
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 bg-blue-50/80 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/60 font-semibold rounded-xl text-[11px] transition-all shadow-2xs truncate"
                title="Download Implementation Plan Markdown file"
              >
                <Download className="w-3 h-3 text-blue-500 shrink-0" />
                <span className="truncate">Plan (MD)</span>
              </a>
            </div>

            {/* Row 2: Analytics & Guide in a compact 2-col row */}
            <div className="grid grid-cols-2 gap-1.5 w-full">
              <button
                onClick={() => {
                  setAppMode('general');
                  setActiveTab('history');
                  setSidebarOpen(false);
                }}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-semibold text-[11px] shadow-2xs active:scale-95 transition-all truncate"
                title="Insights & Analytics Hub"
              >
                <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Analytics Hub</span>
              </button>

              <button
                onClick={() => setInfoModalOpen(true)}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-xl bg-zinc-100 dark:bg-zinc-850 hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-medium text-[11px] border border-zinc-200/70 dark:border-zinc-750 transition-all truncate"
                title="Info & User Guide"
              >
                <Info className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="truncate">Info Guide</span>
              </button>
            </div>

            {/* Row 3: Settings & Scoped MCP Control Center */}
            <button
              type="button"
              onClick={() => {
                setSettingsModalOpen(true);
                setSidebarOpen(false);
              }}
              className="w-full flex items-center justify-between gap-2 py-2 px-3 rounded-xl bg-[#287653]/10 dark:bg-[#75B992]/15 hover:bg-[#287653]/20 dark:hover:bg-[#75B992]/25 text-[#287653] dark:text-[#75B992] border border-[#287653]/25 dark:border-[#75B992]/30 font-semibold text-xs transition-all"
              title="Open Settings & Scoped MCP Agent Control Center"
            >
              <span className="flex items-center gap-2 truncate">
                <Settings className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Settings & MCP Control</span>
              </span>
              <span className="font-mono text-[10px] tabular-nums shrink-0 opacity-80">
                {mcpCredentials.length} key{mcpCredentials.length === 1 ? '' : 's'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col h-full min-w-0 overflow-y-auto lg:overflow-hidden relative custom-scrollbar">
        {/* Mobile Header (< 768px) */}
        <header className="md:hidden flex items-center justify-between px-3 pt-[max(0.65rem,env(safe-area-inset-top))] pb-2 bg-white dark:bg-[#1F2420] border-b border-[#DCE2DC] dark:border-[#3A443D] shrink-0 gap-2 z-30">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button 
              type="button"
              onClick={() => setSidebarOpen(true)} 
              className="p-2 -ml-1 text-zinc-700 dark:text-zinc-300 rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800 active:scale-95 transition-transform shrink-0"
              title="Open Navigation Drawer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex flex-col min-w-0">
              <span className="truncate text-xs font-bold text-[#202522] dark:text-[#F0F2EF] tracking-tight">
                {activeSessionId ? activeSession?.title : (appMode === 'youtube' ? 'YouTube Tools' : 'Web Link Crawler V2')}
              </span>
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400 font-mono truncate">
                {appMode === 'youtube' ? 'Video Research' : getToolName(activeTab)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <ApiUsageMonitor compact={true} />

            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              className="min-h-[36px] min-w-[36px] flex items-center justify-center bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors shrink-0 active:scale-95"
              title="Settings & MCP Control Center"
              aria-label="Open Settings and MCP Control Center"
            >
              <Settings className="w-4 h-4" />
            </button>

            <button 
              type="button"
              onClick={() => {
                setAppMode('about');
                setActiveSessionId(null);
              }}
              className="min-h-[36px] text-[11px] bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 px-2.5 py-1 rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors shrink-0 active:scale-95 font-medium"
            >
              About
            </button>
          </div>
        </header>

        {/* Mobile Crawler Sub-mode Switcher (When on Crawl tab) */}
        {appMode === 'general' && (activeTab === 'crawler' || activeTab === 'smart_crawler') && (
          <div className="md:hidden px-3 py-2 bg-white/80 dark:bg-[#1F2420]/80 border-b border-[#DCE2DC] dark:border-[#3A443D] shrink-0">
            <div className="grid grid-cols-2 p-1 bg-[#F0F2EF] dark:bg-[#262D28] rounded-xl border border-[#DCE2DC] dark:border-[#3A443D] gap-1">
              <button
                type="button"
                onClick={() => setActiveTab('crawler')}
                className={cn(
                  "min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all active:scale-95",
                  activeTab === 'crawler'
                    ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs border border-[#DCE2DC] dark:border-[#3A443D]"
                    : "text-zinc-600 dark:text-zinc-400"
                )}
              >
                <Globe className="w-3.5 h-3.5" />
                <span>Standard Crawl</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('smart_crawler')}
                className={cn(
                  "min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all active:scale-95",
                  activeTab === 'smart_crawler'
                    ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs border border-[#DCE2DC] dark:border-[#3A443D]"
                    : "text-zinc-600 dark:text-zinc-400"
                )}
              >
                <Brain className="w-3.5 h-3.5" />
                <span>Smart AI Crawl</span>
              </button>
            </div>
          </div>
        )}

        {/* Mobile YouTube Sub-mode Switcher */}
        {appMode === 'youtube' && (
          <div className="md:hidden px-3 py-2 bg-white/80 dark:bg-[#1F2420]/80 border-b border-[#DCE2DC] dark:border-[#3A443D] shrink-0">
            <div className="grid grid-cols-2 p-1 bg-[#F0F2EF] dark:bg-[#262D28] rounded-xl border border-[#DCE2DC] dark:border-[#3A443D] gap-1">
              <button
                type="button"
                onClick={() => setYtActiveTab('search')}
                className={cn(
                  "min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all active:scale-95",
                  ytActiveTab === 'search'
                    ? "bg-white dark:bg-[#1F2420] text-red-600 dark:text-red-400 shadow-xs border border-[#DCE2DC] dark:border-[#3A443D]"
                    : "text-zinc-600 dark:text-zinc-400"
                )}
              >
                <Search className="w-3.5 h-3.5" />
                <span>Search Videos</span>
              </button>
              <button
                type="button"
                onClick={() => setYtActiveTab('analyzer')}
                className={cn(
                  "min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all active:scale-95",
                  ytActiveTab === 'analyzer'
                    ? "bg-white dark:bg-[#1F2420] text-red-600 dark:text-red-400 shadow-xs border border-[#DCE2DC] dark:border-[#3A443D]"
                    : "text-zinc-600 dark:text-zinc-400"
                )}
              >
                <Youtube className="w-3.5 h-3.5" />
                <span>Transcript Analyzer</span>
              </button>
            </div>
          </div>
        )}

        {/* Unified Tablet / Split-Pane / Desktop Top Navigation Bar (>= 768px) */}
        <header className="hidden md:flex items-center justify-between gap-3 px-3 sm:px-4 lg:px-5 py-2 bg-white dark:bg-[#1F2420] border-b border-[#DCE2DC] dark:border-[#3A443D] shrink-0 z-30">
          {/* Zone 1: Sidebar Drawer / Toggle + Active Session */}
          <div className="flex items-center gap-2.5 min-w-0 shrink-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="xl:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 bg-[#F0F2EF] dark:bg-[#262D28] hover:bg-[#DCE2DC]/60 dark:hover:bg-[#3A443D]/60 rounded-lg border border-[#DCE2DC] dark:border-[#3A443D] transition-colors shrink-0 whitespace-nowrap"
              title="Open Sessions Drawer"
            >
              <PanelLeft className="w-4 h-4 text-[#287653] dark:text-[#75B992]" />
              <span>Sessions</span>
              <span className="font-mono text-[11px] tabular-nums opacity-75">({sessions.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setDesktopSidebarOpen(!desktopSidebarOpen)}
              className="hidden xl:inline-flex p-2 text-zinc-600 dark:text-zinc-300 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28] rounded-lg transition-colors shrink-0 border border-[#DCE2DC] dark:border-[#3A443D]"
              title={desktopSidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            >
              <PanelLeft className="w-4 h-4" />
            </button>

            {activeSessionId && activeSession && (
              <div className="hidden 2xl:flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400 min-w-0">
                <span className="text-zinc-400">/</span>
                <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate max-w-[180px]" title={activeSession.title}>
                  {activeSession.title}
                </span>
              </div>
            )}
          </div>

          {/* Zone 2: Adaptive Single-Line Tool Switcher + Overflow Menu (Never clips!) */}
          {appMode !== 'about' && (
            <div className="flex items-center justify-center min-w-0">
              {appMode === 'general' ? (
                <div className="flex items-center gap-1 bg-[#F0F2EF] dark:bg-[#262D28] p-1 rounded-xl border border-[#DCE2DC] dark:border-[#3A443D]">
                  <button
                    type="button"
                    onClick={() => setActiveTab('crawler')}
                    className={cn(
                      "px-2.5 py-1.5 flex items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      activeTab === 'crawler'
                        ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs font-semibold"
                        : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                    )}
                  >
                    <Globe className="w-3.5 h-3.5 shrink-0" />
                    <span>Crawler</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('smart_crawler')}
                    className={cn(
                      "px-2.5 py-1.5 flex items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      activeTab === 'smart_crawler'
                        ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs font-semibold"
                        : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                    )}
                  >
                    <Brain className="w-3.5 h-3.5 shrink-0" />
                    <span>Smart AI</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('extractor')}
                    className={cn(
                      "hidden lg:flex px-2.5 py-1.5 items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      activeTab === 'extractor'
                        ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs font-semibold"
                        : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                    )}
                  >
                    <Layers className="w-3.5 h-3.5 shrink-0" />
                    <span>Extractor</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('url_processor')}
                    className={cn(
                      "hidden lg:flex px-2.5 py-1.5 items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      activeTab === 'url_processor'
                        ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs font-semibold"
                        : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                    )}
                  >
                    <Settings2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Processor</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('bulk')}
                    className={cn(
                      "hidden xl:flex px-2.5 py-1.5 items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      activeTab === 'bulk'
                        ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs font-semibold"
                        : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                    )}
                  >
                    <DownloadCloud className="w-3.5 h-3.5 shrink-0" />
                    <span>Fetch</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('ai_chat')}
                    className={cn(
                      "px-2.5 py-1.5 flex items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      activeTab === 'ai_chat'
                        ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs font-semibold"
                        : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                    )}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>Chat</span>
                  </button>

                  {/* Adaptive Overflow Tools Menu */}
                  <div className="relative" ref={toolsMenuRef}>
                    {(() => {
                      const overflowTabs = ['data_extractor', 'file_merge', 'scheduler', 'history'];
                      const isMoreActive =
                        overflowTabs.includes(activeTab) ||
                        (['extractor', 'url_processor', 'bulk'].includes(activeTab));
                      const activeOverflowLabel =
                        activeTab === 'data_extractor' ? 'Local Parser' :
                        activeTab === 'file_merge' ? 'File Merge' :
                        activeTab === 'scheduler' ? 'Scheduler' :
                        activeTab === 'history' ? 'Insights' :
                        activeTab === 'extractor' ? 'Extractor' :
                        activeTab === 'url_processor' ? 'Processor' :
                        activeTab === 'bulk' ? 'Fetch' :
                        'More';

                      return (
                        <>
                          <button
                            type="button"
                            onClick={() => setToolsMenuOpen(prev => !prev)}
                            className={cn(
                              "px-2.5 py-1.5 flex items-center gap-1 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                              overflowTabs.includes(activeTab)
                                ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-xs font-semibold"
                                : isMoreActive
                                  ? "bg-white/60 dark:bg-[#1F2420]/60 lg:bg-transparent lg:dark:bg-transparent text-[#287653] dark:text-[#75B992] lg:text-zinc-600 lg:dark:text-zinc-400 font-semibold lg:font-medium"
                                  : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                            )}
                          >
                            <span className="lg:hidden">{activeOverflowLabel}</span>
                            <span className="hidden lg:inline">
                              {overflowTabs.includes(activeTab) ? activeOverflowLabel : 'More'}
                            </span>
                            <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", toolsMenuOpen && "rotate-180")} />
                          </button>

                          {toolsMenuOpen && (
                            <div className="absolute right-0 top-full mt-2 w-56 bg-white dark:bg-[#1F2420] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl shadow-xl py-1.5 z-50">
                              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                                Tools & Analytics
                              </div>

                              {/* Shown inside menu on md (768-1023px) */}
                              <button
                                type="button"
                                onClick={() => { setActiveTab('extractor'); setToolsMenuOpen(false); }}
                                className={cn(
                                  "lg:hidden w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]",
                                  activeTab === 'extractor' ? "text-[#287653] dark:text-[#75B992] font-semibold" : "text-zinc-700 dark:text-zinc-300"
                                )}
                              >
                                <Layers className="w-4 h-4 shrink-0" />
                                <span>Extractor</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => { setActiveTab('url_processor'); setToolsMenuOpen(false); }}
                                className={cn(
                                  "lg:hidden w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]",
                                  activeTab === 'url_processor' ? "text-[#287653] dark:text-[#75B992] font-semibold" : "text-zinc-700 dark:text-zinc-300"
                                )}
                              >
                                <Settings2 className="w-4 h-4 shrink-0" />
                                <span>URL Processor</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => { setActiveTab('bulk'); setToolsMenuOpen(false); }}
                                className={cn(
                                  "xl:hidden w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]",
                                  activeTab === 'bulk' ? "text-[#287653] dark:text-[#75B992] font-semibold" : "text-zinc-700 dark:text-zinc-300"
                                )}
                              >
                                <DownloadCloud className="w-4 h-4 shrink-0" />
                                <span>Bulk Fetch</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => { setActiveTab('data_extractor'); setToolsMenuOpen(false); }}
                                className={cn(
                                  "w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]",
                                  activeTab === 'data_extractor' ? "text-[#287653] dark:text-[#75B992] font-semibold" : "text-zinc-700 dark:text-zinc-300"
                                )}
                              >
                                <FileText className="w-4 h-4 shrink-0" />
                                <span>Local Extractor</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => { setActiveTab('file_merge'); setToolsMenuOpen(false); }}
                                className={cn(
                                  "w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]",
                                  activeTab === 'file_merge' ? "text-[#287653] dark:text-[#75B992] font-semibold" : "text-zinc-700 dark:text-zinc-300"
                                )}
                              >
                                <Merge className="w-4 h-4 shrink-0" />
                                <span>File Merger</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => { setActiveTab('scheduler'); setToolsMenuOpen(false); }}
                                className={cn(
                                  "w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]",
                                  activeTab === 'scheduler' ? "text-[#287653] dark:text-[#75B992] font-semibold" : "text-zinc-700 dark:text-zinc-300"
                                )}
                              >
                                <CalendarClock className="w-4 h-4 shrink-0" />
                                <span>Scheduler</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => { setActiveTab('history'); setToolsMenuOpen(false); }}
                                className={cn(
                                  "w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]",
                                  activeTab === 'history' ? "text-[#287653] dark:text-[#75B992] font-semibold" : "text-zinc-700 dark:text-zinc-300"
                                )}
                              >
                                <BarChart3 className="w-4 h-4 shrink-0" />
                                <span>Insights & History</span>
                              </button>

                              <div className="my-1 border-t border-[#DCE2DC] dark:border-[#3A443D]" />

                              <button
                                type="button"
                                onClick={() => { setAppMode('about'); setActiveSessionId(null); setToolsMenuOpen(false); }}
                                className="w-full px-3 py-2 text-left text-xs flex items-center gap-2.5 text-zinc-600 dark:text-zinc-400 hover:bg-[#F0F2EF] dark:hover:bg-[#262D28]"
                              >
                                <Info className="w-4 h-4 shrink-0" />
                                <span>About & Blueprints</span>
                              </button>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-1 bg-[#F0F2EF] dark:bg-[#262D28] p-1 rounded-xl border border-[#DCE2DC] dark:border-[#3A443D]">
                  <button
                    type="button"
                    onClick={() => setYtActiveTab('search')}
                    className={cn(
                      "px-3.5 py-1.5 flex items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      ytActiveTab === 'search' ? "bg-white dark:bg-[#1F2420] text-red-600 dark:text-red-400 shadow-xs font-semibold" : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                    )}
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>Search</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setYtActiveTab('analyzer')}
                    className={cn(
                      "px-3.5 py-1.5 flex items-center gap-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap shrink-0",
                      ytActiveTab === 'analyzer' ? "bg-white dark:bg-[#1F2420] text-red-600 dark:text-red-400 shadow-xs font-semibold" : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                    )}
                  >
                    <Youtube className="w-3.5 h-3.5" />
                    <span>Analyzer</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Zone 3: Single API Monitor + MCP + Session Export */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="xl:hidden">
              <ApiUsageMonitor compact={true} />
            </div>
            <div className="hidden xl:block">
              <ApiUsageMonitor compact={false} />
            </div>

            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#DCE2DC] dark:border-[#3A443D] bg-white dark:bg-[#1F2420] hover:bg-[#F0F2EF] dark:hover:bg-[#262D28] text-zinc-700 dark:text-zinc-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
              title="Settings & Scoped MCP Control Center"
            >
              <Settings className="w-3.5 h-3.5 text-[#287653] dark:text-[#75B992]" />
              <span className="hidden lg:inline">MCP</span>
            </button>

            {activeSessionId && activeSession && appMode !== 'about' && (
              <GlobalExport session={activeSession} />
            )}
          </div>
        </header>

        {/* Main Workspace Viewport */}
        <div className="flex-1 flex flex-col p-2 sm:p-3 lg:p-4 min-h-0 overflow-y-auto lg:overflow-hidden pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-3 lg:pb-4">
          <div className="flex-1 w-full max-w-[1600px] mx-auto flex flex-col min-h-0 lg:overflow-hidden relative">
            {appMode !== 'about' && <TabInfoBanner tab={appMode === 'general' ? activeTab : ytActiveTab} />}
            <div className="flex-1 flex w-full min-h-0 relative">
              {appMode === 'about' ? (
                <AboutPage onBack={() => setAppMode('general')} />
              ) : (
                <>
                  {/* General Mode Tabs - All preserved in memory across tab navigation */}
                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'crawler' ? "flex flex-col" : "hidden")}>
                    <Crawler 
                      key={`crawler-${sessionKey}`}
                      session={activeSessionId && (!activeSession?.type || activeSession?.type === 'crawler') ? activeSession : null} 
                      userId={userId} 
                      allSessions={sessions}
                      onSelectSession={(s) => setActiveSessionId(s.id || null)}
                      onSessionCreated={setActiveSessionId} 
                      initialUrl={crawlerInitialUrl}
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'scheduler' ? "flex flex-col" : "hidden")}>
                    <SchedulerDashboard 
                      userId={userId} 
                      onOpenCrawler={(targetUrl) => {
                        setCrawlerInitialUrl(targetUrl);
                        setActiveTab('crawler');
                      }}
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'smart_crawler' ? "flex flex-col" : "hidden")}>
                    <SmartCrawler 
                      key={`smart-crawler-${sessionKey}`}
                      session={activeSessionId && activeSession?.type === 'smart_crawler' ? activeSession : null} 
                      userId={userId} 
                      onSessionCreated={setActiveSessionId} 
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'data_extractor' ? "flex flex-col" : "hidden")}>
                    <DataExtractor 
                      key={`data-extractor-${sessionKey}`}
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'extractor' ? "flex flex-col" : "hidden")}>
                    <Extractor 
                      key={`extractor-${sessionKey}`}
                      session={activeSessionId && activeSession?.type === 'extractor' ? activeSession : null} 
                      userId={userId} 
                      onSessionCreated={setActiveSessionId} 
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'url_processor' ? "flex flex-col" : "hidden")}>
                    <URLProcessor 
                      key={`processor-${sessionKey}`}
                      session={activeSessionId && activeSession?.type === 'url_processor' ? activeSession : null} 
                      userId={userId} 
                      onSessionCreated={setActiveSessionId} 
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'bulk' ? "flex flex-col" : "hidden")}>
                    <BulkFetcher 
                      key={`bulk-${sessionKey}`}
                      session={activeSessionId && activeSession?.type === 'bulk' ? activeSession : null}
                      userId={userId}
                      onSessionCreated={setActiveSessionId}
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'file_merge' ? "flex flex-col" : "hidden")}>
                    <FileMerger 
                      key={`file-merge-${sessionKey}`}
                      session={activeSessionId && activeSession?.type === 'file_merge' ? activeSession : null}
                      userId={userId}
                      onSessionCreated={setActiveSessionId}
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'ai_chat' ? "flex flex-col" : "hidden")}>
                    <AIChat 
                      allSessions={sessions} 
                      key={`ai-chat-${sessionKey}`}
                      session={activeSessionId && activeSession ? activeSession : null}
                      userId={userId}
                      onSessionCreated={setActiveSessionId}
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'general' && activeTab === 'history' ? "flex flex-col" : "hidden")}>
                    <HistoryDashboard 
                      sessions={sessions}
                      userId={userId}
                      onReRunSession={(sess) => {
                        setActiveSessionId(sess.id || null);
                        if (sess.type === 'smart_crawler') setActiveTab('smart_crawler');
                        else if (sess.type === 'extractor' || sess.type === 'data_extractor') setActiveTab('extractor');
                        else if (sess.type === 'url_processor') setActiveTab('url_processor');
                        else if (sess.type === 'bulk') setActiveTab('bulk');
                        else if (sess.type === 'ai_chat') setActiveTab('ai_chat');
                        else setActiveTab('crawler');
                      }}
                      onDeleteSession={(id) => {
                        deleteDoc(doc(db, 'sessions', id)).catch(console.error);
                      }}
                      onTogglePinSession={togglePinSession}
                      onToggleArchiveSession={toggleArchiveSession}
                      onBulkDeleteSessions={(ids) => {
                        const promises = ids.map(id => deleteDoc(doc(db, 'sessions', id)));
                        Promise.all(promises).catch(console.error);
                      }}
                      onBulkArchiveSessions={(ids, archive) => {
                        const promises = ids.map(id => updateDoc(doc(db, 'sessions', id), { isArchived: archive }));
                        Promise.all(promises).catch(console.error);
                      }}
                      onRecovery={handleRecovery}
                    />
                  </div>

                  {/* YouTube Mode Tabs */}
                  <div className={cn("w-full h-full min-h-0", appMode === 'youtube' && ytActiveTab === 'search' ? "flex flex-col" : "hidden")}>
                    <YouTubeSearch 
                      key={`yt-search-${sessionKey}`}
                    />
                  </div>

                  <div className={cn("w-full h-full min-h-0", appMode === 'youtube' && ytActiveTab === 'analyzer' ? "flex flex-col" : "hidden")}>
                    <YouTubeAnalyzer 
                      key={`yt-analyzer-${sessionKey}`}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Mobile Explore Destination Popover Menu */}
        {mobileExploreMenuOpen && (
          <div className="md:hidden fixed inset-0 z-50 bg-black/40 flex flex-col justify-end" onClick={() => setMobileExploreMenuOpen(false)}>
            <div 
              className="bg-white dark:bg-[#1F2420] border-t border-[#DCE2DC] dark:border-[#3A443D] rounded-t-2xl p-4 shadow-2xl animate-in slide-in-from-bottom-5 duration-200"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-3 mb-2 border-b border-[#DCE2DC] dark:border-[#3A443D]">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#287653] dark:text-[#75B992]" />
                  <span className="font-semibold text-sm text-[#202522] dark:text-[#F0F2EF]">Explore Tools</span>
                </div>
                <button 
                  onClick={() => setMobileExploreMenuOpen(false)}
                  className="p-1 rounded-lg text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('extractor');
                    setAppMode('general');
                    setMobileExploreMenuOpen(false);
                  }}
                  className={cn(
                    "min-h-[48px] p-2.5 rounded-xl border flex items-center gap-2 text-xs font-medium transition-all text-left",
                    activeTab === 'extractor' 
                      ? "border-[#287653] bg-[#287653]/10 text-[#287653] dark:text-[#75B992]" 
                      : "border-[#DCE2DC] dark:border-[#3A443D] bg-zinc-50/50 dark:bg-zinc-800/40 text-zinc-700 dark:text-zinc-300"
                  )}
                >
                  <Layers className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <div>
                    <span className="block font-semibold">Extractor</span>
                    <span className="text-[10px] text-zinc-400">Deep link analysis</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('data_extractor');
                    setAppMode('general');
                    setMobileExploreMenuOpen(false);
                  }}
                  className={cn(
                    "min-h-[48px] p-2.5 rounded-xl border flex items-center gap-2 text-xs font-medium transition-all text-left",
                    activeTab === 'data_extractor' 
                      ? "border-[#287653] bg-[#287653]/10 text-[#287653] dark:text-[#75B992]" 
                      : "border-[#DCE2DC] dark:border-[#3A443D] bg-zinc-50/50 dark:bg-zinc-800/40 text-zinc-700 dark:text-zinc-300"
                  )}
                >
                  <FileText className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400" />
                  <div>
                    <span className="block font-semibold">Local Extractor</span>
                    <span className="text-[10px] text-zinc-400">HTML parser</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('url_processor');
                    setAppMode('general');
                    setMobileExploreMenuOpen(false);
                  }}
                  className={cn(
                    "min-h-[48px] p-2.5 rounded-xl border flex items-center gap-2 text-xs font-medium transition-all text-left",
                    activeTab === 'url_processor' 
                      ? "border-[#287653] bg-[#287653]/10 text-[#287653] dark:text-[#75B992]" 
                      : "border-[#DCE2DC] dark:border-[#3A443D] bg-zinc-50/50 dark:bg-zinc-800/40 text-zinc-700 dark:text-zinc-300"
                  )}
                >
                  <Settings2 className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div>
                    <span className="block font-semibold">URL Processor</span>
                    <span className="text-[10px] text-zinc-400">Clean & sanitize</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('bulk');
                    setAppMode('general');
                    setMobileExploreMenuOpen(false);
                  }}
                  className={cn(
                    "min-h-[48px] p-2.5 rounded-xl border flex items-center gap-2 text-xs font-medium transition-all text-left",
                    activeTab === 'bulk' 
                      ? "border-[#287653] bg-[#287653]/10 text-[#287653] dark:text-[#75B992]" 
                      : "border-[#DCE2DC] dark:border-[#3A443D] bg-zinc-50/50 dark:bg-zinc-800/40 text-zinc-700 dark:text-zinc-300"
                  )}
                >
                  <DownloadCloud className="w-4 h-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  <div>
                    <span className="block font-semibold">Bulk Fetch</span>
                    <span className="text-[10px] text-zinc-400">Multi-page fetch</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('file_merge');
                    setAppMode('general');
                    setMobileExploreMenuOpen(false);
                  }}
                  className={cn(
                    "min-h-[48px] p-2.5 rounded-xl border flex items-center gap-2 text-xs font-medium transition-all text-left",
                    activeTab === 'file_merge' 
                      ? "border-[#287653] bg-[#287653]/10 text-[#287653] dark:text-[#75B992]" 
                      : "border-[#DCE2DC] dark:border-[#3A443D] bg-zinc-50/50 dark:bg-zinc-800/40 text-zinc-700 dark:text-zinc-300"
                  )}
                >
                  <Merge className="w-4 h-4 shrink-0 text-cyan-600 dark:text-cyan-400" />
                  <div>
                    <span className="block font-semibold">File Merge</span>
                    <span className="text-[10px] text-zinc-400">Combine exports</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('scheduler');
                    setAppMode('general');
                    setMobileExploreMenuOpen(false);
                  }}
                  className={cn(
                    "min-h-[48px] p-2.5 rounded-xl border flex items-center gap-2 text-xs font-medium transition-all text-left",
                    activeTab === 'scheduler' 
                      ? "border-[#287653] bg-[#287653]/10 text-[#287653] dark:text-[#75B992]" 
                      : "border-[#DCE2DC] dark:border-[#3A443D] bg-zinc-50/50 dark:bg-zinc-800/40 text-zinc-700 dark:text-zinc-300"
                  )}
                >
                  <CalendarClock className="w-4 h-4 shrink-0 text-purple-600 dark:text-purple-400" />
                  <div>
                    <span className="block font-semibold">Scheduler</span>
                    <span className="text-[10px] text-zinc-400">Recurring cron</span>
                  </div>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 4-Destination Primary Mobile Bottom Navigation Bar */}
        <nav 
          aria-label="Mobile Navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#1F2420]/95 backdrop-blur-md border-t border-[#DCE2DC] dark:border-[#3A443D] px-2 py-1 flex items-center justify-around shadow-[0_-2px_10px_rgba(0,0,0,0.05)] pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        >
          {/* Destination 1: Crawl (48x48dp touch target) */}
          <button
            type="button"
            onClick={() => {
              if (activeTab === 'crawler') {
                setActiveTab('smart_crawler');
              } else {
                setActiveTab('crawler');
              }
              setAppMode('general');
            }}
            className={cn(
              "min-h-[48px] min-w-[48px] px-2 py-1 flex-1 flex flex-col items-center justify-center gap-1 rounded-xl transition-all text-[11px] font-medium active:scale-95",
              (activeTab === 'crawler' || activeTab === 'smart_crawler') && appMode === 'general'
                ? "text-[#287653] dark:text-[#75B992] font-semibold bg-[#287653]/10"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
            )}
            title="Crawl Destination"
          >
            {activeTab === 'smart_crawler' ? <Brain className="w-5 h-5" /> : <Globe className="w-5 h-5" />}
            <span>{activeTab === 'smart_crawler' ? 'Smart' : 'Crawl'}</span>
          </button>

          {/* Destination 2: Explore (48x48dp touch target) */}
          <button
            type="button"
            onClick={() => setMobileExploreMenuOpen(prev => !prev)}
            className={cn(
              "min-h-[48px] min-w-[48px] px-2 py-1 flex-1 flex flex-col items-center justify-center gap-1 rounded-xl transition-all text-[11px] font-medium active:scale-95 relative",
              ['extractor', 'data_extractor', 'url_processor', 'bulk', 'file_merge'].includes(activeTab) && appMode === 'general'
                ? "text-[#287653] dark:text-[#75B992] font-semibold bg-[#287653]/10"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
            )}
            title="Explore Tools"
          >
            <Layers className="w-5 h-5" />
            <span>Explore</span>
          </button>

          {/* Destination 3: Sessions (48x48dp touch target) */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('history');
              setAppMode('general');
            }}
            className={cn(
              "min-h-[48px] min-w-[48px] px-2 py-1 flex-1 flex flex-col items-center justify-center gap-1 rounded-xl transition-all text-[11px] font-medium active:scale-95",
              (activeTab === 'history' || activeTab === 'scheduler') && appMode === 'general'
                ? "text-[#287653] dark:text-[#75B992] font-semibold bg-[#287653]/10"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
            )}
            title="Sessions & History"
          >
            <History className="w-5 h-5" />
            <span>Sessions</span>
          </button>

          {/* Destination 4: Intelligence (48x48dp touch target) */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('ai_chat');
              setAppMode('general');
            }}
            className={cn(
              "min-h-[48px] min-w-[48px] px-2 py-1 flex-1 flex flex-col items-center justify-center gap-1 rounded-xl transition-all text-[11px] font-medium active:scale-95",
              activeTab === 'ai_chat' && appMode === 'general'
                ? "text-[#287653] dark:text-[#75B992] font-semibold bg-[#287653]/10"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
            )}
            title="Intelligence Assistant"
          >
            <Sparkles className="w-5 h-5" />
            <span>Intelligence</span>
          </button>
        </nav>
      </div>
      <GlobalScrollButtons />
      <InfoModal isOpen={infoModalOpen} onClose={() => setInfoModalOpen(false)} sessions={sessions} />
      <SessionNotesModal
        isOpen={!!selectedNotesSession}
        onClose={() => setSelectedNotesSession(null)}
        session={selectedNotesSession}
        userId={userId}
      />
      <SettingsMcpModal
        isOpen={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        userId={userId}
        credentials={mcpCredentials}
        onCredentialsChange={setMcpCredentials}
        onImportAgentSession={handleImportAgentSession}
        onForceSyncSessions={() => syncSessionsToMcp(sessions)}
      />
    </div>
  );
}
