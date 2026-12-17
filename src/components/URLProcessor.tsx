import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { CheckCircle2, Copy, Download, FileText, FileX, Play, RotateCcw, Settings2, Upload, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { usePersistedConfig } from '../hooks/usePersistedConfig';
import { db, Session } from '../lib/firebase';
import { cleanAndSanitizeUrl, cn, truncateForFirestore } from '../lib/utils';

interface URLProcessorProps {
  session?: Session | null;
  userId: string | null;
  onSessionCreated?: (id: string) => void;
}

export default function URLProcessor({ session, userId, onSessionCreated }: URLProcessorProps) {
  const [inputUrls, setInputUrls] = useState('');
  const [processType, setProcessType, resetProcessType] = usePersistedConfig<'remove_duplicates' | 'purify' | 'polish' | 'filter' | 'exclude'>('url_proc_type', 'remove_duplicates');
  const [polishMatchStr, setPolishMatchStr, resetPolish] = usePersistedConfig<string>('url_proc_polish', '');
  const [filterMatchStr, setFilterMatchStr, resetFilter] = usePersistedConfig<string>('url_proc_filter', '');
  const [excludeMatchStr, setExcludeMatchStr, resetExclude] = usePersistedConfig<string>('url_proc_exclude', '');
  const [useRegex, setUseRegex, resetRegex] = usePersistedConfig<boolean>('url_proc_regex', false);
  
  const [successList, setSuccessList] = useState<string[]>([]);
  const [unmodifiedList, setUnmodifiedList] = useState<string[]>([]);
  const [copiedSuccess, setCopiedSuccess] = useState(false);
  const [copiedUnmodified, setCopiedUnmodified] = useState(false);
  const [resetFeedback, setResetFeedback] = useState(false);
  const [mobileTab, setMobileTab] = useState<'config' | 'results'>('config');
  const [error, setError] = useState('');

  const handleResetDefaults = () => {
    resetProcessType();
    resetPolish();
    resetFilter();
    resetExclude();
    resetRegex();
    setResetFeedback(true);
    setTimeout(() => setResetFeedback(false), 2000);
  };
  
  const [visibleSuccessCount, setVisibleSuccessCount] = useState(100);
  const [visibleUnmodifiedCount, setVisibleUnmodifiedCount] = useState(100);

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
    // Reset input so the same file can be uploaded again if needed
    e.target.value = '';
  };

  const removeAttachedFile = (index: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== index));
  };

  useEffect(() => {
    if (session) {
      if (session.results) {
        setSuccessList(session.results.map(r => typeof r === 'string' ? r : r.url));
      }
      if (session.logs) {
        setUnmodifiedList(session.logs.map(l => typeof l === 'string' ? l : l.message));
      }
    } else {
      setSuccessList([]);
      setUnmodifiedList([]);
      setInputUrls('');
    }
  }, [session]);

  const saveToFirebase = async (success: string[], unmodified: string[]) => {
    if (!userId) return;
    try {
      if (session?.id) {
        const dataToUpdate = truncateForFirestore({
          results: success,
          logs: unmodified,
        });
        await updateDoc(doc(db, 'sessions', session.id), {
          ...dataToUpdate,
          updatedAt: serverTimestamp()
        });
      } else if (success.length > 0 || unmodified.length > 0) {
        if (onSessionCreated) {
          const newSessionId = `urlproc_${Date.now()}`;
          const dataToSave = truncateForFirestore({
            userId,
            type: 'url_processor',
            title: `URL Processing`,
            results: success,
            logs: unmodified,
          });
          await setDoc(doc(db, 'sessions', newSessionId), {
            ...dataToSave,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
          onSessionCreated(newSessionId);
        }
      }
    } catch (err) {
      console.error('Failed to save session:', err);
    }
  };

  const handleProcess = () => {
    setError('');
    let combinedText = inputUrls;
    if (attachedFiles.length > 0) {
      combinedText += '\n' + attachedFiles.map(f => f.content).join('\n');
      setAttachedFiles([]);
    }

    const urls = combinedText.split('\n').map(u => u.trim()).filter(Boolean);
    if (urls.length === 0) {
      setError('Please enter or upload at least one URL.');
      return;
    }

    let success: string[] = [];
    let unmodified: string[] = [];
    
    setVisibleSuccessCount(100);
    setVisibleUnmodifiedCount(100);

    if (processType === 'remove_duplicates') {
      const unique = Array.from(new Set(urls.map(u => cleanAndSanitizeUrl(u)).filter(Boolean)));
      success = unique;
    } else if (processType === 'purify') {
      const extracted: string[] = [];
      const fullText = urls.join('\n');
      
      const urlRegex = /https?:\/\/[^\s"'<>\]\[\)\{\}]+/gi;
      const matches = fullText.match(urlRegex);
      
      if (matches) {
        matches.forEach(match => {
          let cleanUrl = cleanAndSanitizeUrl(match);
          if (cleanUrl) {
            const lowerClean = cleanUrl.toLowerCase();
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
              lowerClean.endsWith('.css') ||
              lowerClean.endsWith('.js');
              
            if (!isInternalOrGarbage && lowerClean.startsWith('http')) {
              extracted.push(cleanUrl);
            }
          }
        });
      }
      
      // Find rows that did not contain any valid HTTP/HTTPS URLs so we can classify them as unmodified
      urls.forEach(line => {
        const lineMatches = line.match(urlRegex);
        let hasValidWebUrl = false;
        if (lineMatches) {
          for (const m of lineMatches) {
            let clean = m.trim();
            while (clean && ['.', ',', ')', ']', '}', '>', '*', '\\', '"', "'"].includes(clean.charAt(clean.length - 1))) {
              clean = clean.slice(0, -1);
            }
            const lowerClean = clean.toLowerCase();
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
              hasValidWebUrl = true;
              break;
            }
          }
        }
        if (!hasValidWebUrl) {
          unmodified.push(line);
        }
      });
      success = Array.from(new Set(extracted));
    } else if (processType === 'polish') {
      if (!polishMatchStr) {
        setError('Please enter a string to match for polishing.');
        return;
      }
      urls.forEach(url => {
        const idx = url.indexOf(polishMatchStr);
        if (idx !== -1) {
          success.push(url.substring(0, idx));
        } else {
          unmodified.push(url);
        }
      });
    } else if (processType === 'filter') {
      if (!filterMatchStr) {
        setError('Please enter a string or regex to filter by.');
        return;
      }
      
      try {
        const filterStrs = filterMatchStr.split(',').map(s => s.trim()).filter(Boolean);
        const regexes = useRegex ? filterStrs.map(s => new RegExp(s, 'i')) : [];
        
        urls.forEach(url => {
          let matches = false;
          if (useRegex) {
            matches = regexes.some(r => r.test(url));
          } else {
            matches = filterStrs.some(str => url.includes(str));
          }
          
          if (matches) {
            success.push(url);
          } else {
            unmodified.push(url);
          }
        });
      } catch (e: any) {
        setError(`Invalid regex: ${e.message}`);
        return;
      }
    } else if (processType === 'exclude') {
      if (!excludeMatchStr) {
        setError('Please enter a string or regex to exclude by.');
        return;
      }
      
      try {
        const excludeStrs = excludeMatchStr.split(',').map(s => s.trim()).filter(Boolean);
        const regexes = useRegex ? excludeStrs.map(s => new RegExp(s, 'i')) : [];
        
        urls.forEach(url => {
          let matches = false;
          if (useRegex) {
            matches = regexes.some(r => r.test(url));
          } else {
            matches = excludeStrs.some(str => url.includes(str));
          }
          
          if (matches) {
            unmodified.push(url); // Excluded items go here
          } else {
            success.push(url); // Clean items go here
          }
        });
      } catch (e: any) {
        setError(`Invalid regex: ${e.message}`);
        return;
      }
    }

    setSuccessList(success);
    setUnmodifiedList(unmodified);
    setMobileTab('results');
    saveToFirebase(success, unmodified);
  };

  const copyList = (list: string[], type: 'success' | 'unmodified') => {
    if (list.length === 0) return;
    navigator.clipboard.writeText(list.join('\n'));
    if (type === 'success') {
      setCopiedSuccess(true);
      setTimeout(() => setCopiedSuccess(false), 2000);
    } else {
      setCopiedUnmodified(true);
      setTimeout(() => setCopiedUnmodified(false), 2000);
    }
  };

  const downloadList = (list: string[], type: 'success' | 'unmodified') => {
    if (list.length === 0) return;
    const content = list.join('\n');
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${type === 'success' ? 'processed_success' : 'processed_unmodified'}_${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden">
      {/* Mobile / Tablet Switcher (< 1024px) */}
      <div className="lg:hidden flex items-center p-1.5 bg-white dark:bg-[#1F2420] border-b border-[#DCE2DC] dark:border-[#3A443D] gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setMobileTab('config')}
          className={cn(
            "flex-1 min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap px-3",
            mobileTab === 'config'
              ? "bg-[#287653] text-white shadow-xs"
              : "bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-300"
          )}
        >
          <Settings2 className="w-4 h-4 shrink-0" />
          <span>Input & Action</span>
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
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>Output Lists</span>
          {(successList.length > 0 || unmodifiedList.length > 0) && (
            <span className={cn(
              "px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums",
              mobileTab === 'results' ? "bg-white/20 text-white" : "bg-[#287653] text-white"
            )}>
              {successList.length}
            </span>
          )}
        </button>
      </div>

      <div className="flex flex-col lg:flex-row flex-1 min-h-0 overflow-hidden">
        {/* Left Config */}
        <div className={cn(
          "w-full lg:w-[350px] xl:w-[380px] shrink-0 lg:border-r border-[#DCE2DC] dark:border-[#3A443D] bg-white dark:bg-[#1F2420] flex-col flex-1 lg:flex-none min-h-0",
          mobileTab === 'config' ? 'flex' : 'hidden lg:flex'
        )}>
          <div className="p-4 border-b border-[#DCE2DC] dark:border-[#3A443D] flex items-center gap-2 text-zinc-900 dark:text-zinc-100 font-semibold text-base shrink-0">
            <Settings2 className="w-4 h-4 text-[#287653] dark:text-[#75B992]" />
            URL Processor
          </div>
          
          <div className="p-4 space-y-4 flex-1 overflow-y-auto custom-scrollbar">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300">URLs to Process</label>
                <label className="cursor-pointer flex items-center gap-1 text-xs text-[#287653] hover:text-[#216345] dark:text-[#75B992] font-medium whitespace-nowrap">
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
                    <div key={idx} className="flex items-center gap-1.5 bg-[#287653]/10 text-[#287653] dark:text-[#75B992] px-2.5 py-1 rounded-lg border border-[#287653]/20 text-xs">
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
                value={inputUrls}
                onChange={(e) => setInputUrls(e.target.value)}
                placeholder="Paste URLs here, one per line..."
                className="w-full h-36 bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl p-3 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#287653]/40 resize-none font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-2">Action</label>
              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2 text-xs sm:text-sm cursor-pointer">
                  <input 
                    type="radio" 
                    name="processType" 
                    checked={processType === 'remove_duplicates'} 
                    onChange={() => setProcessType('remove_duplicates')}
                    className="text-[#287653] focus:ring-[#287653]"
                  />
                  Remove Duplicates Only
                </label>
                <label className="flex items-center gap-2 text-xs sm:text-sm cursor-pointer font-medium text-[#287653] dark:text-[#75B992]">
                  <input 
                    type="radio" 
                    name="processType" 
                    checked={processType === 'purify'} 
                    onChange={() => setProcessType('purify')}
                    className="text-[#287653] focus:ring-[#287653]"
                  />
                  Purify Web Links (HTTP/HTTPS only)
                </label>
                <label className="flex items-center gap-2 text-xs sm:text-sm cursor-pointer">
                  <input 
                    type="radio" 
                    name="processType" 
                    checked={processType === 'polish'} 
                    onChange={() => setProcessType('polish')}
                    className="text-[#287653] focus:ring-[#287653]"
                  />
                  Polish URL (Remove part after match)
                </label>
                <label className="flex items-center gap-2 text-xs sm:text-sm cursor-pointer">
                  <input 
                    type="radio" 
                    name="processType" 
                    checked={processType === 'filter'} 
                    onChange={() => setProcessType('filter')}
                    className="text-[#287653] focus:ring-[#287653]"
                  />
                  Filter URLs (Keep matching)
                </label>
                <label className="flex items-center gap-2 text-xs sm:text-sm cursor-pointer">
                  <input 
                    type="radio" 
                    name="processType" 
                    checked={processType === 'exclude'} 
                    onChange={() => setProcessType('exclude')}
                    className="text-[#287653] focus:ring-[#287653]"
                  />
                  Exclude URLs (Remove matching)
                </label>
              </div>
            </div>

            {(processType === 'filter' || processType === 'exclude') && (
              <div>
                <label className="flex items-center gap-2 text-xs sm:text-sm cursor-pointer text-zinc-700 dark:text-zinc-300">
                  <input 
                    type="checkbox" 
                    checked={useRegex} 
                    onChange={(e) => setUseRegex(e.target.checked)}
                    className="text-[#287653] focus:ring-[#287653] rounded border-zinc-300 dark:border-zinc-700"
                  />
                  Use Regular Expressions
                </label>
              </div>
            )}

            {processType === 'polish' && (
              <div>
                <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Match String to Remove After (e.g. &quot;?&quot;, &quot;#&quot;, &quot;id=&quot;)</label>
                <input 
                  type="text" 
                  value={polishMatchStr}
                  onChange={(e) => setPolishMatchStr(e.target.value)}
                  placeholder="String to match..."
                  className="w-full bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-lg p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#287653]/40"
                />
              </div>
            )}

            {processType === 'filter' && (
              <div>
                <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Filter String (Comma separated, keep URLs containing any)</label>
                <input 
                  type="text" 
                  value={filterMatchStr}
                  onChange={(e) => setFilterMatchStr(e.target.value)}
                  placeholder="e.g. blog, news..."
                  className="w-full bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-lg p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#287653]/40"
                />
              </div>
            )}

            {processType === 'exclude' && (
              <div>
                <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Exclude String (Comma separated, remove URLs containing any)</label>
                <input 
                  type="text" 
                  value={excludeMatchStr}
                  onChange={(e) => setExcludeMatchStr(e.target.value)}
                  placeholder="e.g. .jpg, .mp4, admin..."
                  className="w-full bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-lg p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#287653]/40"
                />
              </div>
            )}

            {error && (
              <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-lg px-3 py-2">
                {error}
              </p>
            )}
          </div>

          <div className="p-3.5 sm:p-4 border-t border-[#DCE2DC] dark:border-[#3A443D] flex flex-col gap-2 shrink-0 bg-white dark:bg-[#1F2420]">
            <button 
              onClick={handleProcess}
              className="w-full min-h-[44px] bg-[#287653] hover:bg-[#216345] text-white font-semibold py-2.5 rounded-xl transition-all shadow-xs active:scale-[0.98] flex items-center justify-center gap-2 text-sm"
            >
              <Play className="w-4 h-4 fill-current" />
              Process URLs
            </button>

            <button
              type="button"
              onClick={handleResetDefaults}
              className="w-full min-h-[38px] py-2 px-3 rounded-xl border border-[#DCE2DC] dark:border-[#3A443D] bg-[#F0F2EF] dark:bg-[#262D28] hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-600 dark:text-zinc-300 transition-all text-xs font-medium flex items-center justify-center gap-2"
              title="Reset all processor parameters to factory defaults"
            >
              <RotateCcw className={cn("w-3.5 h-3.5", resetFeedback && "animate-spin text-[#287653]")} />
              <span>{resetFeedback ? "Defaults Restored!" : "Reset Defaults"}</span>
            </button>
          </div>
        </div>

        {/* Right Output Lists */}
        <div className={cn(
          "flex-1 flex-col min-w-0 min-h-0 bg-[#F7F8F6] dark:bg-[#171B18] p-3 sm:p-4 gap-3 sm:gap-4 overflow-y-auto lg:overflow-hidden",
          mobileTab === 'results' ? 'flex' : 'hidden lg:flex'
        )}>
          <div className="flex-1 min-h-[200px] bg-white dark:bg-[#1F2420] rounded-xl border border-[#DCE2DC] dark:border-[#3A443D] p-3.5 sm:p-4 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3 shrink-0">
              <h3 className="text-xs sm:text-sm font-semibold text-zinc-800 dark:text-zinc-200 flex items-center gap-2 whitespace-nowrap">
                <CheckCircle2 className="w-4 h-4 text-[#287653] dark:text-[#75B992]" />
                Success / Matches (<span className="font-mono tabular-nums">{successList.length}</span>)
              </h3>
              <div className="flex items-center gap-1.5 shrink-0">
                <button 
                  onClick={() => copyList(successList, 'success')}
                  disabled={successList.length === 0}
                  className="text-xs bg-[#287653]/10 text-[#287653] dark:text-[#75B992] px-2.5 py-1.5 rounded-lg hover:bg-[#287653]/20 transition-colors flex items-center gap-1.5 disabled:opacity-50 font-medium whitespace-nowrap"
                >
                  {copiedSuccess ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedSuccess ? 'Copied' : 'Copy'}
                </button>
                <button 
                  onClick={() => downloadList(successList, 'success')}
                  disabled={successList.length === 0}
                  className="text-xs bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-700 dark:text-zinc-200 px-2.5 py-1.5 rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors flex items-center gap-1.5 disabled:opacity-50 font-medium whitespace-nowrap border border-[#DCE2DC] dark:border-[#3A443D]"
                  title="Download as TXT file"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl p-3 custom-scrollbar text-xs sm:text-sm font-mono whitespace-pre-wrap break-all flex flex-col gap-2">
              {successList.length > 0 ? (
                <>
                  <div>{successList.slice(0, visibleSuccessCount).join('\n')}</div>
                  {successList.length > visibleSuccessCount && (
                    <div className="flex items-center gap-3 pt-2 pb-1 border-t border-[#DCE2DC] dark:border-[#3A443D] mt-auto">
                      <span className="text-xs text-zinc-500 font-mono tabular-nums">Showing {visibleSuccessCount} of {successList.length}</span>
                      <button 
                        onClick={() => setVisibleSuccessCount(p => p + 500)}
                        className="text-xs font-medium text-[#287653] dark:text-[#75B992]"
                      >
                        Load More
                      </button>
                      <button 
                        onClick={() => setVisibleSuccessCount(successList.length)}
                        className="text-xs font-medium text-[#287653] dark:text-[#75B992]"
                      >
                        Expand All
                      </button>
                    </div>
                  )}
                </>
              ) : <span className="text-zinc-400">No results yet...</span>}
            </div>
          </div>

          {processType !== 'remove_duplicates' && (
            <div className="flex-1 min-h-[200px] bg-white dark:bg-[#1F2420] rounded-xl border border-[#DCE2DC] dark:border-[#3A443D] p-3.5 sm:p-4 flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3 shrink-0">
                <h3 className="text-xs sm:text-sm font-semibold text-zinc-800 dark:text-zinc-200 flex items-center gap-2 whitespace-nowrap">
                  <FileX className="w-4 h-4 text-amber-500" />
                  Unmodified / No Match (<span className="font-mono tabular-nums">{unmodifiedList.length}</span>)
                </h3>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button 
                    onClick={() => copyList(unmodifiedList, 'unmodified')}
                    disabled={unmodifiedList.length === 0}
                    className="text-xs bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 px-2.5 py-1.5 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors flex items-center gap-1.5 disabled:opacity-50 font-medium whitespace-nowrap"
                  >
                    {copiedUnmodified ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedUnmodified ? 'Copied' : 'Copy'}
                  </button>
                  <button 
                    onClick={() => downloadList(unmodifiedList, 'unmodified')}
                    disabled={unmodifiedList.length === 0}
                    className="text-xs bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-700 dark:text-zinc-200 px-2.5 py-1.5 rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors flex items-center gap-1.5 disabled:opacity-50 font-medium whitespace-nowrap border border-[#DCE2DC] dark:border-[#3A443D]"
                    title="Download as TXT file"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl p-3 custom-scrollbar text-xs sm:text-sm font-mono whitespace-pre-wrap break-all flex flex-col gap-2">
                {unmodifiedList.length > 0 ? (
                  <>
                    <div>{unmodifiedList.slice(0, visibleUnmodifiedCount).join('\n')}</div>
                    {unmodifiedList.length > visibleUnmodifiedCount && (
                      <div className="flex items-center gap-3 pt-2 pb-1 border-t border-[#DCE2DC] dark:border-[#3A443D] mt-auto">
                        <span className="text-xs text-zinc-500 font-mono tabular-nums">Showing {visibleUnmodifiedCount} of {unmodifiedList.length}</span>
                        <button 
                          onClick={() => setVisibleUnmodifiedCount(p => p + 500)}
                          className="text-xs font-medium text-amber-600 dark:text-amber-400"
                        >
                          Load More
                        </button>
                        <button 
                          onClick={() => setVisibleUnmodifiedCount(unmodifiedList.length)}
                          className="text-xs font-medium text-amber-600 dark:text-amber-400"
                        >
                          Expand All
                        </button>
                      </div>
                    )}
                  </>
                ) : <span className="text-zinc-400">No results yet...</span>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
