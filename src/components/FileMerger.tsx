import { Download, File as FileIcon, FileText, Globe, Layers, Merge, Trash2, Upload, X } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import React, { useRef, useState } from 'react';
import { Session } from '../lib/firebase';

// Setting up pdf.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;

interface FileMergerProps {
  session: Session | null;
  userId: string | null;
  onSessionCreated: (id: string) => void;
}

interface ParsedFile {
  id: string;
  name: string;
  type: string;
  category: string;
  content: string;
  originalFile: File;
}

export function FileMerger({ session, userId, onSessionCreated }: FileMergerProps) {
  const [files, setFiles] = useState<ParsedFile[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number; message: string }>({ current: 0, total: 0, message: '' });
  const fileInputRef = useRef<HTMLInputElement>(null);

  const getCategory = (type: string, name: string) => {
    if (type.includes('pdf')) return 'PDF';
    if (type.includes('html')) return 'HTML';
    if (type.includes('markdown') || name.endsWith('.md')) return 'Markdown';
    if (type.includes('text') || name.endsWith('.txt')) return 'Text';
    if (type.includes('json')) return 'JSON';
    return 'Other';
  };

  const processFile = async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      
      reader.onload = async (e) => {
        const result = e.target?.result;
        if (!result) return resolve('');

        const category = getCategory(file.type, file.name);
        
        if (category === 'PDF') {
          try {
            const typedarray = new Uint8Array(result as ArrayBuffer);
            const pdf = await (pdfjsLib as any).getDocument({ data: typedarray }).promise;
            let fullText = '';
            for (let i = 1; i <= pdf.numPages; i++) {
              const page = await pdf.getPage(i);
              const textContent = await page.getTextContent();
              const pageText = textContent.items.map((item: any) => item.str).join(' ');
              fullText += pageText + '\n\n';
            }
            resolve(fullText);
          } catch (err) {
            console.error('Error parsing PDF:', err);
            resolve(`[Error parsing PDF: ${file.name}]`);
          }
        } else if (category === 'HTML') {
            const text = result as string;
            const parser = new DOMParser();
            const doc = parser.parseFromString(text, 'text/html');
            resolve(doc.body.textContent || '');
        } else {
            resolve(result as string);
        }
      };

      reader.onerror = () => reject(new Error('Failed to read file'));

      if (file.type.includes('pdf')) {
        reader.readAsArrayBuffer(file);
      } else {
        reader.readAsText(file);
      }
    });
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files;
    if (!selectedFiles || selectedFiles.length === 0) return;

    setIsProcessing(true);
    setProgress({ current: 0, total: selectedFiles.length, message: 'Processing files...' });

    const newParsedFiles: ParsedFile[] = [];
    
    for (let i = 0; i < selectedFiles.length; i++) {
      const file = selectedFiles[i];
      setProgress({ current: i + 1, total: selectedFiles.length, message: `Processing ${file.name}...` });
      
      try {
        const content = await processFile(file);
        newParsedFiles.push({
          id: Math.random().toString(36).substring(7),
          name: file.name,
          type: file.type,
          category: getCategory(file.type, file.name),
          content: content,
          originalFile: file
        });
      } catch (err) {
        console.error(`Failed to process ${file.name}:`, err);
      }
    }

    setFiles(prev => [...prev, ...newParsedFiles]);
    setIsProcessing(false);
    setProgress({ current: 0, total: 0, message: '' });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeFile = (id: string) => {
    setFiles(files.filter(f => f.id !== id));
  };

  const generateMarkdown = (categorize: boolean) => {
    let md = '# Merged Files\n\n';
    
    if (categorize) {
      const categories = [...new Set(files.map(f => f.category))];
      categories.forEach(category => {
        md += `## Category: ${category}\n\n`;
        const categoryFiles = files.filter(f => f.category === category);
        categoryFiles.forEach(file => {
          md += `### File: ${file.name}\n\n`;
          md += `${file.content.trim()}\n\n`;
          md += `---\n\n`;
        });
      });
    } else {
      files.forEach(file => {
        md += `### File: ${file.name}\n\n`;
        md += `${file.content.trim()}\n\n`;
        md += `---\n\n`;
      });
    }
    
    return md;
  };

  const downloadMarkdown = (categorize: boolean) => {
    const md = generateMarkdown(categorize);
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `merged-files-${new Date().toISOString().split('T')[0]}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadPDF = async () => {
    setIsProcessing(true);
    setProgress({ current: 0, total: 1, message: 'Generating PDF...' });
    
    try {
        // Dynamically import html2pdf
        const html2pdf = (await import('html2pdf.js')).default;
        
        // Convert Markdown-like structure to HTML for PDF rendering
        const container = document.createElement('div');
        container.style.padding = '20px';
        container.style.fontFamily = 'sans-serif';
        container.style.lineHeight = '1.6';
        
        let htmlContent = '<h1>Merged Files</h1>';
        files.forEach(file => {
            htmlContent += `<h2>File: ${file.name}</h2>`;
            htmlContent += `<pre style="white-space: pre-wrap; font-family: monospace; background: #f4f4f5; padding: 10px; border-radius: 8px;">${file.content.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre><hr/>`;
        });
        
        container.innerHTML = htmlContent;
        
        const opt = {
          margin:       10,
          filename:     `merged-files-${new Date().toISOString().split('T')[0]}.pdf`,
          image:        { type: 'jpeg' as const, quality: 0.98 },
          html2canvas:  { scale: 2 },
          jsPDF:        { unit: 'mm' as const, format: 'a4' as const, orientation: 'portrait' as const }
        };
        
        await html2pdf().set(opt).from(container).save();
    } catch (err) {
        console.error("Error generating PDF:", err);
        alert("Failed to generate PDF. Please try again.");
    } finally {
        setIsProcessing(false);
        setProgress({ current: 0, total: 0, message: '' });
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-white dark:bg-[#1F2420] rounded-2xl border border-[#DCE2DC] dark:border-[#3A443D] overflow-hidden relative">
      <div className="flex flex-col lg:flex-row flex-1 min-h-0 overflow-y-auto lg:overflow-hidden">
        
        {/* Left Column: Input */}
        <div className="w-full lg:w-[340px] xl:w-[380px] shrink-0 bg-white dark:bg-[#1F2420] border-b lg:border-b-0 lg:border-r border-[#DCE2DC] dark:border-[#3A443D] flex flex-col lg:min-h-0">
          <div className="flex-1 lg:overflow-y-auto p-4 sm:p-5 space-y-5 custom-scrollbar">
            <div>
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 mb-1.5">
                <Merge className="w-5 h-5 text-[#287653] dark:text-[#75B992]" />
                File Merger
              </h2>
              <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                Upload PDF, HTML, MD, TXT, or JSON files and merge them into a single Markdown or PDF file.
              </p>
            </div>

            <div className="space-y-4">
              <div className="border-2 border-dashed border-[#DCE2DC] dark:border-[#3A443D] rounded-xl p-6 sm:p-8 flex flex-col items-center justify-center text-center bg-[#F7F8F6] dark:bg-[#171B18] hover:bg-[#F0F2EF] dark:hover:bg-[#262D28] transition-colors cursor-pointer" onClick={() => fileInputRef.current?.click()}>
                <Upload className="w-7 h-7 text-[#287653] dark:text-[#75B992] mb-2.5" />
                <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Click to upload files</p>
                <p className="text-xs text-zinc-500 mt-1">Supports PDF, MD, HTML, TXT, JSON</p>
                <input 
                  type="file" 
                  multiple 
                  className="hidden" 
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  accept=".pdf,.md,.txt,.html,.json,text/*,application/pdf"
                />
              </div>

              {isProcessing && (
                <div className="bg-[#287653]/10 p-3.5 rounded-xl border border-[#287653]/20">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs sm:text-sm font-medium text-[#287653] dark:text-[#75B992] truncate">{progress.message}</span>
                    <span className="text-xs font-mono tabular-nums text-[#287653] dark:text-[#75B992] shrink-0 ml-2">{progress.current} / {progress.total}</span>
                  </div>
                  <div className="h-1.5 w-full bg-[#287653]/20 rounded-full overflow-hidden">
                    <div 
                      className="h-full bg-[#287653] dark:bg-[#75B992] transition-all duration-300 ease-out rounded-full"
                      style={{ width: `${Math.max(5, (progress.current / Math.max(1, progress.total)) * 100)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Files & Actions */}
        <div className="flex-1 flex flex-col min-w-0 min-h-[280px] bg-[#F7F8F6] dark:bg-[#171B18] relative">
          <div className="px-4 py-3 border-b border-[#DCE2DC] dark:border-[#3A443D] bg-white dark:bg-[#1F2420] flex justify-between items-center shrink-0 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="w-4 h-4 text-[#287653] dark:text-[#75B992] shrink-0" />
              <h3 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                Uploaded Files (<span className="font-mono tabular-nums">{files.length}</span>)
              </h3>
            </div>
            
            {files.length > 0 && (
              <button onClick={() => setFiles([])} className="text-xs text-red-600 hover:text-red-700 flex items-center gap-1 font-medium bg-red-50 dark:bg-red-950/30 hover:bg-red-100 px-2.5 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0">
                <Trash2 className="w-3.5 h-3.5" />
                Clear All
              </button>
            )}
          </div>
          
          <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 custom-scrollbar">
            {files.length === 0 ? (
              <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-zinc-500 dark:text-zinc-400 space-y-3">
                <div className="w-14 h-14 rounded-2xl bg-[#F0F2EF] dark:bg-[#262D28] flex items-center justify-center">
                  <FileIcon className="w-7 h-7 text-zinc-400" />
                </div>
                <p className="text-sm font-medium">No files uploaded yet.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 content-start">
                {files.map((file) => (
                  <div key={file.id} className="bg-white dark:bg-[#1F2420] border border-[#DCE2DC] dark:border-[#3A443D] rounded-xl p-3.5 flex items-start gap-3 transition-colors group relative">
                    <div className="w-9 h-9 rounded-lg bg-[#F0F2EF] dark:bg-[#262D28] flex items-center justify-center shrink-0">
                      {file.category === 'PDF' && <FileText className="w-4 h-4 text-red-500" />}
                      {file.category === 'Markdown' && <FileText className="w-4 h-4 text-[#287653]" />}
                      {file.category === 'HTML' && <Globe className="w-4 h-4 text-orange-500" />}
                      {file.category === 'JSON' && <FileIcon className="w-4 h-4 text-amber-500" />}
                      {file.category === 'Text' && <FileText className="w-4 h-4 text-zinc-500" />}
                      {file.category === 'Other' && <FileIcon className="w-4 h-4 text-zinc-500" />}
                    </div>
                    <div className="flex-1 min-w-0 pr-7">
                      <h4 className="text-xs sm:text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate" title={file.name}>
                        {file.name}
                      </h4>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-[11px] bg-[#F0F2EF] dark:bg-[#262D28] text-zinc-600 dark:text-zinc-400 px-2 py-0.5 rounded-md font-medium">
                          {file.category}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-zinc-500 truncate">
                          {(file.content.length).toLocaleString()} chars
                        </span>
                      </div>
                    </div>
                    <button 
                      onClick={() => removeFile(file.id)}
                      className="absolute top-2.5 right-2.5 p-1.5 text-zinc-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-all"
                      title="Remove file"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          
          {files.length > 0 && (
            <div className="p-3.5 sm:p-4 border-t border-[#DCE2DC] dark:border-[#3A443D] bg-white dark:bg-[#1F2420] shrink-0 flex flex-wrap gap-2.5">
              <button
                onClick={() => downloadMarkdown(false)}
                disabled={isProcessing}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-zinc-900 dark:bg-zinc-100 hover:opacity-90 text-white dark:text-zinc-900 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Single MD
              </button>
              <button
                onClick={() => downloadMarkdown(true)}
                disabled={isProcessing}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-[#287653] hover:bg-[#216345] text-white px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap"
              >
                <Layers className="w-4 h-4" />
                Categorized MD
              </button>
              <button
                onClick={downloadPDF}
                disabled={isProcessing}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-[#F0F2EF] dark:bg-[#262D28] hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 border border-[#DCE2DC] dark:border-[#3A443D] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap"
              >
                <FileText className="w-4 h-4" />
                Export PDF
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
