import React, { useState } from 'react';
import { Search, Loader2, Copy, Check, CheckSquare, Square, DownloadCloud } from 'lucide-react';
import { cn } from '../../lib/utils';

interface YTVideo {
  id: string;
  title: string;
  url: string;
  duration: string;
  thumbnail: string;
  channel: string;
  views: number;
}

export default function YouTubeSearch() {
  const [query, setQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [results, setResults] = useState<YTVideo[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [exportedVideos, setExportedVideos] = useState<YTVideo[]>([]);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [mobileTab, setMobileTab] = useState<'search' | 'exported'>('search');

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;

    setIsSearching(true);
    setError('');
    
    try {
      const res = await fetch(`/api/yt/search?q=${encodeURIComponent(query)}`);
      if (!res.ok) throw new Error('Search failed');
      const data = await res.json();
      setResults(data);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsSearching(false);
    }
  };

  const toggleSelect = (id: string) => {
    const newSet = new Set(selectedIds);
    if (newSet.has(id)) newSet.delete(id);
    else newSet.add(id);
    setSelectedIds(newSet);
  };

  const selectAll = () => {
    if (selectedIds.size === results.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(results.map(r => r.id)));
    }
  };

  const handleExport = () => {
    const selected = results.filter(r => selectedIds.has(r.id));
    setExportedVideos(prev => {
      const existingIds = new Set(prev.map(p => p.id));
      const newVids = selected.filter(s => !existingIds.has(s.id));
      return [...prev, ...newVids];
    });
    setSelectedIds(new Set());
    setMobileTab('exported');
  };

  const copyExportedLinks = () => {
    const text = exportedVideos.map(v => v.url).join('\n');
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden relative">
      {/* Mobile / Tablet Switcher (< 1024px) */}
      <div className="lg:hidden flex items-center p-1.5 bg-white dark:bg-[#1F2420] border-b border-[#DCE2DC] dark:border-[#3A443D] gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setMobileTab('search')}
          className={cn(
            "flex-1 min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap px-3",
            mobileTab === 'search'
              ? "bg-[#287653] text-white shadow-xs"
              : "bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-300"
          )}
        >
          <Search className="w-4 h-4 shrink-0" />
          <span>Search Videos</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('exported')}
          className={cn(
            "flex-1 min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap px-3",
            mobileTab === 'exported'
              ? "bg-[#287653] text-white shadow-xs"
              : "bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-300"
          )}
        >
          <DownloadCloud className="w-4 h-4 shrink-0" />
          <span>Exported</span>
          {exportedVideos.length > 0 && (
            <span className={cn(
              "px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums",
              mobileTab === 'exported' ? "bg-white/20 text-white" : "bg-[#287653] text-white"
            )}>
              {exportedVideos.length}
            </span>
          )}
        </button>
      </div>

      <div className="flex flex-col lg:flex-row flex-1 min-h-0 overflow-hidden">
        {/* Left column: Search & Results */}
        <div className={cn(
          "flex-1 flex-col lg:border-r border-[#DCE2DC] dark:border-[#3A443D] min-w-0 min-h-0",
          mobileTab === 'search' ? 'flex' : 'hidden lg:flex'
        )}>
          <div className="p-3.5 sm:p-4 border-b border-[#DCE2DC] dark:border-[#3A443D] shrink-0">
            <form onSubmit={handleSearch} className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input 
                  type="text" 
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder="Search YouTube..."
                  className="w-full bg-[#F7F8F6] dark:bg-[#171B18] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#287653]/40"
                />
              </div>
              <button 
                type="submit"
                disabled={isSearching || !query.trim()}
                className="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-4 py-2.5 rounded-xl font-medium text-sm transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                {isSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                <span className="hidden sm:inline">Search</span>
              </button>
            </form>
            {error && <p className="text-red-500 text-xs mt-2">{error}</p>}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 custom-scrollbar bg-[#F7F8F6] dark:bg-[#171B18]">
            {results.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span className="text-xs font-mono tabular-nums font-medium text-zinc-600 dark:text-zinc-400">{results.length} Results</span>
                <div className="flex items-center gap-2">
                  <button onClick={selectAll} className="text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white px-2 py-1 whitespace-nowrap">
                    {selectedIds.size === results.length ? 'Deselect All' : 'Select All'}
                  </button>
                  <button 
                    onClick={handleExport}
                    disabled={selectedIds.size === 0}
                    className="flex items-center gap-1.5 bg-[#287653] text-white px-3 py-1.5 rounded-lg text-xs font-semibold hover:bg-[#216345] transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    <DownloadCloud className="w-3.5 h-3.5" />
                    Export (<span className="font-mono tabular-nums">{selectedIds.size}</span>)
                  </button>
                </div>
              </div>
            )}
            <div className="space-y-2.5">
              {results.map((video) => (
                <div 
                  key={video.id} 
                  onClick={() => toggleSelect(video.id)}
                  className={cn(
                    "flex gap-2.5 sm:gap-3 p-2 sm:p-2.5 rounded-xl border transition-colors cursor-pointer",
                    selectedIds.has(video.id) 
                      ? "bg-[#287653]/10 border-[#287653]/40" 
                      : "bg-white dark:bg-[#1F2420] border-[#DCE2DC] dark:border-[#3A443D] hover:border-[#287653]/40"
                  )}
                >
                  <div className="flex items-center justify-center pl-1 shrink-0">
                    {selectedIds.has(video.id) ? (
                      <CheckSquare className="w-4 h-4 text-[#287653] dark:text-[#75B992]" />
                    ) : (
                      <Square className="w-4 h-4 text-zinc-300 dark:text-zinc-600" />
                    )}
                  </div>
                  <img src={video.thumbnail} alt="" className="w-24 h-16 sm:w-32 sm:h-20 object-cover rounded-lg bg-zinc-200 dark:bg-zinc-800 shrink-0" />
                  <div className="flex-1 min-w-0 py-0.5">
                    <h4 className="font-semibold text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 line-clamp-2 leading-tight">{video.title}</h4>
                    <p className="text-[11px] text-zinc-500 mt-1 truncate">{video.channel}</p>
                    <div className="flex items-center gap-2.5 mt-1.5">
                      <span className="text-[10px] font-mono tabular-nums font-medium bg-[#F0F2EF] dark:bg-[#262D28] px-1.5 py-0.5 rounded text-zinc-600 dark:text-zinc-400">
                        {video.duration}
                      </span>
                      {video.views > 0 && (
                        <span className="text-[10px] font-mono tabular-nums text-zinc-500">
                          {new Intl.NumberFormat('en-US', { notation: 'compact' }).format(video.views)} views
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              {results.length === 0 && !isSearching && !error && (
                <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-zinc-400 dark:text-zinc-500 py-12">
                  <Search className="w-11 h-11 mb-3 opacity-25" />
                  <p className="text-sm font-medium">Search to find videos</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right column: Exported List */}
        <div className={cn(
          "w-full lg:w-[320px] xl:w-[360px] shrink-0 flex-col bg-white dark:bg-[#1F2420] min-h-0",
          mobileTab === 'exported' ? 'flex flex-1 lg:flex-none' : 'hidden lg:flex'
        )}>
          <div className="px-4 py-3 border-b border-[#DCE2DC] dark:border-[#3A443D] flex items-center justify-between shrink-0">
            <h3 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
              Exported Links (<span className="font-mono tabular-nums">{exportedVideos.length}</span>)
            </h3>
            <button 
              onClick={copyExportedLinks}
              disabled={exportedVideos.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-[#287653] bg-[#F0F2EF] dark:bg-[#262D28] rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap"
              title="Copy All"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#287653]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 custom-scrollbar">
            {exportedVideos.length === 0 ? (
              <div className="text-center text-xs sm:text-sm text-zinc-400 dark:text-zinc-500 mt-10">
                Select and export videos to build your list.
              </div>
            ) : (
              <div className="space-y-2">
                {exportedVideos.map((v, i) => (
                  <div key={i} className="text-xs bg-[#F7F8F6] dark:bg-[#171B18] p-2.5 rounded-xl border border-[#DCE2DC] dark:border-[#3A443D] truncate">
                    <a href={v.url} target="_blank" rel="noopener noreferrer" className="text-[#287653] dark:text-[#75B992] font-mono hover:underline">
                      {v.url}
                    </a>
                    <div className="text-zinc-500 mt-0.5 truncate">{v.title}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
