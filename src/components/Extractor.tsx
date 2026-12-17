import { addDoc, collection, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { CheckCircle2, Copy, Download, FileText, Layers, Link as LinkIcon, Trash2, Upload } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { Session, db } from '../lib/firebase';
import { cleanAndSanitizeUrl, cn, extractCleanUrlsFromText, truncateForFirestore } from '../lib/utils';

interface ExtractorProps {
  session: Session | null;
  userId: string | null;
  onSessionCreated: (id: string) => void;
}

export default function Extractor({ session, userId, onSessionCreated }: ExtractorProps) {
  const [input, setInput] = useState('');
  const [results, setResults] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [mobileTab, setMobileTab] = useState<'input' | 'results'>('input');
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(new Set());
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  
  const [visibleCount, setVisibleCount] = useState(100);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    
    setAttachedFiles(prev => [...prev, ...Array.from(files)]);
    e.target.value = '';
  };

  const removeFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };
  const loadedSessionIdRef = useRef<string | null>(null);
  
  const currentSessionRef = useRef<Session | null>(null);
  currentSessionRef.current = session;
  const resultsRef = useRef<string[]>([]);
  resultsRef.current = results;

  // Handle clicking outside export menu
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setShowExportMenu(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleExport = (format: 'txt' | 'csv' | 'json' | 'md') => {
    const rawData = selectedUrls.size > 0 
      ? results.filter(r => selectedUrls.has(r))
      : results;
    
    const dataToExport = rawData.map(cleanAndSanitizeUrl).filter(Boolean) as string[];
    if (dataToExport.length === 0) return;

    let content = '';
    let type = '';
    let extension = '';

    if (format === 'txt') {
      content = dataToExport.join('\n');
      type = 'text/plain;charset=utf-8;';
      extension = 'txt';
    } else if (format === 'csv') {
      content = 'URL\n' + dataToExport.map(r => `"${r}"`).join('\n');
      type = 'text/csv;charset=utf-8;';
      extension = 'csv';
    } else if (format === 'json') {
      content = JSON.stringify(dataToExport, null, 2);
      type = 'application/json;charset=utf-8;';
      extension = 'json';
    } else if (format === 'md') {
      content = `# Extracted Unique URLs\n\nTotal unique URLs: ${dataToExport.length}\n\n` +
        dataToExport.map((r, i) => `${i + 1}. ${r}`).join('\n');
      type = 'text/markdown;charset=utf-8;';
      extension = 'md';
    }

    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `clean_extracted_urls_(${dataToExport.length}).${extension}`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setShowExportMenu(false);
  };

  const handleBulkDelete = async () => {
    if (selectedUrls.size === 0) return;
    const newResults = results.filter(r => !selectedUrls.has(r));
    setResults(newResults);
    setSelectedUrls(new Set());
    
    if (session && session.id) {
      try {
        const dataToUpdate = truncateForFirestore({ results: newResults });
        await updateDoc(doc(db, 'sessions', session.id), {
          ...dataToUpdate,
          updatedAt: serverTimestamp()
        });
      } catch (e) {
        console.error("Failed to update firestore:", e);
      }
    }
  };

  const toggleSelection = (urlStr: string) => {
    const newSet = new Set(selectedUrls);
    if (newSet.has(urlStr)) {
      newSet.delete(urlStr);
    } else {
      newSet.add(urlStr);
    }
    setSelectedUrls(newSet);
  };

  const selectAll = () => {
    if (selectedUrls.size === results.length) {
      setSelectedUrls(new Set());
    } else {
      setSelectedUrls(new Set(results));
    }
  };

  useEffect(() => {
    if (session && session.id !== loadedSessionIdRef.current) {
      // If we receive a session from props, update our local results
      if (!session.type || session.type === 'extractor') {
        const rawResults = Array.isArray(session.results) ? session.results : [];
        const cleanUrls = rawResults.map((r: any) => {
          if (typeof r === 'string') return r.trim();
          if (r && typeof r === 'object') return (r.url || r.link || r.href || '').trim();
          return String(r || '').trim();
        }).filter(Boolean);
        setResults(cleanUrls);
      } else {
        setResults([]);
      }
      loadedSessionIdRef.current = session.id;
    } else if (!session && loadedSessionIdRef.current) {
      // If session became null (e.g. clicking New Session)
      setResults([]);
      setInput('');
      setAttachedFiles([]);
      loadedSessionIdRef.current = null;
    }
  }, [session]);

  const extractUrls = async () => {
    if (!input.trim() && attachedFiles.length === 0) return;

    let combinedInput = input;

    // Read all attached files
    if (attachedFiles.length > 0) {
      const fileContents = await Promise.all(
        attachedFiles.map(file => {
          return new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = (event) => resolve((event.target?.result as string) || '');
            reader.readAsText(file);
          });
        })
      );
      combinedInput += '\n' + fileContents.join('\n');
    }

    // Cleanly extract all valid URLs from the input text and files
    const newExtracted = extractCleanUrlsFromText(combinedInput);
    const existingCleaned = results.map(cleanAndSanitizeUrl).filter(Boolean) as string[];
    
    // Normalize and remove duplicates, merging with previous results
    const uniqueUrls = Array.from(new Set([...existingCleaned, ...newExtracted]));
    
    setResults(uniqueUrls);
    
    let activeSessionId = currentSessionRef.current?.id;
    
    if (!activeSessionId && userId) {
      try {
        const newSession: Session = truncateForFirestore({
          userId,
          type: 'extractor',
          title: `Extractor: ${new Date().toLocaleString()}`,
          results: uniqueUrls,
          logs: [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        const docRef = await addDoc(collection(db, 'sessions'), newSession);
        onSessionCreated(docRef.id);
      } catch (err) {
        console.error("Failed to create session", err);
      }
    } else if (activeSessionId && userId) {
      try {
        const dataToUpdate = truncateForFirestore({ results: uniqueUrls });
        await updateDoc(doc(db, 'sessions', activeSessionId), {
          ...dataToUpdate,
          updatedAt: serverTimestamp(),
        });
      } catch (e) {}
    }
    
    setInput(''); // Clear input after extraction
    setAttachedFiles([]); // Clear attached files
    setMobileTab('results');
  };

  const copyAll = () => {
    if (results.length === 0) return;
    const cleanList = results.map(cleanAndSanitizeUrl).filter(Boolean) as string[];
    navigator.clipboard.writeText(cleanList.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const removeDuplicates = async () => {
    if (results.length === 0) return;
    const uniqueMap = new Set<string>();
    const uniqueResults: string[] = [];
    for (const item of results) {
      const cleaned = cleanAndSanitizeUrl(item);
      if (cleaned && !uniqueMap.has(cleaned)) {
        uniqueMap.add(cleaned);
        uniqueResults.push(cleaned);
      }
    }

    if (uniqueResults.length !== results.length) {
      setResults(uniqueResults);
      if (currentSessionRef.current?.id) {
        try {
          const { doc, updateDoc, serverTimestamp } = await import('firebase/firestore');
          const dataToUpdate = truncateForFirestore({ results: uniqueResults });
          await updateDoc(doc(db, 'sessions', currentSessionRef.current.id), {
            ...dataToUpdate,
            updatedAt: serverTimestamp(),
          });
        } catch (e) {
          console.error("Failed to update session after removing duplicates", e);
        }
      }
    }
  };

  const downloadTxt = () => {
    if (results.length === 0) return;
    const cleanList = results.map(cleanAndSanitizeUrl).filter(Boolean) as string[];
    const blob = new Blob([cleanList.join('\n')], { type: 'text/plain;charset=utf-8;' });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = `extracted_clean_urls_(${cleanList.length}).txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(href);
  };

  const downloadMD = () => {
    if (results.length === 0) return;
    const cleanList = results.map(cleanAndSanitizeUrl).filter(Boolean) as string[];
    let fileName = `extracted_urls_(${cleanList.length}).md`;

    let content = `# Extracted Unique URLs\n\n`;
    content += `Total unique links found: ${cleanList.length}\n\n`;
    cleanList.forEach((url, index) => {
      content += `${index + 1}. ${url}\n`;
    });

    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8;' });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(href);
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden relative">
      {/* Mobile / Tablet Switcher (< 1024px) */}
      <div className="lg:hidden flex items-center p-1.5 bg-white dark:bg-[#1F2420] border-b border-[#DCE2DC] dark:border-[#3A443D] gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setMobileTab('input')}
          className={cn(
            "flex-1 min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap px-3",
            mobileTab === 'input'
              ? "bg-[#287653] text-white shadow-xs"
              : "bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-300"
          )}
        >
          <FileText className="w-4 h-4 shrink-0" />
          <span>Input Content</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('results')}
          className={cn(
            "flex-1 min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap px-3",
            mobileTab === 'results'
              ? "bg-[#287653] text-white shadow-xs"
              : "bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-300"
          )}
        >
          <LinkIcon className="w-4 h-4 shrink-0" />
          <span>Unique URLs</span>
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
        {/* Left: Input */}
        <div className={cn(
          "w-full lg:w-[44%] xl:w-[42%] flex-col lg:border-r border-[#DCE2DC] dark:border-[#3A443D] shrink-0 flex-1 lg:flex-none min-h-0 bg-white dark:bg-[#1F2420]",
          mobileTab === 'input' ? 'flex' : 'hidden lg:flex'
        )}>
          <div className="p-4 sm:p-5 flex flex-col flex-1 min-h-0">
            <div className="flex items-center justify-between mb-2 shrink-0">
              <label className="block text-sm font-semibold text-zinc-800 dark:text-zinc-200">Input Text / Content</label>
              <label className="cursor-pointer flex items-center gap-1.5 text-xs text-[#287653] hover:text-[#216345] dark:text-[#75B992] font-medium whitespace-nowrap">
                <Upload className="w-4 h-4" />
                <span>Upload File(s)</span>
                <input 
                  type="file" 
                  multiple 
                  className="hidden" 
                  onChange={handleFileUpload} 
                />
              </label>
            </div>
            <div className="flex-1 flex flex-col gap-2 min-h-[160px]">
              <textarea 
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Paste any text, code, or content here to extract URLs..."
                className="flex-1 w-full bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl p-3.5 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#287653]/40 transition-all resize-none custom-scrollbar font-mono"
              />
              
              {attachedFiles.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-1 shrink-0">
                  {attachedFiles.map((file, index) => (
                    <div key={index} className="flex items-center gap-2 bg-[#F0F2EF] dark:bg-[#262D28] border border-[#DCE2DC] dark:border-[#3A443D] px-2.5 py-1 rounded-lg">
                      <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      <span className="text-xs text-zinc-700 dark:text-zinc-300 max-w-[150px] truncate">{file.name}</span>
                      <button 
                        onClick={() => removeFile(index)}
                        className="text-zinc-400 hover:text-red-500 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <button 
              onClick={extractUrls}
              disabled={!input.trim() && attachedFiles.length === 0}
              className="mt-4 w-full min-h-[44px] flex items-center justify-center gap-2 bg-[#287653] hover:bg-[#216345] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl transition-all shadow-xs active:scale-[0.98] shrink-0 text-sm"
            >
              Extract Unique URLs
            </button>
          </div>
        </div>

        {/* Right: Results */}
        <div className={cn(
          "flex-1 flex-col min-w-0 min-h-0 bg-[#F7F8F6] dark:bg-[#171B18] overflow-hidden",
          mobileTab === 'results' ? 'flex' : 'hidden lg:flex'
        )}>
          <div className="w-full bg-white dark:bg-[#1F2420] px-4 py-2.5 border-b border-[#DCE2DC] dark:border-[#3A443D] flex justify-between items-center shrink-0 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider whitespace-nowrap">Unique URLs</span>
              {results.length > 0 && (
                <span className="text-[11px] font-mono tabular-nums font-semibold bg-[#287653]/10 text-[#287653] dark:text-[#75B992] px-2 py-0.5 rounded-md shrink-0">
                  {results.length} Found
                </span>
              )}
            </div>
            
            {results.length > 0 && (
              <div className="flex items-center gap-2 shrink-0">
                <button 
                  onClick={selectAll}
                  className="text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white whitespace-nowrap"
                >
                  {selectedUrls.size === results.length ? 'Deselect All' : 'Select All'}
                </button>
                
                {selectedUrls.size > 0 && (
                  <div className="flex items-center gap-1 border-l border-[#DCE2DC] dark:border-[#3A443D] pl-2 ml-1">
                    <button 
                      onClick={handleBulkDelete}
                      className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg transition-colors"
                      title="Delete Selected"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                    
                    <div className="relative" ref={exportMenuRef}>
                      <button 
                        onClick={() => setShowExportMenu(!showExportMenu)}
                        className="p-1.5 text-[#287653] dark:text-[#75B992] hover:bg-[#287653]/10 rounded-lg transition-colors"
                        title="Export Selected"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      {showExportMenu && (
                        <div className="absolute right-0 top-full mt-1 bg-white dark:bg-[#262D28] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl shadow-lg py-1 z-50 min-w-[150px]">
                          <button 
                            onClick={() => handleExport('txt')}
                            className="w-full text-left px-3.5 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[#F0F2EF] dark:hover:bg-zinc-700/50"
                          >
                            Export Clean TXT
                          </button>
                          <button 
                            onClick={() => handleExport('csv')}
                            className="w-full text-left px-3.5 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[#F0F2EF] dark:hover:bg-zinc-700/50"
                          >
                            Export CSV
                          </button>
                          <button 
                            onClick={() => handleExport('json')}
                            className="w-full text-left px-3.5 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[#F0F2EF] dark:hover:bg-zinc-700/50"
                          >
                            Export JSON
                          </button>
                          <button 
                            onClick={() => handleExport('md')}
                            className="w-full text-left px-3.5 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[#F0F2EF] dark:hover:bg-zinc-700/50"
                          >
                            Export Markdown
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          
          <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 custom-scrollbar">
            {results.length === 0 ? (
              <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-zinc-400 dark:text-zinc-500">
                <LinkIcon className="w-11 h-11 mb-3 opacity-25" />
                <p className="text-sm font-medium">No URLs extracted yet.</p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {results.slice(0, visibleCount).map((urlItem, index) => {
                  const urlStr = typeof urlItem === 'string' ? urlItem : (urlItem && typeof urlItem === 'object' ? ((urlItem as any).url || JSON.stringify(urlItem)) : String(urlItem || ''));
                  return (
                    <div 
                      key={`extractor-item-${index}-${urlStr}`} 
                      onClick={() => toggleSelection(urlStr)}
                      className={cn(
                        "flex items-center gap-3 px-3 py-2 rounded-xl border transition-colors cursor-pointer",
                        selectedUrls.has(urlStr)
                          ? "bg-[#287653]/10 border-[#287653]/40"
                          : "bg-white dark:bg-[#1F2420] hover:bg-[#F0F2EF] dark:hover:bg-[#262D28] border-[#DCE2DC] dark:border-[#3A443D]"
                      )}
                    >
                      <input 
                        type="checkbox" 
                        checked={selectedUrls.has(urlStr)}
                        onChange={() => {}}
                        className="w-4 h-4 rounded border-zinc-300 text-[#287653] focus:ring-[#287653] cursor-pointer pointer-events-none shrink-0"
                      />
                      <div className="flex-1 truncate text-xs sm:text-sm text-zinc-800 dark:text-zinc-200 font-mono">
                        {urlStr}
                      </div>
                    </div>
                  );
                })}
                
                {results.length > visibleCount && (
                  <div className="flex flex-wrap items-center gap-3 justify-center py-4 mt-2 border-t border-[#DCE2DC] dark:border-[#3A443D]">
                    <span className="text-xs font-mono tabular-nums text-zinc-500">Showing {visibleCount} of {results.length}</span>
                    <button 
                      onClick={() => setVisibleCount(p => p + 200)}
                      className="px-3 py-1.5 bg-[#287653]/10 text-[#287653] dark:text-[#75B992] font-medium rounded-lg hover:bg-[#287653]/20 transition-colors text-xs"
                    >
                      Load More
                    </button>
                    <button 
                      onClick={() => setVisibleCount(results.length)}
                      className="px-3 py-1.5 bg-[#287653]/10 text-[#287653] dark:text-[#75B992] font-medium rounded-lg hover:bg-[#287653]/20 transition-colors text-xs"
                    >
                      Expand All
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          
          {results.length > 0 && (
            <div className="bg-white dark:bg-[#1F2420] border-t border-[#DCE2DC] dark:border-[#3A443D] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <button
                onClick={removeDuplicates}
                className="inline-flex items-center gap-1.5 bg-[#F0F2EF] dark:bg-[#262D28] hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 border border-[#DCE2DC] dark:border-[#3A443D] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0"
              >
                <Layers className="w-3.5 h-3.5" />
                Deduplicate
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={downloadTxt}
                  className="inline-flex items-center gap-1.5 bg-[#287653] hover:bg-[#216345] text-white px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                  title="Download pure clean URLs, 1 per line"
                >
                  <Download className="w-3.5 h-3.5" />
                  .txt (Clean)
                </button>
                <button
                  onClick={downloadMD}
                  className="inline-flex items-center gap-1.5 bg-[#F0F2EF] dark:bg-[#262D28] hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 border border-[#DCE2DC] dark:border-[#3A443D] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  .md
                </button>
                <button
                  onClick={copyAll}
                  className="inline-flex items-center gap-1.5 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1.5 rounded-lg text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
                >
                  {copied ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied!' : 'Copy All'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
