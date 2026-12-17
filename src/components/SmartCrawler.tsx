import { addDoc, collection, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { AlertCircle, Brain, CheckCircle2, Copy, Download, FileText, Layers, Link as LinkIcon, Sparkles, Square, Terminal, Trash2, Upload } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { createEventSourceConnection, fetchWithRetry } from '../lib/api';
import { Session, db } from '../lib/firebase';
import { cleanAndSanitizeUrl, cn, extractSafeHostname, truncateForFirestore } from '../lib/utils';

interface CrawlResult {
  url: string;
  source: string;
  title?: string;
}

interface LogEntry {
  time: string;
  message: string;
}

interface SmartCrawlerProps {
  session: Session | null;
  userId: string | null;
  onSessionCreated: (id: string) => void;
}

export function SmartCrawler({ session, userId, onSessionCreated }: SmartCrawlerProps) {
  const [url, setUrl] = useState('');
  const [instruction, setInstruction] = useState('');
  const [maxPages, setMaxPages] = useState('20');
  const [maxDepth, setMaxDepth] = useState('2');
  const [crawlMode, setCrawlMode] = useState<'deep' | 'filter'>('deep');
  const [includePatterns, setIncludePatterns] = useState('');
  const [excludePatterns, setExcludePatterns] = useState('');
  const [includeDomains, setIncludeDomains] = useState('');
  const [excludeExtensions, setExcludeExtensions] = useState('');
  
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [isCrawling, setIsCrawling] = useState(false);
  const [results, setResults] = useState<CrawlResult[]>([]);
  const [statusMessage, setStatusMessage] = useState('Ready to crawl');
  const [error, setError] = useState('');
  const [copiedCategory, setCopiedCategory] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string>('');
  
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [stats, setStats] = useState({ pagesCrawled: 0, totalLinks: 0, errors: 0 });
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(new Set());
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [isAutoScrollEnabled, setIsAutoScrollEnabled] = useState(true);
  const [mobileTab, setMobileTab] = useState<'config' | 'results'>('config');
  const [rightPaneTab, setRightPaneTab] = useState<'guide' | 'logs'>('guide');

  const handleLogsScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 60;
    setIsAutoScrollEnabled(isAtBottom);
  };

  const removeFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };
  
  const eventSourceRef = useRef<{ close: () => void } | null>(null);
  const currentSessionRef = useRef<Session | null>(null);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const isCrawlingRef = useRef(false);

  useEffect(() => {
    if (session && session.id !== currentSessionRef.current?.id) {
      currentSessionRef.current = session;
      if (isCrawlingRef.current) {
        return;
      }
      if (!session.type || session.type === 'smart_crawler') {
        if (session.url) setUrl(session.url);
        if (session.instruction) setInstruction(session.instruction);
        if (session.results) {
          const safeResults = (session.results || []).map((r: any) => {
            if (typeof r === 'string') return { url: cleanAndSanitizeUrl(r), relevance: 'seed' };
            return {
              ...r,
              url: cleanAndSanitizeUrl(r?.url || '')
            };
          }).filter((r: any) => Boolean(r.url));
          setResults(safeResults);
        }
        if (session.logs) setLogs(session.logs);
        if (session.aiSummary) setAiSummary(session.aiSummary);
      } else {
        setUrl('');
        setInstruction('');
        setResults([]);
        setAiSummary('');
      }
      setError('');
    } else if (!session) {
      if (isCrawlingRef.current) {
        return;
      }
      currentSessionRef.current = null;
      setUrl('');
      setInstruction('');
      setResults([]);
      setAiSummary('');
      setLogs([]);
      setError('');
      setStats({ pagesCrawled: 0, totalLinks: 0, errors: 0 });
      setStatusMessage('Ready to crawl');
    }
  }, [session]);

  const resultsRef = useRef(results);
  useEffect(() => {
    resultsRef.current = results;
  }, [results]);

  const logsContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isAutoScrollEnabled && logsContainerRef.current) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
    }
  }, [logs, isAutoScrollEnabled]);

  const addLog = (message: string) => {
    setLogs(prev => [...prev, { time: new Date().toLocaleTimeString(), message }]);
  };

  const aiSummaryRef = useRef(aiSummary);
  useEffect(() => {
    aiSummaryRef.current = aiSummary;
  }, [aiSummary]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    
    const newFiles: File[] = [];
    for (let i = 0; i < files.length; i++) {
      newFiles.push(files[i]);
    }
    
    setAttachedFiles(prev => [...prev, ...newFiles]);
    
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleStart = async () => {
    if (!url.trim() && attachedFiles.length === 0) {
      setError('Please enter at least one URL or attach a file');
      return;
    }
    
    if (!instruction.trim()) {
      setError('Please provide an instruction for the AI');
      return;
    }

    setError('');
    setIsCrawling(true);
    isCrawlingRef.current = true;

    if (!session?.results) {
      setResults([]);
      setAiSummary('');
      setLogs([]);
      setStats({ pagesCrawled: 0, totalLinks: 0, errors: 0 });
    }

    addLog('Starting input processing and link purification...');

    let combinedText = url;

    // Read all attached files
    if (attachedFiles.length > 0) {
      addLog(`Reading ${attachedFiles.length} attached file(s)...`);
      try {
        const fileContents = await Promise.all(
          attachedFiles.map(file => {
            return new Promise<string>((resolve) => {
              const reader = new FileReader();
              reader.onload = (event) => resolve((event.target?.result as string) || '');
              reader.readAsText(file);
            });
          })
        );
        combinedText += '\n' + fileContents.join('\n');
      } catch (err: any) {
        setError(`Failed to read attached files: ${err.message}`);
        setIsCrawling(false);
        isCrawlingRef.current = false;
        return;
      }
    }

    // Run robust URL extraction and MHTML/Garbage filtering
    const urlRegex = /https?:\/\/[^\s"'<>\]\[\)\{\}]+/gi;
    const matches: string[] = combinedText.match(urlRegex) || [];
    
    let extractedUrls: string[] = [];
    matches.forEach((match: string) => {
      let cleanUrl = match.trim();
      
      // Granular cleanup of common wrappers and trailing punctuation:
      while (cleanUrl) {
        const lastChar = cleanUrl.charAt(cleanUrl.length - 1);
        if (['.', ',', ')', ']', '}', '>', '*', '\\', '"', "'"].includes(lastChar)) {
          cleanUrl = cleanUrl.slice(0, -1);
        } else {
          break;
        }
      }
      
      // Clean up any leading characters that might be attached
      while (cleanUrl) {
        const firstChar = cleanUrl.charAt(0);
        if (['(', '[', '{', '<', '*', '"', "'"].includes(firstChar)) {
          cleanUrl = cleanUrl.slice(1);
        } else {
          break;
        }
      }
      
      if (cleanUrl) {
        const lowerClean = cleanUrl.toLowerCase();
        // Check for obvious non-web, local, virtual, or system links (case-insensitive)
        const isInternalOrGarbage = 
          lowerClean.includes('mhtml') || 
          lowerClean.includes('blink') || 
          lowerClean.includes('cid:') || 
          lowerClean.includes('chrome-extension') || 
          lowerClean.includes('localhost') || 
          lowerClean.includes('127.0.0.1') || 
          lowerClean.includes('frame-') || 
          lowerClean.includes('android-app') || 
          lowerClean.includes('ios-app') || 
          lowerClean.includes('data:') ||
          lowerClean.includes('css-') ||
          (lowerClean.includes('@') && (lowerClean.includes('mhtml') || lowerClean.includes('blink') || lowerClean.includes('cid') || lowerClean.includes('frame') || lowerClean.includes('css'))) ||
          lowerClean.endsWith('.css') ||
          lowerClean.endsWith('.js');
          
        if (!isInternalOrGarbage && lowerClean.startsWith('http')) {
          extractedUrls.push(cleanUrl);
        }
      }
    });

    const validUrls = Array.from(new Set(extractedUrls));

    if (validUrls.length === 0) {
      setError('Could not extract any valid, purified live web URLs (HTTP/HTTPS) from your input or files. Please provide standard web URLs.');
      setIsCrawling(false);
      isCrawlingRef.current = false;
      return;
    }

    // Clear files upon processing
    setAttachedFiles([]);

    addLog(`Successfully extracted and purified ${validUrls.length} live web URL(s) automatically:`);
    validUrls.forEach((vu, idx) => addLog(` - [Seed #${idx + 1}] ${vu}`));

    addLog(`AI Smart Crawl started for ${validUrls.length} URL(s).`);
    setMobileTab('results');
    
    let activeSessionId = currentSessionRef.current?.id;
    let newSessionObj: Session | null = currentSessionRef.current;
    
    if (!activeSessionId && userId) {
      try {
        const domain = extractSafeHostname(validUrls[0], 'Website');
        const newSession: Session = truncateForFirestore({
          userId,
          type: 'smart_crawler',
          title: `Smart Crawl: ${domain}`,
          url: validUrls.join('\n'),
          instruction,
          aiSummary: '',
          results: resultsRef.current,
          logs: [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        const docRef = await addDoc(collection(db, 'sessions'), newSession);
        activeSessionId = docRef.id;
        onSessionCreated(docRef.id);
        newSessionObj = { id: docRef.id, ...newSession };
      } catch (err) {
        console.error("Failed to create session", err);
      }
    }

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }

    if (crawlMode === 'filter') {
      addLog(`Sending ${validUrls.length} URL(s) to AI for one-shot filtering...`);
      setStatusMessage('Analyzing URLs with AI...');
      try {
        const res = await fetchWithRetry('/api/smart-filter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: validUrls, instruction })
        });
        
        if (!res.ok) {
          throw new Error(`API Error: ${res.status}`);
        }
        
        const data = await res.json();
        const filtered = data.urls || [];
        
        addLog(`AI returned ${filtered.length} relevant URL(s).`);
        
        const finalResults = filtered.map((u: string) => ({ url: cleanAndSanitizeUrl(u), source: 'ai_filtered' })).filter(r => Boolean(r.url));
        setResults(finalResults);
        resultsRef.current = finalResults;
        setStats(prev => ({ ...prev, totalLinks: filtered.length }));
        setStatusMessage('AI filtering complete.');
      } catch (err: any) {
        setError(`Filtering failed: ${err.message}`);
        addLog(`Error: ${err.message}`);
      }
    } else {
      for (let i = 0; i < validUrls.length; i++) {
        if (!isCrawlingRef.current) break;
        
        const targetUrl = validUrls[i];
        addLog(`[${i+1}/${validUrls.length}] Starting smart crawl for: ${targetUrl}`);
        setStatusMessage(`[${i+1}/${validUrls.length}] Smart crawling: ${extractSafeHostname(targetUrl)}...`);

        const query = new URLSearchParams({
          url: targetUrl,
          instruction: instruction,
          maxPages: maxPages,
          maxDepth: maxDepth,
          includePatterns: includePatterns,
          excludePatterns: excludePatterns,
          includeDomains: includeDomains,
          excludeExtensions: excludeExtensions
        });

        await new Promise<void>((resolve) => {
          let isResolved = false;
          const finish = () => {
            if (!isResolved) {
              isResolved = true;
              if (eventSourceRef.current) {
                eventSourceRef.current.close();
                eventSourceRef.current = null;
              }
              resolve();
            }
          };

          const sseConnection = createEventSourceConnection({
            url: `/api/smart-crawl?${query.toString()}`,
            onLog: (msg) => addLog(msg),
            onMessage: (data) => {
              if (!isCrawlingRef.current) {
                finish();
                return;
              }

              if (data.type === 'status') {
                if (data.message) setStatusMessage(`[${i+1}/${validUrls.length}] ` + data.message);
                if (data.log) addLog(data.log);
                if (data.stats) setStats(prev => ({ ...prev, pagesCrawled: prev.pagesCrawled + (data.stats.pagesCrawled > 0 ? 1 : 0), errors: prev.errors + data.stats.errors }));
              } else if (data.type === 'summary') {
                setAiSummary(data.text);
              } else if (data.type === 'link') {
                const cleanedUrl = cleanAndSanitizeUrl(data.url);
                if (!cleanedUrl) return;
                setResults(prev => {
                  if (prev.some(r => r.url === cleanedUrl)) return prev;
                  return [...prev, { url: cleanedUrl, source: data.source, title: data.title }];
                });
                setStats(prev => ({ ...prev, totalLinks: prev.totalLinks + 1 }));
              } else if (data.type === 'done') {
                finish();
              } else if (data.type === 'error') {
                setError(data.message);
                addLog(`Error: ${data.message}`);
                finish();
              }
            },
            onError: (fatalError) => {
              setError(`Connection error on ${targetUrl}: ${fatalError}`);
              addLog(`Skipping ${targetUrl} after connection failures.`);
              finish();
            }
          });

          eventSourceRef.current = sseConnection;
        });
      }
    }

    setIsCrawling(false);
    isCrawlingRef.current = false;
    setStatusMessage('Crawl complete');
    addLog('AI Smart Crawl finished successfully.');

    if (activeSessionId && userId) {
      try {
        await updateDoc(doc(db, 'sessions', activeSessionId), {
          results: resultsRef.current,
          logs: logs,
          url: url,
          instruction: instruction,
          aiSummary: aiSummaryRef.current,
          updatedAt: serverTimestamp()
        });
      } catch (err) {
        console.error("Failed to update session with final results", err);
      }
    }
  };

  const handleStop = () => {
    isCrawlingRef.current = false;
    setIsCrawling(false);
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }
    setStatusMessage('Stopped by user');
    addLog('Crawl stopped by user');
  };

  const copyContent = (full: boolean) => {
    let textToCopy = '';
    
    if (full) {
      textToCopy = `# AI Smart Crawl Results\n\n**Seed URLs:**\n${url}\n\n**Instruction:**\n${instruction}\n\n`;
      if (aiSummary) {
        textToCopy += `**AI Guide & Insights:**\n\n${aiSummary}\n\n`;
      }
      textToCopy += `**Source References (Filtered Links):**\n\n` + 
        results.map(r => cleanAndSanitizeUrl(r.url)).filter(Boolean).map((cleanUrl, i) => `${i + 1}. ${cleanUrl}`).join('\n');
    } else {
      textToCopy = results.map(r => cleanAndSanitizeUrl(r.url)).filter(Boolean).join('\n');
    }

    navigator.clipboard.writeText(textToCopy);
    setCopiedCategory(full ? 'full' : 'links');
    setTimeout(() => setCopiedCategory(null), 2000);
  };

  const downloadMD = (full: boolean) => {
    let content = '';
    let filename = '';

    if (full) {
      content = `# AI Smart Crawl Results\n\n**Seed URLs:**\n${url}\n\n**Instruction:**\n${instruction}\n\n`;
      if (aiSummary) {
        content += `**AI Guide & Insights:**\n\n${aiSummary}\n\n`;
      }
      content += `**Source References (Filtered Links):**\n\n` + 
        results.map(r => cleanAndSanitizeUrl(r.url)).filter(Boolean).map((cleanUrl, i) => `${i + 1}. ${cleanUrl}`).join('\n');
      filename = `smart-crawl-full-${new Date().toISOString().split('T')[0]}.md`;
    } else {
      content = results.map(r => cleanAndSanitizeUrl(r.url)).filter(Boolean).join('\n');
      filename = `smart-crawl-links-${new Date().toISOString().split('T')[0]}.txt`;
    }

    const blob = new Blob([content], { type: full ? 'text/markdown' : 'text/plain' });
    const urlObj = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = urlObj;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(urlObj);
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden relative">

      {/* Mobile / Tablet View Controller (< 1024px) */}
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
          <Brain className="w-4 h-4 shrink-0" />
          <span>Prompt & Seeds</span>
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
          <Sparkles className="w-4 h-4 shrink-0" />
          <span>Results & Guide</span>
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

      <div className="flex flex-col lg:flex-row flex-1 min-h-0 overflow-hidden">
        
        {/* Left Column: Configuration */}
        <div className={cn(
          "w-full lg:w-[350px] xl:w-[380px] shrink-0 bg-white dark:bg-[#1F2420] lg:border-r border-[#DCE2DC] dark:border-[#3A443D] flex-col flex-1 lg:flex-none min-h-0",
          mobileTab === 'config' ? 'flex' : 'hidden lg:flex'
        )}>
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5 custom-scrollbar">
            
            {/* Target URL */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">Seed URL(s)</label>
                <div className="relative">
                  <input 
                    type="file" 
                    id="smart-crawler-file-upload"
                    multiple 
                    className="hidden" 
                    onChange={handleFileUpload} 
                    ref={fileInputRef}
                  />
                  <label 
                    htmlFor="smart-crawler-file-upload"
                    className="cursor-pointer flex items-center gap-1.5 text-xs text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 font-medium"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Upload File(s)</span>
                  </label>
                </div>
              </div>
              <textarea 
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/blog&#10;https://example.com/docs"
                className="w-full bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50 font-mono resize-none"
                rows={3}
                disabled={isCrawling}
              />
              
              {attachedFiles.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-2">
                  {attachedFiles.map((file, index) => (
                    <div key={index} className="flex items-center gap-1.5 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 px-2.5 py-1 rounded-lg">
                      <FileText className="w-3.5 h-3.5 text-zinc-500" />
                      <span className="text-xs text-zinc-700 dark:text-zinc-300 max-w-[120px] truncate">{file.name}</span>
                      <button 
                        type="button"
                        onClick={() => removeFile(index)}
                        className="text-zinc-400 hover:text-red-500 transition-colors ml-0.5"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            
            {/* AI Instruction */}
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">AI Filter Instruction</label>
              <textarea 
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="e.g. 'Collect all pages related to artificial intelligence' or 'Find profiles of team members'"
                className="w-full bg-purple-50/50 dark:bg-purple-900/10 border border-purple-200 dark:border-purple-800/50 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500/50 resize-none"
                rows={3}
                disabled={isCrawling}
              />
            </div>

            {/* Crawl Mode */}
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Processing Mode</label>
              <select
                value={crawlMode}
                onChange={(e) => setCrawlMode(e.target.value as 'deep' | 'filter')}
                disabled={isCrawling}
                className="w-full bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50"
              >
                <option value="filter">One-Shot AI Filter (Analyze URLs Only)</option>
                <option value="deep">Deep Crawl (Follows links in pages)</option>
              </select>
            </div>

            {/* Depth & Pages (Only relevant for Deep Crawl) */}
            {crawlMode === 'deep' && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Max Pages</label>
                  <input 
                    type="number" 
                    value={maxPages}
                    onChange={(e) => setMaxPages(e.target.value)}
                    disabled={isCrawling}
                    className="w-full bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                    min="1" max="1000"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Max Depth</label>
                  <input 
                    type="number" 
                    value={maxDepth}
                    onChange={(e) => setMaxDepth(e.target.value)}
                    disabled={isCrawling}
                    className="w-full bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                    min="1" max="5"
                  />
                </div>
              </div>
            )}

            {/* Advanced Filters Toggle */}
            <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <button 
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="w-full flex items-center justify-between py-2 text-sm font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
              >
                <span>Advanced Filters</span>
                <Layers className="w-4 h-4" />
              </button>
              
              {showAdvanced && (
                <div className="pt-4 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Include Patterns (Regex)</label>
                    <input 
                      type="text" 
                      placeholder="e.g. /blog, .*article.*"
                      value={includePatterns}
                      onChange={(e) => setIncludePatterns(e.target.value)}
                      disabled={isCrawling}
                      className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Exclude Patterns (Regex)</label>
                    <input 
                      type="text" 
                      placeholder="e.g. /login, .*admin.*"
                      value={excludePatterns}
                      onChange={(e) => setExcludePatterns(e.target.value)}
                      disabled={isCrawling}
                      className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Include Domains (comma separated)</label>
                    <input 
                      type="text" 
                      placeholder="e.g. docs.example.com"
                      value={includeDomains}
                      onChange={(e) => setIncludeDomains(e.target.value)}
                      disabled={isCrawling}
                      className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Exclude Extensions (comma separated)</label>
                    <input 
                      type="text" 
                      placeholder="e.g. pdf, jpg, png"
                      value={excludeExtensions}
                      onChange={(e) => setExcludeExtensions(e.target.value)}
                      disabled={isCrawling}
                      className="w-full bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                </div>
              )}
            </div>

            {error && (
              <div className="flex items-center gap-2 text-red-600 bg-red-50 dark:bg-red-900/20 px-4 py-3 rounded-xl border border-red-200 dark:border-red-800/30 text-sm">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <p>{error}</p>
              </div>
            )}
          </div>
          
          <div className="p-3.5 sm:p-4 border-t border-[#DCE2DC] dark:border-[#3A443D] bg-white dark:bg-[#1F2420] shrink-0 space-y-2">
            {isCrawling && (
              <div className="lg:hidden flex items-center justify-between px-3 py-2 rounded-xl bg-[#F0F2EF] dark:bg-[#262D28] text-xs">
                <span className="font-medium text-zinc-700 dark:text-zinc-300 truncate">{statusMessage}</span>
                <button
                  type="button"
                  onClick={() => setMobileTab('results')}
                  className="text-[#287653] dark:text-[#75B992] font-semibold shrink-0 ml-2 whitespace-nowrap"
                >
                  View Output
                </button>
              </div>
            )}
            {!isCrawling ? (
              <button 
                onClick={handleStart}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-[#287653] hover:bg-[#216345] text-white font-semibold py-3 rounded-xl transition-all shadow-xs active:scale-[0.98] text-sm"
              >
                <Brain className="w-4 h-4 fill-current" />
                <span>Start AI Crawl</span>
              </button>
            ) : (
              <button 
                onClick={handleStop}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 text-white font-semibold py-3 rounded-xl transition-all shadow-xs active:scale-[0.98] text-sm"
              >
                <Square className="w-4 h-4 fill-current" />
                <span>Stop Crawling</span>
              </button>
            )}
          </div>
        </div>

        {/* Right Column: Output & Monitoring */}
        <div className={cn(
          "flex-1 flex-col min-w-0 min-h-0 bg-[#F7F8F6] dark:bg-[#171B18] overflow-hidden",
          mobileTab === 'results' ? 'flex' : 'hidden lg:flex'
        )}>
          
          {/* Live Progress Stats */}
          <div className="bg-white dark:bg-[#1F2420] border-b border-[#DCE2DC] dark:border-[#3A443D] px-4 py-3 grid grid-cols-2 sm:grid-cols-4 gap-3 shrink-0">
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium">Status</span>
              <span className="text-xs sm:text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate mt-0.5">{statusMessage}</span>
            </div>
            <div className="flex flex-col">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium">Pages Visited</span>
              <span className="text-base sm:text-lg font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">{stats.pagesCrawled}</span>
            </div>
            <div className="flex flex-col">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium">Filtered Links</span>
              <span className="text-base sm:text-lg font-semibold font-mono tabular-nums text-[#287653] dark:text-[#75B992]">{stats.totalLinks}</span>
            </div>
            <div className="flex flex-col">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium">Errors</span>
              <span className="text-base sm:text-lg font-semibold font-mono tabular-nums text-red-600 dark:text-red-400">{stats.errors}</span>
            </div>
          </div>

          {/* Sub-tab Switcher below xl (1280px) so Results and Logs never squish */}
          <div className="xl:hidden flex items-center gap-1.5 px-3 py-2 bg-[#F0F2EF] dark:bg-[#262D28] border-b border-[#DCE2DC] dark:border-[#3A443D] shrink-0 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setRightPaneTab('guide')}
              className={cn(
                "px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5",
                rightPaneTab === 'guide'
                  ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-2xs border border-[#DCE2DC] dark:border-[#3A443D]"
                  : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
              )}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI Guide & Links ({results.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setRightPaneTab('logs')}
              className={cn(
                "px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5",
                rightPaneTab === 'logs'
                  ? "bg-white dark:bg-[#1F2420] text-[#287653] dark:text-[#75B992] shadow-2xs border border-[#DCE2DC] dark:border-[#3A443D]"
                  : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
              )}
            >
              <Terminal className="w-3.5 h-3.5" />
              <span>Live Logs ({logs.length})</span>
            </button>
          </div>

          <div className="flex-1 flex flex-col xl:flex-row min-h-0 overflow-hidden">
            {/* Links & Guide Results */}
            <div className={cn(
              "flex-1 flex-col min-w-0 min-h-0 xl:border-r border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden",
              rightPaneTab === 'guide' ? 'flex' : 'hidden xl:flex'
            )}>
              <div className="hidden xl:flex bg-[#F0F2EF]/80 dark:bg-[#262D28]/70 px-4 py-2 border-b border-[#DCE2DC] dark:border-[#3A443D] justify-between items-center shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider truncate">AI Guide & Source References</span>
                  {results.length > 0 && (
                    <span className="text-[11px] font-mono tabular-nums font-semibold bg-[#287653]/10 text-[#287653] dark:text-[#75B992] px-2 py-0.5 rounded-md shrink-0">
                      {results.length} Found
                    </span>
                  )}
                </div>
              </div>
              
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 custom-scrollbar">
                {results.length === 0 ? (
                  <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-zinc-400 dark:text-zinc-500 text-center px-4">
                    <Brain className="w-11 h-11 mb-3 opacity-25" />
                    <p className="text-sm font-medium">Awaiting AI filtered URLs and Guide...</p>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {/* AI Summary Section */}
                    {aiSummary && (
                      <div className="space-y-3">
                        <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                          <Brain className="w-4 h-4 text-[#287653] dark:text-[#75B992]" /> AI Guideline
                        </h3>
                        <div className="prose prose-sm dark:prose-invert max-w-none text-zinc-700 dark:text-zinc-300">
                          <div className="markdown-body bg-white dark:bg-[#1F2420] p-4 sm:p-5 rounded-xl border border-[#DCE2DC] dark:border-[#3A443D]">
                            <Markdown>{aiSummary}</Markdown>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Source References Section */}
                    <div className="space-y-3">
                      <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                        <LinkIcon className="w-4 h-4 text-[#287653] dark:text-[#75B992]" /> Source References
                      </h3>
                      <div className="space-y-2">
                        {results.map((result, idx) => {
                          const displayUrl = typeof result?.url === 'string' ? result.url : String(result?.url || '');
                          const isContentMatched = result.source === 'content_matched';
                          const isInstructionValidated = result.source === 'instruction_validated';

                          return (
                            <div key={`smart-res-${idx}-${displayUrl}`} className="flex flex-col gap-1 p-3 rounded-xl bg-white dark:bg-[#1F2420] hover:bg-[#F0F2EF]/60 dark:hover:bg-[#262D28]/60 border border-[#DCE2DC] dark:border-[#3A443D] transition-colors">
                              <div className="flex items-center gap-2 min-w-0">
                                <div className="flex items-center justify-center w-5 h-5 rounded-md bg-[#287653]/10 text-[#287653] dark:text-[#75B992] font-mono tabular-nums font-semibold text-[11px] shrink-0">
                                  {idx + 1}
                                </div>
                                {result.title && (
                                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate flex-1 min-w-0">
                                    {result.title}
                                  </span>
                                )}
                                {isContentMatched ? (
                                  <span className="text-[10px] font-semibold text-[#287653] dark:text-[#75B992] bg-[#287653]/10 px-2 py-0.5 rounded-md shrink-0 whitespace-nowrap">
                                    Content Match
                                  </span>
                                ) : isInstructionValidated ? (
                                  <span className="text-[10px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-md border border-indigo-200 dark:border-indigo-800 shrink-0 whitespace-nowrap">
                                    Instruction Match
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-medium text-zinc-600 dark:text-zinc-400 bg-[#F0F2EF] dark:bg-[#262D28] px-2 py-0.5 rounded-md shrink-0 whitespace-nowrap">
                                    {result.source || 'Verified'}
                                  </span>
                                )}
                              </div>
                              <a 
                                href={displayUrl} 
                                target="_blank" 
                                rel="noopener noreferrer" 
                                className="ml-7 truncate text-xs text-zinc-600 dark:text-zinc-400 font-mono hover:text-[#287653] dark:hover:text-[#75B992]"
                              >
                                {displayUrl}
                              </a>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Clean Footer Action Strip (No floating pill overlap) */}
              {results.length > 0 && (
                <div className="bg-white dark:bg-[#1F2420] border-t border-[#DCE2DC] dark:border-[#3A443D] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                    {results.length} URL{results.length === 1 ? '' : 's'} ready
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => downloadMD(false)}
                      className="inline-flex items-center gap-1.5 bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-700 dark:text-zinc-200 border border-[#DCE2DC] dark:border-[#3A443D] px-3 py-1.5 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-700/60 transition-colors text-xs font-medium whitespace-nowrap shrink-0"
                      title="Download Source References only"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Links .txt
                    </button>
                    <button
                      onClick={() => copyContent(false)}
                      className="inline-flex items-center gap-1.5 bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-700 dark:text-zinc-200 border border-[#DCE2DC] dark:border-[#3A443D] px-3 py-1.5 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-700/60 transition-colors text-xs font-medium whitespace-nowrap shrink-0"
                      title="Copy Source References only"
                    >
                      {copiedCategory === 'links' ? <CheckCircle2 className="w-3.5 h-3.5 text-[#287653]" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedCategory === 'links' ? 'Copied' : 'Copy Links'}
                    </button>
                    {aiSummary && (
                      <>
                        <button
                          onClick={() => downloadMD(true)}
                          className="inline-flex items-center gap-1.5 bg-[#287653] hover:bg-[#216345] text-white px-3 py-1.5 rounded-lg transition-colors text-xs font-semibold whitespace-nowrap shrink-0"
                          title="Download AI Guide and Source References"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Full .md
                        </button>
                        <button
                          onClick={() => copyContent(true)}
                          className="inline-flex items-center gap-1.5 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1.5 rounded-lg hover:opacity-90 transition-opacity text-xs font-semibold whitespace-nowrap shrink-0"
                          title="Copy AI Guide and Source References"
                        >
                          {copiedCategory === 'full' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedCategory === 'full' ? 'Copied Full' : 'Copy Full'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Terminal / Live Logs */}
            <div className={cn(
              "flex-1 xl:flex-none xl:w-[300px] shrink-0 flex-col bg-zinc-950 text-zinc-300 font-mono text-xs min-h-0 overflow-hidden",
              rightPaneTab === 'logs' ? 'flex' : 'hidden xl:flex'
            )}>
              <div className="bg-zinc-900 px-4 py-2 flex items-center gap-2 border-b border-zinc-800 shrink-0">
                <Terminal className="w-4 h-4 text-zinc-500" />
                <span className="font-semibold text-zinc-400">Live Logs</span>
              </div>
              <div 
                className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar"
                onScroll={handleLogsScroll}
                ref={logsContainerRef}
              >
                {logs.length === 0 ? (
                  <div className="text-zinc-600 italic">System ready. Waiting for task...</div>
                ) : (
                  logs.map((log, i) => (
                    <div key={i} className="flex gap-2 leading-relaxed">
                      <span className="text-zinc-600 shrink-0 tabular-nums">[{log.time}]</span>
                      <span className={log.message.toLowerCase().includes('error') || log.message.toLowerCase().includes('fail') ? 'text-red-400' : (log.message.includes('AI') ? 'text-[#75B992]' : 'text-zinc-300')}>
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
    </div>
  );
}
