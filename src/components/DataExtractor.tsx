import { AlignLeft, CheckCircle2, Copy, Download, FileText, Link as LinkIcon, Trash2, Upload, X } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { cn, extractCleanUrlsFromText } from '../lib/utils';

export function DataExtractor() {
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [showOutput, setShowOutput] = useState(false);
  const [outputLabel, setOutputLabel] = useState('Output');
  
  // Live Counters
  const [inputLinksCount, setInputLinksCount] = useState(0);
  const [inputParagraphsCount, setInputParagraphsCount] = useState(0);

  // Toast State
  const [toastMessage, setToastMessage] = useState('');
  const [showToast, setShowToast] = useState(false);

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

  const urlRegex = /(https?:\/\/[^\s<>"]+)/g;

  // Live tracking logic
  useEffect(() => {
    let combinedText = input;
    if (attachedFiles.length > 0) {
      combinedText += '\n' + attachedFiles.map(f => f.content).join('\n');
    }

    // Count links
    const matches = combinedText.match(urlRegex);
    setInputLinksCount(matches ? matches.length : 0);

    // Count paragraphs
    const lines = combinedText.split('\n');
    let pCount = 0;
    for (const line of lines) {
      const lineWithoutUrls = line.replace(urlRegex, '');
      const cleanLine = lineWithoutUrls.replace(/^[.\s]+|[.\s]+$/g, '').trim();
      if (cleanLine.length > 0) {
        pCount++;
      }
    }
    setInputParagraphsCount(pCount);
  }, [input, attachedFiles]);

  const showToastMessage = useCallback((message: string) => {
    setToastMessage(message);
    setShowToast(true);
    setTimeout(() => {
      setShowToast(false);
    }, 2500);
  }, []);

  const handleClear = () => {
    setInput('');
    setOutput('');
    setShowOutput(false);
    setInputLinksCount(0);
    setInputParagraphsCount(0);
  };

  const handleCopy = () => {
    if (!output) return;
    navigator.clipboard.writeText(output);
    showToastMessage('Copied!');
  };

  const handleDownload = (format: 'txt' | 'csv' | 'json') => {
    if (!output.trim()) return;
    const lines = output.split('\n').filter(Boolean);
    let content = '';
    let type = '';
    let ext = '';

    if (format === 'txt') {
      content = output;
      type = 'text/plain;charset=utf-8;';
      ext = 'txt';
    } else if (format === 'csv') {
      content = 'Item\n' + lines.map(l => `"${l.replace(/"/g, '""')}"`).join('\n');
      type = 'text/csv;charset=utf-8;';
      ext = 'csv';
    } else if (format === 'json') {
      content = JSON.stringify(lines, null, 2);
      type = 'application/json;charset=utf-8;';
      ext = 'json';
    }

    const blob = new Blob([content], { type });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = `extracted_data_(${lines.length}).${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(href);
    showToastMessage(`Downloaded .${ext}`);
  };

  const getCombinedInput = () => {
    let combinedText = input;
    if (attachedFiles.length > 0) {
      combinedText += '\n' + attachedFiles.map(f => f.content).join('\n');
      // Intentionally not clearing attachedFiles here so user can run multiple actions on them
    }
    return combinedText;
  };

  const handleFilterLinks = () => {
    const combinedInput = getCombinedInput();
    const cleanUrls = extractCleanUrlsFromText(combinedInput);
    if (cleanUrls.length === 0) {
      setOutput('');
      setShowOutput(true);
      setOutputLabel('Output: 0 Links');
      showToastMessage('No links found');
      return;
    }

    setOutput(cleanUrls.join('\n'));
    setShowOutput(true);
    setOutputLabel(`Output: ${cleanUrls.length} Unique Links`);
    showToastMessage('Links Filtered Cleanly!');
  };

  const handleSanitizeParagraphs = () => {
    const combinedInput = getCombinedInput();
    const lines = combinedInput.split('\n');
    const cleanLines: string[] = [];

    for (const line of lines) {
      const lineWithoutUrls = line.replace(urlRegex, '');
      const cleanLine = lineWithoutUrls.replace(/^[.\s]+|[.\s]+$/g, '').trim();
      if (cleanLine.length > 0) {
        cleanLines.push(cleanLine);
      }
    }

    setOutput(cleanLines.join('\n\n'));
    setShowOutput(true);
    setOutputLabel(`Output: ${cleanLines.length} Paragraphs`);
    showToastMessage('Paragraphs Sanitized!');
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-[#F7F8F6] dark:bg-[#171B18] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] p-3.5 sm:p-5 lg:p-6 overflow-y-auto custom-scrollbar relative">
      {/* Toast Notification */}
      <div 
        className={cn(
          "fixed top-4 left-4 right-4 md:left-auto md:w-auto z-[100] flex items-center justify-center gap-2 bg-[#287653] text-white px-4 py-2.5 rounded-xl shadow-lg transition-all duration-300 ease-in-out transform",
          showToast ? "translate-y-0 opacity-100" : "-translate-y-full opacity-0 pointer-events-none md:-translate-y-0 md:translate-x-full"
        )}
      >
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        <span className="font-medium text-sm">{toastMessage}</span>
      </div>

      <div className="max-w-4xl w-full mx-auto space-y-4 sm:space-y-5 pb-4">
        {/* Header */}
        <div className="space-y-1">
          <h1 className="text-lg sm:text-xl font-semibold text-zinc-900 dark:text-zinc-100">Data Extractor &amp; Filtering Tool</h1>
          <p className="text-zinc-500 dark:text-zinc-400 text-xs sm:text-sm leading-relaxed">
            A local sandboxed text parser to extract links and sanitize raw text dumps without any backend dependency.
          </p>
        </div>

        {/* Input Section */}
        <div className="bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden flex flex-col">
          <div className="bg-[#F0F2EF] dark:bg-[#262D28] px-3 sm:px-4 py-2.5 border-b border-[#DCE2DC] dark:border-[#3A443D] flex flex-wrap gap-2 justify-between items-center">
            <div className="flex flex-wrap gap-2 sm:gap-3 text-xs font-medium text-zinc-600 dark:text-zinc-300">
              <div className="flex items-center gap-1.5 bg-white dark:bg-[#1F2420] px-2.5 py-1 rounded-lg border border-[#DCE2DC] dark:border-[#3A443D] font-mono tabular-nums">
                <LinkIcon className="w-3.5 h-3.5 text-[#287653] dark:text-[#75B992]" />
                <span>Links: {inputLinksCount}</span>
              </div>
              <div className="flex items-center gap-1.5 bg-white dark:bg-[#1F2420] px-2.5 py-1 rounded-lg border border-[#DCE2DC] dark:border-[#3A443D] font-mono tabular-nums">
                <AlignLeft className="w-3.5 h-3.5 text-zinc-500" />
                <span>Paragraphs: {inputParagraphsCount}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <label className="cursor-pointer flex items-center gap-1 text-zinc-600 dark:text-zinc-300 hover:text-[#287653] dark:hover:text-[#75B992] transition-colors px-2 py-1 rounded-md text-xs font-medium whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                <span>Upload</span>
                <input 
                  type="file" 
                  multiple 
                  className="hidden" 
                  onChange={handleFileUpload} 
                />
              </label>
              <button 
                onClick={handleClear}
                className="flex items-center gap-1 text-zinc-500 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors px-2 py-1 rounded-md text-xs font-medium whitespace-nowrap"
                title="Clear Input"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            </div>
          </div>
          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3 sm:px-4 py-2 border-b border-[#DCE2DC] dark:border-[#3A443D]">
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
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste your raw data here..."
            className="w-full h-44 sm:h-56 p-3.5 sm:p-4 bg-transparent resize-none focus:outline-none text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400 dark:placeholder:text-zinc-600 font-mono text-xs sm:text-sm custom-scrollbar"
          />
        </div>

        {/* Action Buttons */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            onClick={handleFilterLinks}
            className="flex items-center justify-center gap-2 bg-[#287653] hover:bg-[#216345] text-white font-semibold py-3 px-4 rounded-xl transition-all shadow-xs active:scale-[0.98] text-sm"
          >
            <LinkIcon className="w-4 h-4" />
            Filter Links
          </button>
          <button
            onClick={handleSanitizeParagraphs}
            className="flex items-center justify-center gap-2 bg-zinc-900 dark:bg-zinc-100 hover:opacity-90 text-white dark:text-zinc-900 font-semibold py-3 px-4 rounded-xl transition-all shadow-xs active:scale-[0.98] text-sm"
          >
            <AlignLeft className="w-4 h-4" />
            Sanitize Paragraphs
          </button>
        </div>

        {/* Output Section */}
        {showOutput && (
          <div className="bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden flex flex-col">
            <div className="bg-[#F0F2EF] dark:bg-[#262D28] px-3 sm:px-4 py-2.5 border-b border-[#DCE2DC] dark:border-[#3A443D] flex flex-wrap gap-2 justify-between items-center">
              <span className="text-xs font-semibold text-[#287653] dark:text-[#75B992] uppercase tracking-wider truncate">
                {outputLabel}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button 
                  onClick={() => handleDownload('txt')}
                  className="flex items-center gap-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 bg-white dark:bg-[#1F2420] border border-[#DCE2DC] dark:border-[#3A443D] hover:bg-zinc-100 dark:hover:bg-zinc-800 px-2.5 py-1.5 rounded-lg whitespace-nowrap"
                  title="Download clean text file"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>TXT</span>
                </button>
                <button 
                  onClick={() => handleDownload('csv')}
                  className="flex items-center gap-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 bg-white dark:bg-[#1F2420] border border-[#DCE2DC] dark:border-[#3A443D] hover:bg-zinc-100 dark:hover:bg-zinc-800 px-2.5 py-1.5 rounded-lg whitespace-nowrap"
                  title="Download CSV spreadsheet"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV</span>
                </button>
                <button 
                  onClick={handleCopy}
                  className="flex items-center gap-1 text-xs font-semibold text-white bg-[#287653] hover:bg-[#216345] px-2.5 py-1.5 rounded-lg whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </button>
              </div>
            </div>
            <textarea
              readOnly
              value={output}
              className="w-full h-48 sm:h-60 p-3.5 sm:p-4 bg-[#F7F8F6] dark:bg-[#171B18] resize-none focus:outline-none text-zinc-800 dark:text-zinc-200 font-mono text-xs sm:text-sm custom-scrollbar"
            />
          </div>
        )}
      </div>
    </div>
  );
}
