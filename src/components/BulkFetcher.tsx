import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { AlertTriangle, CheckCircle, Download, FileText, FileX, Globe, Key, Layers, Loader2, Play, Settings2, Square, Upload, X } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fetchWithRetry } from '../lib/api';
import { db, Session } from '../lib/firebase';
import { cn, truncateForFirestore } from '../lib/utils';
import { SessionNotesModal } from './SessionNotesModal';

interface BulkFetcherProps {
  session?: Session | null;
  userId: string | null;
  onSessionCreated?: (id: string) => void;
}

export default function BulkFetcher({ session, userId, onSessionCreated }: BulkFetcherProps) {
  const [inputUrls, setInputUrls] = useState('');
  const [customHeadersText, setCustomHeadersText] = useState('');
  const [isFetching, setIsFetching] = useState(false);
  const [results, setResults] = useState<{ url: string; content: string; category: string }[]>([]);
  const [authRequired, setAuthRequired] = useState<{ url: string; status: number }[]>([]);
  const [ignored, setIgnored] = useState<{ url: string; reason: string }[]>([]);
  
  const [logs, setLogs] = useState<{ time: string; message: string; type?: 'error' | 'success' | 'info' | 'warning' }[]>([]);
  const [progress, setProgress] = useState({ processed: 0, total: 0 });
  const [currentProcessingUrl, setCurrentProcessingUrl] = useState('');
  const [fetchStartTime, setFetchStartTime] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [notesModalOpen, setNotesModalOpen] = useState(false);
  const [error, setError] = useState('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const [visibleResultCount, setVisibleResultCount] = useState(100);
  const [mobileTab, setMobileTab] = useState<'config' | 'results'>('config');
  const [diagTab, setDiagTab] = useState<'logs' | 'auth' | 'ignored'>('logs');

  const [attachedFiles, setAttachedFiles] = useState<{name: string, content: string}[]>([]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    
    Array.from(files).forEach(file => {
      const reader = new FileReader();
      reader.onload = (event) => {
        const text = event.target?.result as string;
        if (text) {
          setAttachedFiles(prev => [...prev, { name: file.name, content: text }]);
        }
      };
      reader.readAsText(file);
    });
    e.target.value = '';
  };
  
  const removeAttachedFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };

  const abortControllerRef = useRef<AbortController | null>(null);
  const logsEndRef = useRef<HTMLDivElement>(null);

  const resultsRef = useRef<{ url: string; content: string; category: string }[]>([]);
  const logsRef = useRef<{ time: string; message: string; type?: 'error' | 'success' | 'info' | 'warning' }[]>([]);

  const isFetchingRef = useRef(false);
  isFetchingRef.current = isFetching;

  const loadedSessionIdRef = useRef<string | null>(null);

  // Load session data if available with hydration protection
  useEffect(() => {
    if (isFetchingRef.current) {
      return;
    }
    if (session) {
      if (!session.type || session.type === 'bulk') {
        const rawResults = Array.isArray(session.results) ? session.results : [];
        
        // If this session is already loaded in-memory, protect complete in-memory crawl results
        // from being overwritten by a stale or truncated Firestore onSnapshot
        if (loadedSessionIdRef.current === session.id && resultsRef.current.length > 0) {
          return;
        }

        loadedSessionIdRef.current = session.id || null;

        const sanitizedResults = rawResults.map((r: any) => {
          if (typeof r === 'string') {
            return { url: r, content: '', category: 'General' };
          }
          return {
            url: typeof r?.url === 'string' ? r.url : String(r?.url || ''),
            content: typeof r?.content === 'string' ? r.content : String(r?.content || ''),
            category: typeof r?.category === 'string' ? r.category : 'General'
          };
        }).filter((r: any) => Boolean(r.url));

        setResults(sanitizedResults);
        setLogs(session.logs || []);
        resultsRef.current = sanitizedResults;
        logsRef.current = session.logs || [];
      } else {
        loadedSessionIdRef.current = null;
        setResults([]);
        setLogs([]);
        resultsRef.current = [];
        logsRef.current = [];
      }
    } else {
      loadedSessionIdRef.current = null;
      setResults([]);
      setLogs([]);
      resultsRef.current = [];
      logsRef.current = [];
      setInputUrls('');
    }
  }, [session]);

  // Track elapsed time during fetching
  useEffect(() => {
    let interval: any = null;
    if (isFetching && fetchStartTime) {
      interval = setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - fetchStartTime) / 1000));
      }, 500);
    } else if (!isFetching) {
      if (interval) clearInterval(interval);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isFetching, fetchStartTime]);

  const saveToFirebase = async (currentResults: any[], currentLogs: any[]) => {
    if (!userId) return;
    
    setSaveStatus('saving');
    try {
      if (session?.id) {
        // Update existing session
        const dataToUpdate = truncateForFirestore({
          results: currentResults,
          logs: currentLogs,
        });
        await updateDoc(doc(db, 'sessions', session.id), {
          ...dataToUpdate,
          updatedAt: serverTimestamp()
        });
        setSaveStatus('saved');
      } else if (currentResults.length > 0 && onSessionCreated) {
        // Create new session
        const newSessionId = `session_${Date.now()}`;
        const firstCategory = currentResults[0]?.category || 'Bulk';
        
        const dataToSave = truncateForFirestore({
          userId,
          type: 'bulk',
          title: `Bulk Fetch: ${firstCategory}`,
          results: currentResults,
          logs: currentLogs,
        });
        
        await setDoc(doc(db, 'sessions', newSessionId), {
          ...dataToSave,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        loadedSessionIdRef.current = newSessionId;
        onSessionCreated(newSessionId);
        setSaveStatus('saved');
      } else {
        setSaveStatus('idle');
      }
    } catch (err) {
      console.error('Failed to save session:', err);
      setSaveStatus('error');
    }
    
    setTimeout(() => {
      if (saveStatus !== 'error') setSaveStatus('idle');
    }, 3000);
  };


  const [isAutoScrollEnabled, setIsAutoScrollEnabled] = useState(true);

  const handleLogsScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 60;
    setIsAutoScrollEnabled(isAtBottom);
  };

  const logsContainerRef = useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (isAutoScrollEnabled && logsContainerRef.current) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
    }
  }, [logs, isAutoScrollEnabled]);

  const addLog = (message: string, type: 'error' | 'success' | 'info' | 'warning' = 'info') => {
    const newLog = { time: new Date().toLocaleTimeString(), message, type };
    setLogs(prev => [...prev, newLog]);
    logsRef.current.push(newLog);
  };

  const handleStart = async () => {
    // Extract URLs from input by line
    let combinedText = inputUrls;
    if (attachedFiles.length > 0) {
      combinedText += '\n' + attachedFiles.map(f => f.content).join('\n');
      setAttachedFiles([]); // Clear after starting
    }

    const lines = combinedText.split('\n');
    let urlsToFetch = Array.from(new Set(lines
      .map(u => u.trim())
      .filter(u => u.length > 0)
      .map(u => {
        let url = u;
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
          url = 'https://' + url;
        }
        return url;
      })
    ));

    if (urlsToFetch.length === 0) {
      setError('No valid URLs found in the input.');
      return;
    }

    // Parse custom headers
    let customHeaders: Record<string, string> = {};
    if (customHeadersText.trim()) {
      const lines = customHeadersText.split('\n');
      for (const line of lines) {
        const separatorIdx = line.indexOf(':');
        if (separatorIdx > 0) {
          const key = line.slice(0, separatorIdx).trim();
          const val = line.slice(separatorIdx + 1).trim();
          if (key && val) customHeaders[key] = val;
        }
      }
    }

    setError('');
    setResults([]);
    setAuthRequired([]);
    setIgnored([]);
    setLogs([]);
    resultsRef.current = [];
    logsRef.current = [];
    setProgress({ processed: 0, total: urlsToFetch.length });
    setFetchStartTime(Date.now());
    setElapsedSeconds(0);
    setCurrentProcessingUrl(urlsToFetch[0] || '');
    setIsFetching(true);
    setMobileTab('results');
    addLog(`Starting extraction for ${urlsToFetch.length} URLs...`, 'info');

    abortControllerRef.current = new AbortController();

    try {
      const response = await fetchWithRetry('/api/fetch-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: urlsToFetch, customHeaders }),
        signal: abortControllerRef.current.signal,
      });

      if (!response.body) throw new Error('ReadableStream not yet supported in this browser.');
      
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      
      let buffer = '';
      
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        
        buffer += decoder.decode(value, { stream: true });
        
        const lines = buffer.split('\n\n');
        buffer = lines.pop() || ''; // Keep the incomplete line in the buffer
        
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const dataStr = line.slice(6);
            if (!dataStr) continue;
            
            try {
              const data = JSON.parse(dataStr);
              
              if (data.type === 'progress') {
                setProgress({ processed: data.processed, total: data.total });
                if (data.currentUrl) setCurrentProcessingUrl(data.currentUrl);
              } else if (data.type === 'content') {
                setCurrentProcessingUrl(data.url);
                const newResult = { url: data.url, content: data.content, category: data.category };
                setResults(prev => [...prev, newResult]);
                resultsRef.current.push(newResult);
                addLog(`Success (${data.category}): ${data.url}`, 'success');
              } else if (data.type === 'auth_required') {
                setCurrentProcessingUrl(data.url);
                setAuthRequired(prev => [...prev, { url: data.url, status: data.status }]);
                addLog(`Auth Required (${data.status}): ${data.url}`, 'warning');
              } else if (data.type === 'ignored') {
                setCurrentProcessingUrl(data.url);
                setIgnored(prev => [...prev, { url: data.url, reason: data.reason }]);
                addLog(`Ignored: ${data.url} - ${data.reason}`, 'info');
              } else if (data.type === 'error') {
                if (data.url) setCurrentProcessingUrl(data.url);
                setIgnored(prev => [...prev, { url: data.url, reason: data.error }]);
                addLog(`Failed: ${data.url} - ${data.error}`, 'error');
              } else if (data.type === 'done') {
                setCurrentProcessingUrl('');
                addLog('Extraction completed.', 'info');
              }
            } catch (err) {
              console.error('Failed to parse SSE data', err);
            }
          }
        }
      }
    } catch (err: any) {
      if (err.name === 'AbortError') {
        addLog('Extraction stopped by user.', 'info');
      } else {
        addLog(`Connection error: ${err.message}`, 'error');
        setError('Connection lost or server error occurred.');
      }
    } finally {
      setIsFetching(false);
      abortControllerRef.current = null;
      if (resultsRef.current.length > 0) {
        saveToFirebase(resultsRef.current, logsRef.current);
      }
    }
  };

  const handleStop = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
  };

  const removeDuplicates = async () => {
    if (results.length === 0) return;
    const uniqueMap = new Map<string, { url: string; content: string; category: string }>();
    results.forEach(r => {
      if (!uniqueMap.has(r.url)) {
        uniqueMap.set(r.url, r);
      }
    });
    
    const uniqueResults = Array.from(uniqueMap.values());
    const duplicatesRemoved = results.length - uniqueResults.length;
    
    if (duplicatesRemoved > 0) {
      setResults(uniqueResults);
      resultsRef.current = uniqueResults;
      addLog(`Removed ${duplicatesRemoved} duplicate URL(s).`, 'info');
      
      if (session?.id) {
        try {
          const dataToUpdate = truncateForFirestore({ results: uniqueResults });
          await updateDoc(doc(db, 'sessions', session.id), {
            ...dataToUpdate,
            updatedAt: serverTimestamp()
          });
        } catch (e) {
          console.error("Failed to update session after removing duplicates", e);
        }
      }
    } else {
      addLog('No duplicates found.', 'info');
    }
  };

  const downloadCategory = (category: string) => {
    const categoryResults = results.filter(r => (r.category || 'General') === category);
    if (categoryResults.length === 0) return;
    
    let fileName = `extracted_${category.toLowerCase()}_data.txt`;

    let content = ``;
    categoryResults.forEach((item) => {
      content += `${item.url}\n`;
      content += `${item.content}\n\n`;
      content += `========================================\n\n`;
    });

    const blob = new Blob([content], { type: 'text/plain' });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(href);
  };

  const categories = useMemo(() => {
    return Array.from(new Set(results.map(r => r.category || 'General'))).sort();
  }, [results]);

  return (
    <div className="w-full flex-1 min-h-0 flex flex-col bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden">
      {/* Mobile / Tablet Switcher (< 1024px) */}
      <div className="lg:hidden flex items-center p-1.5 bg-white dark:bg-[#1F2420] border-b border-[#DCE2DC] dark:border-[#3A443D] gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setMobileTab('config')}
          className={cn(
            "flex-1 min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap px-3",
            mobileTab === 'config'
              ? "bg-[#287653] text-white shadow-xs"
              : "bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white"
          )}
        >
          <Settings2 className="w-4 h-4 shrink-0" />
          <span>Configure & Run</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('results')}
          className={cn(
            "flex-1 min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap px-3",
            mobileTab === 'results'
              ? "bg-[#287653] text-white shadow-xs"
              : "bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white"
          )}
        >
          <Globe className="w-4 h-4 shrink-0" />
          <span>Results & Logs</span>
          {results.length > 0 && (
            <span className={cn(
              "px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums",
              mobileTab === 'results' ? "bg-white/20 text-white" : "bg-[#287653] text-white"
            )}>
              {results.length}
            </span>
          )}
        </button>
      </div>

      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* Left Column: Input Config */}
        <div className={cn(
          "w-full lg:w-[330px] xl:w-[360px] lg:border-r border-[#DCE2DC] dark:border-[#3A443D] bg-white dark:bg-[#1F2420] flex-col shrink-0 flex-1 lg:flex-none min-h-0",
          mobileTab === 'config' ? 'flex' : 'hidden lg:flex'
        )}>
          <div className="p-4 border-b border-[#DCE2DC] dark:border-[#3A443D] flex-none flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#287653] dark:text-[#75B992]" />
                Bulk Extractor
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                Fetch multiple URLs concurrently and group extracted content by category.
              </p>
            </div>
            {session && (
              <button
                type="button"
                onClick={() => setNotesModalOpen(true)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#DCE2DC] dark:border-[#3A443D] bg-[#F0F2EF] dark:bg-[#262D28] hover:bg-zinc-200/70 dark:hover:bg-zinc-700/60 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-colors shrink-0 whitespace-nowrap"
                title="Session Rich-Text Notes"
              >
                <FileText className={cn("w-3.5 h-3.5", session.notes ? "text-amber-500" : "text-zinc-400")} />
                <span>Notes</span>
              </button>
            )}
          </div>

          <div className="flex-1 p-4 overflow-y-auto space-y-4 custom-scrollbar">
            <div>
              <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1 flex items-center gap-2">
                <Key className="w-3.5 h-3.5 text-zinc-400" />
                Header Injection (Optional)
              </label>
              <p className="text-[11px] text-zinc-500 mb-2">
                One header per line in <code>Header-Name: Value</code> format.
              </p>
              <textarea 
                placeholder="Example:&#10;Authorization: Bearer token&#10;Cookie: session_id=123"
                value={customHeadersText}
                onChange={(e) => setCustomHeadersText(e.target.value)}
                disabled={isFetching}
                className="w-full h-24 bg-[#F7F8F6] dark:bg-[#171B18] text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#287653]/40 resize-none font-mono custom-scrollbar"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-zinc-400" />
                  Target URLs (One per line)
                </label>
                <label className="cursor-pointer flex items-center gap-1.5 text-[11px] text-[#287653] hover:text-[#216345] dark:text-[#75B992] font-medium whitespace-nowrap">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload File(s)</span>
                  <input 
                    type="file" 
                    multiple 
                    className="hidden" 
                    onChange={handleFileUpload} 
                  />
                </label>
              </div>
              {attachedFiles.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-2">
                  {attachedFiles.map((file, idx) => (
                    <div key={`bulk-file-${file.name}-${idx}`} className="flex items-center gap-1.5 bg-[#287653]/10 text-[#287653] dark:text-[#75B992] px-2.5 py-1 rounded-lg border border-[#287653]/20 text-xs">
                      <FileText className="w-3 h-3 shrink-0" />
                      <span className="max-w-[120px] truncate">{file.name}</span>
                      <button 
                        type="button" 
                        onClick={() => removeAttachedFile(idx)}
                        className="hover:opacity-75"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <textarea 
                placeholder="https://example.com/api/data&#10;https://example.com/posts"
                value={inputUrls}
                onChange={(e) => setInputUrls(e.target.value)}
                disabled={isFetching}
                className="w-full h-40 bg-[#F7F8F6] dark:bg-[#171B18] text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#287653]/40 resize-none font-mono custom-scrollbar"
              />
              {error && <p className="text-red-500 text-xs mt-1.5">{error}</p>}
            </div>
          </div>

          {/* Left Footer CTA */}
          <div className="p-3.5 sm:p-4 border-t border-[#DCE2DC] dark:border-[#3A443D] bg-white dark:bg-[#1F2420] shrink-0 space-y-2">
            {isFetching && (
              <div className="lg:hidden flex items-center justify-between px-3 py-2 rounded-xl bg-[#F0F2EF] dark:bg-[#262D28] text-xs">
                <span className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                  {progress.processed} / {progress.total} processed
                </span>
                <button
                  type="button"
                  onClick={() => setMobileTab('results')}
                  className="text-[#287653] dark:text-[#75B992] font-semibold whitespace-nowrap"
                >
                  View Output
                </button>
              </div>
            )}
            {!isFetching ? (
              <button 
                onClick={handleStart}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-[#287653] hover:bg-[#216345] text-white text-sm font-semibold py-2.5 rounded-xl transition-all shadow-xs active:scale-[0.98]"
              >
                <Play className="w-4 h-4 fill-current" />
                Start Extraction
              </button>
            ) : (
              <button 
                onClick={handleStop}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 text-white text-sm font-semibold py-2.5 rounded-xl transition-all shadow-xs active:scale-[0.98]"
              >
                <Square className="w-4 h-4 fill-current" />
                Stop Processing
              </button>
            )}
          </div>
        </div>

        {/* Right Column: Progress, Results & Diagnostics */}
        <div className={cn(
          "flex-1 flex-col min-w-0 min-h-0 bg-[#F7F8F6] dark:bg-[#171B18] overflow-y-auto lg:overflow-hidden p-3 sm:p-4 lg:p-5 gap-3 sm:gap-4",
          mobileTab === 'results' ? 'flex' : 'hidden lg:flex'
        )}>
          
          {/* Unified Progress Telemetry Strip */}
          {(isFetching || progress.total > 0) && (
            <div className="bg-white dark:bg-[#1F2420] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl p-3.5 space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className={cn(
                    "w-8 h-8 rounded-lg flex items-center justify-center shrink-0",
                    isFetching ? "bg-[#287653]/10 text-[#287653] dark:text-[#75B992]" : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  )}>
                    {isFetching ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h4 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                        {isFetching ? 'Processing Bulk Batch' : 'Batch Completed'}
                      </h4>
                      <span className="text-[11px] font-mono tabular-nums font-semibold px-2 py-0.5 rounded-md bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-700 dark:text-zinc-300">
                        {progress.processed} / {progress.total}
                      </span>
                    </div>
                    {currentProcessingUrl && isFetching ? (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-md font-mono mt-0.5">
                        {currentProcessingUrl}
                      </p>
                    ) : (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                        Extracted {results.length} item{results.length === 1 ? '' : 's'} across {categories.length} categor{categories.length === 1 ? 'y' : 'ies'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                    <span className="text-[#287653] dark:text-[#75B992] font-semibold flex items-center gap-1" title="Valid Links">
                      <CheckCircle className="w-3.5 h-3.5" />
                      {results.length}
                    </span>
                    {authRequired.length > 0 && (
                      <span className="text-amber-600 dark:text-amber-400 font-semibold flex items-center gap-1" title="Auth Required">
                        <Key className="w-3.5 h-3.5" />
                        {authRequired.length}
                      </span>
                    )}
                    {ignored.length > 0 && (
                      <span className="text-zinc-500 dark:text-zinc-400 font-semibold flex items-center gap-1" title="Ignored / Errors">
                        <FileX className="w-3.5 h-3.5" />
                        {ignored.length}
                      </span>
                    )}
                  </div>

                  <div className="text-right pl-2 border-l border-[#DCE2DC] dark:border-[#3A443D] font-mono tabular-nums">
                    <span className="text-sm font-bold text-[#287653] dark:text-[#75B992]">
                      {progress.total > 0 ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0}%
                    </span>
                    {elapsedSeconds > 0 && (
                      <div className="text-[10px] text-zinc-400">
                        {Math.floor(elapsedSeconds / 60)}:{(elapsedSeconds % 60).toString().padStart(2, '0')}s
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="w-full bg-[#F0F2EF] dark:bg-[#262D28] rounded-full h-2 overflow-hidden">
                <div 
                  className="bg-[#287653] dark:bg-[#75B992] h-full rounded-full transition-all duration-300"
                  style={{ width: `${progress.total > 0 ? Math.max(isFetching ? 3 : 0, Math.min(100, (progress.processed / progress.total) * 100)) : 0}%` }}
                />
              </div>
            </div>
          )}
          
          {/* Valid Data Links */}
          <div className="flex-1 min-h-[240px] flex flex-col border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl overflow-hidden bg-white dark:bg-[#1F2420]">
            <div className="px-4 py-2.5 border-b border-[#DCE2DC] dark:border-[#3A443D] bg-[#F0F2EF]/60 dark:bg-[#262D28]/60 flex items-center gap-2 flex-none">
              <CheckCircle className="w-4 h-4 text-[#287653] dark:text-[#75B992] shrink-0" />
              <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                Valid Data Links (<span className="font-mono tabular-nums">{results.length}</span>)
              </h3>
              {results.length > 0 && (
                <button 
                  onClick={removeDuplicates}
                  disabled={isFetching}
                  className="ml-auto flex items-center gap-1.5 text-[11px] font-semibold bg-white dark:bg-[#1F2420] hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 px-2.5 py-1 rounded-lg transition-colors border border-[#DCE2DC] dark:border-[#3A443D] disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Deduplicate
                </button>
              )}
              {isFetching && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#287653] dark:text-[#75B992] ml-2 shrink-0" />}
            </div>
            
            <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-5 custom-scrollbar">
              {categories.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full min-h-[160px] py-8 text-center">
                  <p className="text-zinc-500 dark:text-zinc-400 text-sm font-medium">No valid data extracted yet.</p>
                  <p className="text-zinc-400 dark:text-zinc-500 text-xs mt-1">Add target URLs and click Start Extraction.</p>
                </div>
              ) : (
                categories.map((cat, catIdx) => (
                  <div key={`bulk-cat-${cat}-${catIdx}`} className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold bg-[#287653]/10 text-[#287653] dark:text-[#75B992] px-2.5 py-1 rounded-lg w-fit font-mono tabular-nums">
                        {cat} ({results.filter(r => (r.category || 'General') === cat).length})
                      </h4>
                      <button
                        onClick={() => downloadCategory(cat)}
                        className="flex items-center gap-1.5 text-[11px] font-semibold bg-[#F0F2EF] hover:bg-zinc-200 dark:bg-[#262D28] dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 px-2.5 py-1 rounded-lg transition-colors border border-[#DCE2DC] dark:border-[#3A443D] whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download Merged File
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {results.filter(r => (r.category || 'General') === cat).slice(0, visibleResultCount).map((item, idx) => (
                        <div key={`bulk-res-${cat}-${item.url || idx}-${idx}`} className="flex flex-col bg-[#F7F8F6] dark:bg-[#171B18] p-2.5 rounded-xl border border-[#DCE2DC] dark:border-[#3A443D]">
                          <span className="text-[11px] font-semibold text-[#287653] dark:text-[#75B992] truncate">{item.url}</span>
                          <span className="text-[10px] text-zinc-500 dark:text-zinc-400 truncate mt-1 bg-white dark:bg-[#1F2420] px-2 py-1 rounded border border-[#DCE2DC]/60 dark:border-[#3A443D]/60 font-mono">
                            {(item.content || '').substring(0, 120)}...
                          </span>
                        </div>
                      ))}
                    </div>
                    {results.filter(r => (r.category || 'General') === cat).length > visibleResultCount && (
                      <div className="flex items-center justify-center gap-4 py-2 mt-2">
                        <button 
                          onClick={() => setVisibleResultCount(p => p + 50)}
                          className="text-xs font-medium text-[#287653] dark:text-[#75B992]"
                        >
                          Load More
                        </button>
                        <button 
                          onClick={() => setVisibleResultCount(results.length)}
                          className="text-xs font-medium text-[#287653] dark:text-[#75B992]"
                        >
                          Expand All
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Compact Diagnostics Panel (< xl uses clean tabs; xl+ uses 3-column grid) */}
          <div className="xl:hidden flex flex-col border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl overflow-hidden bg-white dark:bg-[#1F2420] h-[240px] shrink-0">
            <div className="px-2 py-1.5 border-b border-[#DCE2DC] dark:border-[#3A443D] bg-[#F0F2EF] dark:bg-[#262D28] flex items-center gap-1 overflow-x-auto no-scrollbar shrink-0">
              <button
                type="button"
                onClick={() => setDiagTab('logs')}
                className={cn(
                  "px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5",
                  diagTab === 'logs' ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-2xs" : "text-zinc-600 dark:text-zinc-400"
                )}
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>Logs ({logs.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setDiagTab('auth')}
                className={cn(
                  "px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5",
                  diagTab === 'auth' ? "bg-white dark:bg-[#1F2420] text-amber-600 dark:text-amber-400 shadow-2xs" : "text-zinc-600 dark:text-zinc-400"
                )}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Auth ({authRequired.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setDiagTab('ignored')}
                className={cn(
                  "px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5",
                  diagTab === 'ignored' ? "bg-white dark:bg-[#1F2420] text-zinc-900 dark:text-zinc-100 shadow-2xs" : "text-zinc-600 dark:text-zinc-400"
                )}
              >
                <FileX className="w-3.5 h-3.5" />
                <span>Ignored ({ignored.length})</span>
              </button>
            </div>
            {diagTab === 'logs' && (
              <div className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar font-mono text-[11px] bg-zinc-950 text-zinc-100">
                {logs.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-zinc-500 text-xs">Waiting for events...</div>
                ) : (
                  logs.map((log, i) => (
                    <div key={`bulk-mob-log-${log.time}-${i}`} className="flex gap-2">
                      <span className="text-zinc-500 shrink-0 tabular-nums">{log.time.split(' ')[0]}</span>
                      <span className={cn(
                        "break-all",
                        log.type === 'error' ? 'text-rose-400' :
                        log.type === 'warning' ? 'text-amber-400' :
                        log.type === 'success' ? 'text-emerald-400' : 'text-zinc-300'
                      )}>
                        {log.message}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
            {diagTab === 'auth' && (
              <div className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar">
                {authRequired.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-zinc-400 text-xs">No pending auth actions</div>
                ) : (
                  authRequired.map((item, idx) => (
                    <div key={`bulk-mob-auth-${item.url}-${idx}`} className="text-xs flex items-center gap-2 bg-amber-50/40 dark:bg-amber-950/10 p-1.5 rounded-lg border border-amber-200/40">
                      <span className="text-amber-600 dark:text-amber-400 font-bold font-mono text-[10px] bg-amber-100 dark:bg-amber-950/50 px-1.5 py-0.5 rounded shrink-0">{item.status}</span>
                      <span className="text-zinc-600 dark:text-zinc-400 truncate text-[11px] font-mono">{item.url}</span>
                    </div>
                  ))
                )}
              </div>
            )}
            {diagTab === 'ignored' && (
              <div className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar">
                {ignored.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-zinc-400 text-xs">No ignored URLs</div>
                ) : (
                  ignored.map((item, idx) => (
                    <div key={`bulk-mob-ign-${item.url}-${idx}`} className="text-xs flex flex-col p-1.5 bg-[#F7F8F6] dark:bg-[#171B18] rounded-lg border border-[#DCE2DC] dark:border-[#3A443D]">
                      <span className="text-zinc-700 dark:text-zinc-300 truncate text-[11px] font-mono">{item.url}</span>
                      <span className="text-red-500 dark:text-red-400 text-[10px] mt-0.5 font-mono">{item.reason}</span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Desktop xl+: 3-Panel Diagnostics Grid */}
          <div className="hidden xl:grid xl:grid-cols-3 gap-4 h-[230px] shrink-0 min-h-0">
            
            {/* Auth Required Links */}
            <div className="flex flex-col border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl overflow-hidden bg-white dark:bg-[#1F2420] min-h-0">
              <div className="px-3.5 py-2 border-b border-[#DCE2DC] dark:border-[#3A443D] bg-amber-50/50 dark:bg-amber-950/10 flex items-center gap-2 flex-none">
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                <h3 className="text-xs font-semibold text-amber-800 dark:text-amber-400 whitespace-nowrap">
                  Auth Required (<span className="font-mono tabular-nums">{authRequired.length}</span>)
                </h3>
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar">
                {authRequired.length === 0 ? (
                  <div className="h-full flex items-center justify-center">
                    <p className="text-zinc-400 dark:text-zinc-500 text-xs">No pending auth actions</p>
                  </div>
                ) : (
                  authRequired.map((item, idx) => (
                    <div key={`bulk-auth-${item.url}-${item.status}-${idx}`} className="text-xs flex items-center gap-2 bg-amber-50/30 dark:bg-amber-950/5 p-1.5 rounded-lg border border-amber-100/20">
                      <span className="text-amber-600 dark:text-amber-400 font-bold font-mono text-[10px] bg-amber-100 dark:bg-amber-950/50 px-1.5 py-0.5 rounded shrink-0">{item.status}</span>
                      <span className="text-zinc-600 dark:text-zinc-400 truncate text-[11px] font-mono">{item.url}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Ignored/Empty Links */}
            <div className="flex flex-col border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl overflow-hidden bg-white dark:bg-[#1F2420] min-h-0">
              <div className="px-3.5 py-2 border-b border-[#DCE2DC] dark:border-[#3A443D] bg-[#F0F2EF]/60 dark:bg-[#262D28]/60 flex items-center gap-2 flex-none">
                <FileX className="w-4 h-4 text-zinc-500 shrink-0" />
                <h3 className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                  Ignored / Dead (<span className="font-mono tabular-nums">{ignored.length}</span>)
                </h3>
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar">
                {ignored.length === 0 ? (
                  <div className="h-full flex items-center justify-center">
                    <p className="text-zinc-400 dark:text-zinc-500 text-xs">No ignored URLs</p>
                  </div>
                ) : (
                  ignored.map((item, idx) => (
                    <div key={`bulk-ignored-${item.url}-${idx}`} className="text-xs flex flex-col p-1.5 bg-[#F7F8F6] dark:bg-[#171B18] rounded-lg border border-[#DCE2DC]/60 dark:border-[#3A443D]/60">
                      <span className="text-zinc-700 dark:text-zinc-300 truncate text-[11px] font-mono">{item.url}</span>
                      <span className="text-red-500 dark:text-red-400 text-[9px] mt-0.5 font-mono">{item.reason}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Live Logs */}
            <div className="flex flex-col border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl overflow-hidden bg-white dark:bg-[#1F2420] min-h-0">
              <div className="px-3.5 py-2 border-b border-[#DCE2DC] dark:border-[#3A443D] bg-[#F0F2EF]/60 dark:bg-[#262D28]/60 flex items-center gap-2 flex-none">
                <Settings2 className="w-4 h-4 text-zinc-500 shrink-0" />
                <h3 className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 whitespace-nowrap">Activity Logs</h3>
              </div>
              <div 
                className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar font-mono text-[10px] bg-zinc-950 text-zinc-100"
                onScroll={handleLogsScroll}
                ref={logsContainerRef}
              >
                {logs.length === 0 ? (
                  <div className="h-full flex items-center justify-center">
                    <p className="text-zinc-500 text-xs">Waiting for events...</p>
                  </div>
                ) : (
                  logs.map((log, i) => (
                    <div key={`bulk-log-${log.time}-${i}`} className="flex gap-2">
                      <span className="text-zinc-500 shrink-0 tabular-nums">{log.time.split(' ')[0]}</span>
                      <span className={cn(
                        "break-all",
                        log.type === 'error' ? 'text-rose-400' :
                        log.type === 'warning' ? 'text-amber-400' :
                        log.type === 'success' ? 'text-emerald-400' :
                        'text-zinc-300'
                      )}>
                        {log.message}
                      </span>
                    </div>
                  ))
                )}
                <div ref={logsEndRef} />
              </div>
            </div>

          </div>

        </div>
      </div>

      {/* Session Notes Modal */}
      <SessionNotesModal
        isOpen={notesModalOpen}
        onClose={() => setNotesModalOpen(false)}
        session={session || null}
        userId={userId}
      />
    </div>
  );
}
