import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import * as cheerio from 'cheerio';
import { URL } from 'url';
import {
  ALL_MCP_SCOPE_IDS,
  hasCredentialScope,
  isCredentialExpired,
  MCP_SCOPE_CATALOG,
  type McpAuditLogEntry,
  type McpCredentialProfile,
  type McpEnvironmentType,
  type McpScopeId,
  type McpTransportType,
} from '../src/config/mcpScopes';
import { cleanAndExtractStructuredContent } from './htmlExtractor';

export interface McpServerDependencies {
  safeFetch: (url: string, config?: any, maxHops?: number, maxRetries?: number) => Promise<any>;
  isStaticAssetPath: (pathname: string) => boolean;
  isUrlDomainAllowed: (candidateUrl: string, startDomain: string, includeDomainsList?: string[]) => boolean;
  validateAndScoreUrlWithInstruction: (
    candidateUrl: string,
    startDomain: string,
    instruction: string,
    includeDomainsList?: string[]
  ) => boolean;
  sanitizeAndDecodeUrl: (rawHref: string) => string;
  extractPageMetadataAndEntities: ($: cheerio.CheerioAPI, htmlData: string, pageUrl: string) => any;
  geminiKeyPool: {
    generateContentWithFallback: (params: {
      contents: any;
      config?: any;
      preferredModel?: string;
    }) => Promise<{ text: string; keyUsed: string; modelUsed: string }>;
  };
}

export interface WorkspaceSessionSnapshot {
  id: string;
  title: string;
  type: string;
  url?: string;
  instruction?: string;
  aiSummary?: string;
  tags?: string[];
  notes?: string;
  isPinned?: boolean;
  isArchived?: boolean;
  resultsCount: number;
  results: string[];
  createdAt?: string;
  updatedAt?: string;
  source?: 'workspace' | 'agent';
  createdByCredential?: string;
}

interface McpToolDefinition {
  name: string;
  requiredScope: McpScopeId;
  description: string;
  inputSchema: Record<string, any>;
  exampleArgs: Record<string, any>;
  execute: (args: Record<string, any>, ctx: { credential: McpCredentialProfile; deps: McpServerDependencies }) => Promise<any>;
}

const REGISTRY_FILE = path.join(process.cwd(), '.mcp-registry.json');
const AUDIT_FILE = path.join(process.cwd(), '.mcp-audit.json');
const WORKSPACE_SESSIONS_FILE = path.join(process.cwd(), '.mcp-workspace-sessions.json');
const AGENT_SESSIONS_FILE = path.join(process.cwd(), '.mcp-agent-sessions.json');

const MAX_AUDIT_LOGS = 300;
const MAX_SESSIONS_CACHE = 120;

function readJsonFileSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonFileSafe(filePath: string, data: any) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.warn(`[MCP_STORAGE] Could not persist ${path.basename(filePath)}:`, err);
  }
}

function generateMcpToken(): string {
  return `wlc_mcp_${crypto.randomBytes(24).toString('hex')}`;
}

function sanitizeScopes(rawScopes: unknown): McpScopeId[] {
  if (!Array.isArray(rawScopes)) return [];
  const validSet = new Set<string>(ALL_MCP_SCOPE_IDS);
  return Array.from(new Set(rawScopes.filter((s): s is McpScopeId => typeof s === 'string' && validSet.has(s))));
}

function sanitizeEnvironment(raw: unknown): McpEnvironmentType {
  const allowed: McpEnvironmentType[] = ['multi_env', 'cli_terminal', 'ide_agent', 'cloud_agent', 'custom_script'];
  return typeof raw === 'string' && allowed.includes(raw as McpEnvironmentType)
    ? (raw as McpEnvironmentType)
    : 'multi_env';
}

function extractBearerToken(req: Request): string {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerToken = req.headers['x-mcp-token'] || req.headers['x-api-key'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const queryToken = req.query.token;
  if (typeof queryToken === 'string' && queryToken.trim()) {
    return queryToken.trim();
  }
  return '';
}

function detectTransport(req: Request, fallback: McpTransportType): McpTransportType {
  const header = req.headers['x-mcp-transport'];
  if (header === 'mcp-http' || header === 'mcp-stdio' || header === 'rest-cli') {
    return header;
  }
  return fallback;
}

function parseListInput(input: unknown): string[] {
  if (Array.isArray(input)) {
    return input.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof input === 'string') {
    return input
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function parseUrlLines(input: unknown): string[] {
  if (Array.isArray(input)) {
    return input.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof input === 'string') {
    return input
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

// Replicates URLProcessor.tsx exact processing logic on the server
function runUrlProcessor(params: {
  urls: string[];
  operation: 'remove_duplicates' | 'purify' | 'polish' | 'filter' | 'exclude';
  matchStr?: string;
  useRegex?: boolean;
}) {
  const lines = params.urls.map((l) => l.trim()).filter((l) => l !== '');
  const operation = params.operation || 'remove_duplicates';
  const matchStr = (params.matchStr || '').trim();
  const useRegex = Boolean(params.useRegex);

  let results: string[] = [];

  if (operation === 'remove_duplicates') {
    results = Array.from(new Set(lines));
  } else if (operation === 'purify') {
    const cleanUrlRegex = /https?:\/\/[a-zA-Z0-9\-\.]+\.[a-zA-Z]{2,}(?:\/[^\s"'\<\>\)\]\}\,]*)?/gi;
    const found: string[] = [];
    for (const line of lines) {
      const matches = line.match(cleanUrlRegex);
      if (matches) {
        for (const m of matches) {
          let cleaned = m.replace(/[\.\,\;\:\!\?\)\]\}\'"]+$/, '');
          try {
            const u = new URL(cleaned);
            found.push(u.href);
          } catch {
            // skip invalid
          }
        }
      }
    }
    results = Array.from(new Set(found));
  } else if (operation === 'polish') {
    const uniqueSet = new Set<string>();
    const polished: string[] = [];
    for (let line of lines) {
      try {
        let testUrl = line;
        if (!/^https?:\/\//i.test(testUrl)) {
          if (/^[a-zA-Z0-9\-\.]+\.[a-zA-Z]{2,}/.test(testUrl)) {
            testUrl = 'https://' + testUrl;
          } else {
            continue;
          }
        }
        const urlObj = new URL(testUrl);
        urlObj.hash = '';
        const paramsToRemove: string[] = [];
        urlObj.searchParams.forEach((_, key) => {
          if (
            key.startsWith('utm_') ||
            key === 'fbclid' ||
            key === 'gclid' ||
            key === 'ref' ||
            key === '_ga' ||
            key === 'si'
          ) {
            paramsToRemove.push(key);
          }
        });
        paramsToRemove.forEach((k) => urlObj.searchParams.delete(k));
        let finalHref = urlObj.href;
        if (finalHref.endsWith('/') && urlObj.pathname !== '/') {
          finalHref = finalHref.slice(0, -1);
        }
        if (!uniqueSet.has(finalHref)) {
          uniqueSet.add(finalHref);
          polished.push(finalHref);
        }
      } catch {
        // invalid
      }
    }
    results = polished;
  } else if (operation === 'filter' || operation === 'exclude') {
    if (!matchStr) {
      throw new Error(`Parameter "matchStr" is required for operation "${operation}".`);
    }
    let regex: RegExp | null = null;
    if (useRegex) {
      regex = new RegExp(matchStr, 'i');
    }
    const lowerMatch = matchStr.toLowerCase();
    const filtered = lines.filter((line) => {
      const matched = regex ? regex.test(line) : line.toLowerCase().includes(lowerMatch);
      return operation === 'filter' ? matched : !matched;
    });
    results = Array.from(new Set(filtered));
  } else {
    throw new Error(`Unsupported operation "${operation}". Allowed: remove_duplicates, purify, polish, filter, exclude.`);
  }

  return {
    operation,
    inputCount: lines.length,
    outputCount: results.length,
    removedCount: Math.max(0, lines.length - results.length),
    urls: results,
  };
}

// Replicates Extractor.tsx exact extraction & sanitization logic on the server
function runExtractCleanUrls(text: string): { count: number; urls: string[] } {
  const urlRegex = /https?:\/\/[^\s"'<>\]\)]+/gi;
  const matches = text.match(urlRegex) || [];
  const cleaned = matches
    .map((m) => m.replace(/[.,;:!?'")\]}]+$/, ''))
    .filter((u) => {
      try {
        new URL(u);
        return true;
      } catch {
        return false;
      }
    });
  const unique = Array.from(new Set(cleaned));
  return { count: unique.length, urls: unique };
}

function runSanitizeParagraphs(text: string): { originalLength: number; cleanedLength: number; text: string } {
  const cleaned = text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/https?:\/\/[^\s"'<>\]\)]+/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    originalLength: text.length,
    cleanedLength: cleaned.length,
    text: cleaned,
  };
}

export function registerMcpRoutes(app: Express, deps: McpServerDependencies) {
  let credentials: McpCredentialProfile[] = readJsonFileSafe<McpCredentialProfile[]>(REGISTRY_FILE, []);
  let auditLogs: McpAuditLogEntry[] = readJsonFileSafe<McpAuditLogEntry[]>(AUDIT_FILE, []);
  let workspaceSessions: WorkspaceSessionSnapshot[] = readJsonFileSafe<WorkspaceSessionSnapshot[]>(
    WORKSPACE_SESSIONS_FILE,
    []
  );
  let agentSessions: WorkspaceSessionSnapshot[] = readJsonFileSafe<WorkspaceSessionSnapshot[]>(
    AGENT_SESSIONS_FILE,
    []
  );

  const persistCredentials = () => writeJsonFileSafe(REGISTRY_FILE, credentials);
  const persistAuditLogs = () => writeJsonFileSafe(AUDIT_FILE, auditLogs);
  const persistWorkspaceSessions = () => writeJsonFileSafe(WORKSPACE_SESSIONS_FILE, workspaceSessions);
  const persistAgentSessions = () => writeJsonFileSafe(AGENT_SESSIONS_FILE, agentSessions);

  const appendAuditLog = (entry: Omit<McpAuditLogEntry, 'id' | 'timestamp'>) => {
    const fullEntry: McpAuditLogEntry = {
      id: `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    auditLogs.unshift(fullEntry);
    if (auditLogs.length > MAX_AUDIT_LOGS) {
      auditLogs = auditLogs.slice(0, MAX_AUDIT_LOGS);
    }
    persistAuditLogs();
    return fullEntry;
  };

  // =========================================================================
  // FULL TOOL CATALOG (14 tools across all 10 application scopes)
  // =========================================================================
  const TOOLS: McpToolDefinition[] = [
    {
      name: 'crawl_website',
      requiredScope: 'crawler:execute',
      description:
        'Crawl a website synchronously in single-page, subdirectory, or domain mode with depth, regex, extension, domain, and keyword filters.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Starting target URL (https://...)' },
          mode: { type: 'string', enum: ['single', 'subdir', 'domain'], default: 'subdir' },
          maxPages: { type: 'number', default: 15, description: 'Maximum pages to visit (1-100)' },
          maxDepth: { type: 'number', default: 2, description: 'Maximum link depth (0-5)' },
          includePatterns: { type: 'array', items: { type: 'string' }, description: 'Regex patterns URLs must match' },
          excludePatterns: { type: 'array', items: { type: 'string' }, description: 'Regex patterns to exclude' },
          excludeExtensions: { type: 'array', items: { type: 'string' }, description: 'File extensions to exclude (e.g. pdf, png)' },
          excludePaths: { type: 'array', items: { type: 'string' }, description: 'Path substrings to skip' },
          includeDomains: { type: 'array', items: { type: 'string' }, description: 'Extra domains allowed' },
          excludeDomains: { type: 'array', items: { type: 'string' }, description: 'Domains to skip' },
          fileTypes: { type: 'array', items: { type: 'string' }, description: 'Only return links ending in these extensions' },
          customRegex: { type: 'string', description: 'Custom regex filter applied to all links' },
          keywordFilters: { type: 'array', items: { type: 'string' }, description: 'Only emit pages containing at least one keyword' },
          subdomainOnly: { type: 'boolean', default: false },
          restrictDomain: { type: 'string', description: 'Restrict crawl strictly to this domain/subdomain' },
        },
        required: ['url'],
      },
      exampleArgs: {
        url: 'https://example.com',
        mode: 'single',
        maxPages: 5,
        maxDepth: 1,
      },
      execute: async (args, { deps: d }) => {
        const targetUrl = String(args.url || '').trim();
        if (!targetUrl) throw new Error('Argument "url" is required.');
        const parsedStartUrl = new URL(targetUrl);
        if (!['http:', 'https:'].includes(parsedStartUrl.protocol)) {
          throw new Error('Only http and https URLs are supported.');
        }

        const mode = ['single', 'subdir', 'domain'].includes(args.mode) ? args.mode : 'subdir';
        const maxPages = Math.min(Math.max(Number(args.maxPages) || 15, 1), 100);
        const maxDepth = Math.min(Math.max(Number(args.maxDepth ?? 2), 0), 5);
        const subdomainOnly = Boolean(args.subdomainOnly);
        const restrictDomain = typeof args.restrictDomain === 'string' ? args.restrictDomain.trim().toLowerCase() : '';

        const compileRegexList = (arr: string[]) =>
          arr
            .map((p) => {
              try {
                return new RegExp(p, 'i');
              } catch {
                return null;
              }
            })
            .filter((r): r is RegExp => r !== null);

        const includePatterns = compileRegexList(parseListInput(args.includePatterns));
        const excludePatterns = compileRegexList(parseListInput(args.excludePatterns));
        const excludeExtensions = parseListInput(args.excludeExtensions).map((e) => e.replace(/^\./, '').toLowerCase());
        const excludePaths = parseListInput(args.excludePaths);
        const includeDomains = parseListInput(args.includeDomains).map((dom) => dom.toLowerCase());
        const excludeDomains = parseListInput(args.excludeDomains).map((dom) => dom.toLowerCase());
        const fileTypes = parseListInput(args.fileTypes).map((e) => e.replace(/^\./, '').toLowerCase());
        const keywordFilters = parseListInput(args.keywordFilters).map((k) => k.toLowerCase());

        let customRegex: RegExp | null = null;
        if (typeof args.customRegex === 'string' && args.customRegex.trim()) {
          customRegex = new RegExp(args.customRegex.trim(), 'i');
        }

        const startDomain = parsedStartUrl.hostname.toLowerCase();
        const domainParts = startDomain.split('.');
        const baseDomain = domainParts.length > 2 ? domainParts.slice(-2).join('.') : startDomain;

        let cleanStartDir = parsedStartUrl.pathname.endsWith('/')
          ? parsedStartUrl.pathname.slice(0, -1)
          : parsedStartUrl.pathname;
        const lastSeg = cleanStartDir.split('/').pop() || '';
        if (lastSeg.includes('.') && !lastSeg.startsWith('.')) {
          const parts = cleanStartDir.split('/');
          parts.pop();
          cleanStartDir = parts.join('/') || '';
        }

        const isSubdirMatch = (urlPath: string) => {
          if (!cleanStartDir) return true;
          const norm = urlPath.endsWith('/') ? urlPath.slice(0, -1) : urlPath;
          return norm === cleanStartDir || norm.startsWith(cleanStartDir + '/');
        };

        const visited = new Set<string>();
        const queue: Array<{ url: string; depth: number }> = [{ url: targetUrl, depth: 0 }];
        const foundLinks = new Set<string>();
        const keywordMatchedLinks = new Set<string>();
        const errors: Array<{ url: string; status?: number; error: string }> = [];
        let pagesCrawled = 0;

        const considerHref = (rawHref: string, currentUrl: string, currentDepth: number) => {
          const href = d.sanitizeAndDecodeUrl(rawHref).split('#')[0];
          if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
          try {
            const resolved = new URL(href, currentUrl);
            if (!['http:', 'https:'].includes(resolved.protocol)) return;
            const normUrl = resolved.toString();
            const host = resolved.hostname.toLowerCase();

            if (excludeDomains.some((dom) => host === dom || host.endsWith('.' + dom))) return;
            if (includePatterns.length > 0 && !includePatterns.some((r) => r.test(normUrl))) return;
            if (customRegex && !customRegex.test(normUrl)) return;
            if (excludePatterns.some((r) => r.test(normUrl))) return;
            if (excludePaths.some((p) => resolved.pathname.includes(p))) return;

            const ext = resolved.pathname.split('.').pop()?.toLowerCase() || '';
            if (ext && excludeExtensions.includes(ext)) return;

            let valid = false;
            const isIncludedHost = includeDomains.some((dom) => host === dom || host.endsWith('.' + dom));
            if (mode === 'single') {
              valid = true;
            } else if (restrictDomain) {
              valid = host === restrictDomain || host.endsWith('.' + restrictDomain);
            } else if (mode === 'subdir') {
              valid = (host === startDomain || isIncludedHost) && isSubdirMatch(resolved.pathname);
            } else if (mode === 'domain') {
              if (isIncludedHost) valid = true;
              else if (subdomainOnly) valid = host === startDomain;
              else valid = host === baseDomain || host.endsWith('.' + baseDomain);
            }

            if (valid && fileTypes.length > 0) {
              valid = Boolean(ext && fileTypes.includes(ext));
            }

            if (valid) {
              foundLinks.add(normUrl);
            }

            if (mode !== 'single' && currentDepth < maxDepth && !d.isStaticAssetPath(resolved.pathname)) {
              let canCrawl = false;
              if (restrictDomain) {
                canCrawl = host === restrictDomain || host.endsWith('.' + restrictDomain);
              } else if (mode === 'subdir') {
                canCrawl = (host === startDomain || isIncludedHost) && isSubdirMatch(resolved.pathname);
              } else if (mode === 'domain') {
                if (isIncludedHost) canCrawl = true;
                else if (subdomainOnly) canCrawl = host === startDomain;
                else canCrawl = host === baseDomain || host.endsWith('.' + baseDomain);
              }
              if (canCrawl && !visited.has(normUrl) && !queue.some((q) => q.url === normUrl)) {
                queue.push({ url: normUrl, depth: currentDepth + 1 });
              }
            }
          } catch {
            // ignore malformed href
          }
        };

        while (queue.length > 0 && pagesCrawled < maxPages) {
          const item = queue.shift()!;
          if (visited.has(item.url)) continue;
          visited.add(item.url);
          pagesCrawled++;

          try {
            const response = await d.safeFetch(
              item.url,
              {
                headers: {
                  'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                },
                timeout: 10000,
              },
              5,
              1
            );

            if (response.status >= 400) {
              errors.push({ url: item.url, status: response.status, error: `HTTP ${response.status}` });
              continue;
            }

            const html = typeof response.data === 'string' ? response.data : JSON.stringify(response.data || '');
            if (keywordFilters.length > 0) {
              const lowerHtml = html.toLowerCase();
              if (keywordFilters.some((kw) => lowerHtml.includes(kw))) {
                keywordMatchedLinks.add(item.url);
              }
            }

            const $ = cheerio.load(html);
            $('a[href]').each((_, el) => {
              const href = $(el).attr('href');
              if (href) considerHref(href, item.url, item.depth);
            });
          } catch (err: any) {
            errors.push({ url: item.url, error: err?.message || 'Fetch failed' });
          }
        }

        const urls = keywordFilters.length > 0 ? Array.from(keywordMatchedLinks) : Array.from(foundLinks);
        return {
          targetUrl,
          mode,
          pagesCrawled,
          totalLinks: urls.length,
          errorsCount: errors.length,
          urls,
          errors: errors.slice(0, 20),
        };
      },
    },
    {
      name: 'smart_crawl',
      requiredScope: 'smart_crawler:execute',
      description:
        'Crawl a website guided by a natural-language instruction (English or Bengali) and return relevant URLs plus an AI summary.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Starting URL' },
          instruction: { type: 'string', description: 'What links or topics to find (e.g. "API docs and auth guides")' },
          maxPages: { type: 'number', default: 12 },
          includeDomains: { type: 'array', items: { type: 'string' } },
          withAiSummary: { type: 'boolean', default: true },
        },
        required: ['url', 'instruction'],
      },
      exampleArgs: {
        url: 'https://example.com',
        instruction: 'Find documentation and contact links',
        maxPages: 5,
        withAiSummary: false,
      },
      execute: async (args, { deps: d }) => {
        const targetUrl = String(args.url || '').trim();
        const instruction = String(args.instruction || '').trim();
        if (!targetUrl || !instruction) {
          throw new Error('Arguments "url" and "instruction" are required.');
        }

        const parsedStart = new URL(targetUrl);
        const startDomain = parsedStart.hostname.toLowerCase();
        const maxPages = Math.min(Math.max(Number(args.maxPages) || 12, 1), 40);
        const includeDomains = parseListInput(args.includeDomains).map((s) => s.toLowerCase());
        const withAiSummary = args.withAiSummary !== false;

        const visited = new Set<string>();
        const queue: string[] = [targetUrl];
        const relevantLinks = new Set<string>();
        let pagesCrawled = 0;

        while (queue.length > 0 && pagesCrawled < maxPages) {
          const currentUrl = queue.shift()!;
          if (visited.has(currentUrl)) continue;
          visited.add(currentUrl);
          pagesCrawled++;

          try {
            const res = await d.safeFetch(
              currentUrl,
              {
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WebLinkCrawlerMCP/2.0)' },
                timeout: 10000,
              },
              5,
              1
            );
            if (res.status >= 400) continue;
            const html = typeof res.data === 'string' ? res.data : '';
            const $ = cheerio.load(html);
            $('a[href]').each((_, el) => {
              const raw = $(el).attr('href');
              if (!raw) return;
              const clean = d.sanitizeAndDecodeUrl(raw).split('#')[0];
              if (!clean) return;
              try {
                const resolved = new URL(clean, currentUrl).toString();
                if (d.validateAndScoreUrlWithInstruction(resolved, startDomain, instruction, includeDomains)) {
                  relevantLinks.add(resolved);
                  if (!visited.has(resolved) && !queue.includes(resolved) && queue.length < maxPages * 3) {
                    queue.push(resolved);
                  }
                }
              } catch {
                // ignore
              }
            });
          } catch {
            // continue
          }
        }

        const urls = Array.from(relevantLinks);
        let aiSummary = '';
        if (withAiSummary && urls.length > 0) {
          try {
            const aiRes = await d.geminiKeyPool.generateContentWithFallback({
              contents: `User instruction: "${instruction}"\nTarget URL: ${targetUrl}\nFound ${urls.length} candidate links (first 80 shown):\n${urls
                .slice(0, 80)
                .join('\n')}\n\nProvide a concise 3-4 sentence summary of the discovered links and highlight the top most relevant URLs.`,
            });
            aiSummary = aiRes.text;
          } catch (e: any) {
            aiSummary = `AI summary unavailable: ${e?.message || 'error'}`;
          }
        }

        return {
          targetUrl,
          instruction,
          pagesCrawled,
          totalRelevantLinks: urls.length,
          urls,
          aiSummary,
        };
      },
    },
    {
      name: 'smart_filter_urls',
      requiredScope: 'smart_crawler:execute',
      description: 'Use Gemini AI to semantically filter an input list of URLs based on a natural-language instruction.',
      inputSchema: {
        type: 'object',
        properties: {
          urls: { type: 'array', items: { type: 'string' }, description: 'List of URLs to evaluate' },
          instruction: { type: 'string', description: 'Semantic filter criteria (e.g. "only pricing and API docs")' },
        },
        required: ['urls', 'instruction'],
      },
      exampleArgs: {
        urls: [
          'https://example.com/docs/api',
          'https://example.com/pricing',
          'https://example.com/privacy-policy',
        ],
        instruction: 'Keep only developer documentation and pricing pages',
      },
      execute: async (args, { deps: d }) => {
        const urls = parseUrlLines(args.urls);
        const instruction = String(args.instruction || '').trim();
        if (urls.length === 0) throw new Error('Argument "urls" must be a non-empty list.');
        if (!instruction) throw new Error('Argument "instruction" is required.');

        const capped = urls.slice(0, 250);
        const prompt = `You are a strict URL filter engine.
Instruction: "${instruction}"
Given the following URLs, return ONLY a JSON object with this exact shape:
{"matchedUrls": ["..."], "reason": "brief explanation"}
Only include URLs from the provided list that strictly match the instruction.

URLs:
${capped.join('\n')}`;

        const aiRes = await d.geminiKeyPool.generateContentWithFallback({
          contents: prompt,
          config: { responseMimeType: 'application/json' },
        });

        let parsed: any = {};
        try {
          parsed = JSON.parse(aiRes.text);
        } catch {
          const match = aiRes.text.match(/\{[\s\S]*\}/);
          parsed = match ? JSON.parse(match[0]) : { matchedUrls: [], reason: 'Unparseable AI output' };
        }

        const allowedInput = new Set(capped);
        const matchedUrls = Array.isArray(parsed.matchedUrls)
          ? parsed.matchedUrls.filter((u: any) => typeof u === 'string' && allowedInput.has(u))
          : [];

        return {
          instruction,
          inputCount: capped.length,
          matchedCount: matchedUrls.length,
          matchedUrls,
          reason: typeof parsed.reason === 'string' ? parsed.reason : '',
          modelUsed: aiRes.modelUsed,
        };
      },
    },
    {
      name: 'process_urls',
      requiredScope: 'processor:filter',
      description:
        'Filter, deduplicate, purify, polish (strip tracking params/hashes), or exclude URLs using string or regex matching.',
      inputSchema: {
        type: 'object',
        properties: {
          urls: {
            oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
            description: 'Array of URLs or newline-separated string',
          },
          operation: {
            type: 'string',
            enum: ['remove_duplicates', 'purify', 'polish', 'filter', 'exclude'],
            default: 'purify',
          },
          matchStr: { type: 'string', description: 'Substring or regex pattern (required for filter/exclude)' },
          useRegex: { type: 'boolean', default: false, description: 'Treat matchStr as a regular expression' },
        },
        required: ['urls', 'operation'],
      },
      exampleArgs: {
        urls: [
          'https://docs.example.com/api?utm_source=twitter',
          'https://docs.example.com/api?utm_source=twitter',
          'https://docs.example.com/blog/intro',
        ],
        operation: 'polish',
      },
      execute: async (args) => {
        const urls = parseUrlLines(args.urls);
        if (urls.length === 0) throw new Error('Argument "urls" must contain at least one entry.');
        return runUrlProcessor({
          urls,
          operation: args.operation,
          matchStr: args.matchStr,
          useRegex: args.useRegex,
        });
      },
    },
    {
      name: 'extract_clean_urls',
      requiredScope: 'extractor:clean',
      description: 'Extract all clean, unique, valid HTTP/HTTPS URLs from raw text, logs, HTML, or Markdown.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Raw text containing embedded URLs' },
        },
        required: ['text'],
      },
      exampleArgs: {
        text: 'Check https://example.com/docs and [Guide](https://example.com/guide). Duplicate: https://example.com/docs',
      },
      execute: async (args) => {
        const text = String(args.text || '');
        if (!text.trim()) throw new Error('Argument "text" is required.');
        return runExtractCleanUrls(text);
      },
    },
    {
      name: 'sanitize_paragraphs',
      requiredScope: 'extractor:clean',
      description: 'Strip raw URLs and Markdown link targets from text while preserving readable prose paragraphs.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Raw text or markdown to clean' },
        },
        required: ['text'],
      },
      exampleArgs: {
        text: 'Read our [API Documentation](https://example.com/docs) or visit https://example.com/status for uptime.',
      },
      execute: async (args) => {
        const text = String(args.text || '');
        if (!text.trim()) throw new Error('Argument "text" is required.');
        return runSanitizeParagraphs(text);
      },
    },
    {
      name: 'bulk_fetch_content',
      requiredScope: 'bulk:fetch',
      description:
        'Fetch clean, structured Markdown/text content across a batch of URLs (up to 25 per call), with automatic GitHub raw blob support.',
      inputSchema: {
        type: 'object',
        properties: {
          urls: { type: 'array', items: { type: 'string' }, description: 'List of URLs to fetch (max 25)' },
          maxCharsPerPage: { type: 'number', default: 12000, description: 'Max characters per extracted page' },
        },
        required: ['urls'],
      },
      exampleArgs: {
        urls: ['https://example.com'],
        maxCharsPerPage: 4000,
      },
      execute: async (args, { deps: d }) => {
        const urls = parseUrlLines(args.urls).slice(0, 25);
        if (urls.length === 0) throw new Error('Argument "urls" must contain at least one URL.');
        const maxChars = Math.min(Math.max(Number(args.maxCharsPerPage) || 12000, 500), 60000);

        const results: Array<{ url: string; success: boolean; title?: string; content?: string; error?: string }> = [];
        for (const rawUrl of urls) {
          try {
            let fetchUrl = rawUrl;
            const ghBlobMatch = fetchUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i);
            if (ghBlobMatch) {
              fetchUrl = `https://raw.githubusercontent.com/${ghBlobMatch[1]}/${ghBlobMatch[2]}/${ghBlobMatch[3]}`;
            }

            const resp = await d.safeFetch(
              fetchUrl,
              {
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WebLinkCrawlerMCP/2.0)' },
                timeout: 12000,
              },
              5,
              1
            );

            if (resp.status >= 400) {
              results.push({ url: rawUrl, success: false, error: `HTTP ${resp.status}` });
              continue;
            }

            const ct = String(resp.headers?.['content-type'] || '');
            const rawBody = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data || '');
            if (ct.includes('text/html')) {
              const extracted = cleanAndExtractStructuredContent(rawBody, rawUrl);
              const text = (extracted.markdown || extracted.plainText || '').slice(0, maxChars);
              results.push({
                url: rawUrl,
                success: true,
                title: extracted.title || '',
                content: text,
              });
            } else {
              results.push({
                url: rawUrl,
                success: true,
                title: rawUrl.split('/').pop() || rawUrl,
                content: rawBody.slice(0, maxChars),
              });
            }
          } catch (err: any) {
            results.push({ url: rawUrl, success: false, error: err?.message || 'Fetch error' });
          }
        }

        return {
          totalRequested: urls.length,
          succeeded: results.filter((r) => r.success).length,
          failed: results.filter((r) => !r.success).length,
          items: results,
        };
      },
    },
    {
      name: 'parse_page_entities',
      requiredScope: 'page:parse',
      description: 'Fetch a page and extract SEO metadata, OpenGraph tags, headings, emails, phone numbers, and social links.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Target webpage URL' },
        },
        required: ['url'],
      },
      exampleArgs: {
        url: 'https://example.com',
      },
      execute: async (args, { deps: d }) => {
        const targetUrl = String(args.url || '').trim();
        if (!targetUrl) throw new Error('Argument "url" is required.');
        const resp = await d.safeFetch(
          targetUrl,
          {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WebLinkCrawlerMCP/2.0)' },
            timeout: 10000,
          },
          5,
          1
        );
        if (resp.status >= 400) {
          throw new Error(`Target returned HTTP ${resp.status}`);
        }
        const html = typeof resp.data === 'string' ? resp.data : '';
        const $ = cheerio.load(html);
        const parsed = d.extractPageMetadataAndEntities($, html, targetUrl);
        return { url: targetUrl, status: resp.status, ...parsed };
      },
    },
    {
      name: 'check_urls_health',
      requiredScope: 'health:check',
      description: 'Scan a list of URLs (up to 40) to verify HTTP status codes, latency, and detect broken links.',
      inputSchema: {
        type: 'object',
        properties: {
          urls: { type: 'array', items: { type: 'string' }, description: 'List of URLs to check' },
        },
        required: ['urls'],
      },
      exampleArgs: {
        urls: ['https://example.com'],
      },
      execute: async (args, { deps: d }) => {
        const urls = parseUrlLines(args.urls).slice(0, 40);
        if (urls.length === 0) throw new Error('Argument "urls" must contain at least one URL.');

        const checks = await Promise.all(
          urls.map(async (u) => {
            const started = Date.now();
            try {
              let resp = await d.safeFetch(
                u,
                {
                  method: 'HEAD',
                  headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WebLinkCrawlerHealth/2.0)' },
                  timeout: 8000,
                },
                5,
                0
              );
              if (resp.status === 405 || resp.status === 403) {
                resp = await d.safeFetch(
                  u,
                  {
                    method: 'GET',
                    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WebLinkCrawlerHealth/2.0)' },
                    timeout: 8000,
                  },
                  5,
                  0
                );
              }
              return {
                url: u,
                status: resp.status,
                ok: resp.status >= 200 && resp.status < 400,
                latencyMs: Date.now() - started,
              };
            } catch (err: any) {
              return {
                url: u,
                status: 0,
                ok: false,
                latencyMs: Date.now() - started,
                error: err?.message || 'Request failed',
              };
            }
          })
        );

        return {
          totalChecked: checks.length,
          healthy: checks.filter((c) => c.ok).length,
          broken: checks.filter((c) => !c.ok).length,
          results: checks,
        };
      },
    },
    {
      name: 'youtube_search',
      requiredScope: 'youtube:analyze',
      description: 'Search YouTube videos by keyword and return structured video URLs, durations, channels, and view counts.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search keywords' },
          limit: { type: 'number', default: 15, description: 'Max results (1-50)' },
        },
        required: ['query'],
      },
      exampleArgs: {
        query: 'Model Context Protocol tutorial',
        limit: 5,
      },
      execute: async (args) => {
        const query = String(args.query || '').trim();
        if (!query) throw new Error('Argument "query" is required.');
        const limit = Math.min(Math.max(Number(args.limit) || 15, 1), 50);
        const { Innertube, UniversalCache } = await import('youtubei.js');
        const yt = await Innertube.create({ cache: new UniversalCache(false) });
        const searchRes = await yt.search(query, { type: 'video' });
        const videos = searchRes.videos.slice(0, limit).map((v: any) => ({
          id: v.id,
          title: v.title?.text || String(v.title || ''),
          url: `https://www.youtube.com/watch?v=${v.id}`,
          duration: v.duration?.text || 'N/A',
          channel: v.author?.name || '',
          views: v.view_count?.text ? parseInt(v.view_count.text.replace(/[^0-9]/g, ''), 10) || 0 : 0,
        }));
        return { query, count: videos.length, videos };
      },
    },
    {
      name: 'youtube_analyze',
      requiredScope: 'youtube:analyze',
      description: 'Extract all video URLs and metadata from a YouTube playlist, channel, or single video URL.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'YouTube playlist, channel, or video URL' },
        },
        required: ['url'],
      },
      exampleArgs: {
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      },
      execute: async (args) => {
        const rawUrl = String(args.url || '').trim();
        if (!rawUrl) throw new Error('Argument "url" is required.');
        const { Innertube, UniversalCache } = await import('youtubei.js');
        const yt = await Innertube.create({ cache: new UniversalCache(false) });

        let resolvedUrl = rawUrl;
        try {
          const u = new URL(rawUrl);
          u.searchParams.delete('si');
          resolvedUrl = u.toString();
        } catch {
          // keep raw
        }

        if (resolvedUrl.includes('playlist?list=')) {
          const plId = new URL(resolvedUrl).searchParams.get('list');
          if (!plId) throw new Error('Invalid playlist URL');
          const playlist = await yt.getPlaylist(plId);
          const videos = playlist.items
            .map((v: any) => {
              const id = v.id || v.content_id;
              return {
                id,
                title: v.title?.text || v.metadata?.title?.text || '',
                url: `https://www.youtube.com/watch?v=${id}`,
                duration: v.duration?.text || 'N/A',
              };
            })
            .filter((v: any) => Boolean(v.id));
          return { type: 'playlist', name: playlist.info.title, url: resolvedUrl, count: videos.length, videos };
        }

        if (resolvedUrl.includes('@') || resolvedUrl.includes('/channel/') || resolvedUrl.includes('/c/')) {
          const resolved = await yt.resolveURL(resolvedUrl);
          if (!resolved.payload?.browseId) throw new Error('Could not resolve channel ID');
          const channel = await yt.getChannel(resolved.payload.browseId);
          const videosRes = await channel.getVideos();
          const videos = videosRes.videos.map((v: any) => {
            const id = v.id || v.content_id;
            return {
              id,
              title: v.title?.text || v.metadata?.title?.text || '',
              url: `https://www.youtube.com/watch?v=${id}`,
              duration: v.duration?.text || 'N/A',
            };
          });
          return { type: 'channel', name: channel.metadata.title, url: resolvedUrl, count: videos.length, videos };
        }

        if (resolvedUrl.includes('/watch') || resolvedUrl.includes('youtu.be/')) {
          const videoId = resolvedUrl.includes('youtu.be/')
            ? resolvedUrl.split('youtu.be/')[1].split('?')[0]
            : new URL(resolvedUrl).searchParams.get('v');
          if (!videoId) throw new Error('Invalid video URL');
          const video = await yt.getBasicInfo(videoId);
          return {
            type: 'video',
            name: video.basic_info.title,
            url: resolvedUrl,
            count: 1,
            videos: [
              {
                id: video.basic_info.id,
                title: video.basic_info.title,
                url: `https://www.youtube.com/watch?v=${video.basic_info.id}`,
                duration: 'N/A',
              },
            ],
          };
        }

        throw new Error('Unsupported YouTube URL format.');
      },
    },
    {
      name: 'list_sessions',
      requiredScope: 'sessions:read',
      description: 'List saved crawl, filter, and agent sessions available in the workspace.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', default: 25 },
          type: { type: 'string', description: 'Optional session type filter (e.g. crawler, processor, agent)' },
        },
      },
      exampleArgs: {
        limit: 10,
      },
      execute: async (args) => {
        const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 100);
        const typeFilter = typeof args.type === 'string' ? args.type.trim().toLowerCase() : '';
        const merged = [...agentSessions, ...workspaceSessions];
        const filtered = typeFilter
          ? merged.filter((s) => (s.type || '').toLowerCase() === typeFilter)
          : merged;
        return {
          totalSessions: filtered.length,
          sessions: filtered.slice(0, limit).map((s) => ({
            id: s.id,
            title: s.title,
            type: s.type,
            url: s.url || '',
            resultsCount: s.resultsCount,
            tags: s.tags || [],
            source: s.source || 'workspace',
            updatedAt: s.updatedAt || s.createdAt || '',
          })),
        };
      },
    },
    {
      name: 'get_session_details',
      requiredScope: 'sessions:read',
      description: 'Retrieve full URL results, AI summary, notes, and metadata for a specific session ID.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Session ID returned by list_sessions' },
        },
        required: ['sessionId'],
      },
      exampleArgs: {
        sessionId: 'replace-with-session-id',
      },
      execute: async (args) => {
        const sessionId = String(args.sessionId || '').trim();
        if (!sessionId) throw new Error('Argument "sessionId" is required.');
        const found =
          agentSessions.find((s) => s.id === sessionId) || workspaceSessions.find((s) => s.id === sessionId);
        if (!found) {
          throw new Error(`Session "${sessionId}" not found.`);
        }
        return found;
      },
    },
    {
      name: 'save_session',
      requiredScope: 'sessions:write',
      description: 'Save a new session with URLs, tags, or notes back into the workspace for inspection and import.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Title for the saved session' },
          type: { type: 'string', default: 'crawler', description: 'Session category (crawler, processor, smart_crawler, etc.)' },
          url: { type: 'string', description: 'Primary target URL (optional)' },
          results: { type: 'array', items: { type: 'string' }, description: 'List of URLs or items to save' },
          tags: { type: 'array', items: { type: 'string' } },
          notes: { type: 'string' },
          aiSummary: { type: 'string' },
        },
        required: ['title', 'results'],
      },
      exampleArgs: {
        title: 'Filtered Docs Links (Agent)',
        type: 'processor',
        results: ['https://example.com/docs/intro', 'https://example.com/docs/api'],
        tags: ['mcp-agent', 'filtered'],
      },
      execute: async (args, { credential }) => {
        const title = String(args.title || '').trim();
        const results = parseUrlLines(args.results);
        if (!title) throw new Error('Argument "title" is required.');
        if (results.length === 0) throw new Error('Argument "results" must be a non-empty array of strings.');

        const now = new Date().toISOString();
        const entry: WorkspaceSessionSnapshot = {
          id: `agent_sess_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          title,
          type: typeof args.type === 'string' && args.type.trim() ? args.type.trim() : 'crawler',
          url: typeof args.url === 'string' ? args.url.trim() : '',
          aiSummary: typeof args.aiSummary === 'string' ? args.aiSummary : '',
          notes: typeof args.notes === 'string' ? args.notes : '',
          tags: parseListInput(args.tags),
          resultsCount: results.length,
          results: results.slice(0, 5000),
          createdAt: now,
          updatedAt: now,
          source: 'agent',
          createdByCredential: credential.name,
        };

        agentSessions.unshift(entry);
        if (agentSessions.length > MAX_SESSIONS_CACHE) {
          agentSessions = agentSessions.slice(0, MAX_SESSIONS_CACHE);
        }
        persistAgentSessions();

        return {
          saved: true,
          sessionId: entry.id,
          title: entry.title,
          resultsCount: entry.resultsCount,
          createdAt: entry.createdAt,
        };
      },
    },
  ];

  const TOOL_MAP = new Map<string, McpToolDefinition>(TOOLS.map((t) => [t.name, t]));

  // =========================================================================
  // AUTH & SCOPE ENFORCEMENT GATEWAY
  // =========================================================================
  function authenticateAndAuthorize(params: {
    token: string;
    transport: McpTransportType;
    toolName?: string;
    requiredScope?: McpScopeId;
  }): {
    ok: boolean;
    credential?: McpCredentialProfile;
    httpStatus?: number;
    code?: 'denied_invalid' | 'denied_inactive' | 'denied_expired' | 'denied_scope';
    message?: string;
  } {
    const { token, transport, toolName = 'auth_check', requiredScope } = params;
    if (!token) {
      appendAuditLog({
        credentialId: null,
        credentialName: 'Unauthenticated',
        transport,
        toolName,
        requiredScope: requiredScope || 'auth',
        status: 'denied_invalid',
        durationMs: 0,
        summary: 'Missing Bearer / x-mcp-token credential.',
      });
      return {
        ok: false,
        httpStatus: 401,
        code: 'denied_invalid',
        message: 'Missing MCP credential token. Provide Authorization: Bearer <token> or x-mcp-token header.',
      };
    }

    const cred = credentials.find((c) => c.token === token);
    if (!cred) {
      appendAuditLog({
        credentialId: null,
        credentialName: 'Unknown Token',
        transport,
        toolName,
        requiredScope: requiredScope || 'auth',
        status: 'denied_invalid',
        durationMs: 0,
        summary: 'Presented token does not match any registered MCP credential.',
      });
      return {
        ok: false,
        httpStatus: 401,
        code: 'denied_invalid',
        message: 'Invalid or revoked MCP credential token.',
      };
    }

    if (!cred.enabled) {
      cred.blockedCalls = (cred.blockedCalls || 0) + 1;
      persistCredentials();
      appendAuditLog({
        credentialId: cred.id,
        credentialName: cred.name,
        transport,
        toolName,
        requiredScope: requiredScope || 'auth',
        status: 'denied_inactive',
        durationMs: 0,
        summary: `Credential "${cred.name}" is currently paused/disabled.`,
      });
      return {
        ok: false,
        httpStatus: 403,
        code: 'denied_inactive',
        message: `Credential "${cred.name}" is paused. Enable it in Settings -> MCP Control Center.`,
        credential: cred,
      };
    }

    if (isCredentialExpired(cred)) {
      cred.blockedCalls = (cred.blockedCalls || 0) + 1;
      persistCredentials();
      appendAuditLog({
        credentialId: cred.id,
        credentialName: cred.name,
        transport,
        toolName,
        requiredScope: requiredScope || 'auth',
        status: 'denied_expired',
        durationMs: 0,
        summary: `Credential "${cred.name}" expired at ${cred.expiresAt}.`,
      });
      return {
        ok: false,
        httpStatus: 403,
        code: 'denied_expired',
        message: `Credential "${cred.name}" has expired (${cred.expiresAt}). Extend or create a new credential.`,
        credential: cred,
      };
    }

    if (requiredScope && !hasCredentialScope(cred, requiredScope)) {
      cred.blockedCalls = (cred.blockedCalls || 0) + 1;
      persistCredentials();
      appendAuditLog({
        credentialId: cred.id,
        credentialName: cred.name,
        transport,
        toolName,
        requiredScope,
        status: 'denied_scope',
        durationMs: 0,
        summary: `Scope "${requiredScope}" is not granted to "${cred.name}".`,
      });
      return {
        ok: false,
        httpStatus: 403,
        code: 'denied_scope',
        message: `Permission denied: credential "${cred.name}" does not have required scope "${requiredScope}" for tool "${toolName}".`,
        credential: cred,
      };
    }

    return { ok: true, credential: cred };
  }

  async function invokeScopedTool(params: {
    token: string;
    transport: McpTransportType;
    toolName: string;
    args: Record<string, any>;
  }): Promise<{
    ok: boolean;
    data?: any;
    durationMs?: number;
    credential?: McpCredentialProfile;
    httpStatus?: number;
    code?: string;
    message?: string;
  }> {
    const tool = TOOL_MAP.get(params.toolName);
    if (!tool) {
      return {
        ok: false,
        httpStatus: 404,
        code: 'unknown_tool',
        message: `Unknown tool "${params.toolName}".`,
      };
    }

    const auth = authenticateAndAuthorize({
      token: params.token,
      transport: params.transport,
      toolName: tool.name,
      requiredScope: tool.requiredScope,
    });
    if (!auth.ok) {
      return {
        ok: false,
        httpStatus: auth.httpStatus,
        code: auth.code,
        message: auth.message,
      };
    }

    const started = Date.now();
    try {
      const data = await tool.execute(params.args || {}, {
        credential: auth.credential,
        deps,
      });
      const durationMs = Date.now() - started;
      auth.credential.totalCalls = (auth.credential.totalCalls || 0) + 1;
      auth.credential.lastUsedAt = new Date().toISOString();
      persistCredentials();

      appendAuditLog({
        credentialId: auth.credential.id,
        credentialName: auth.credential.name,
        transport: params.transport,
        toolName: tool.name,
        requiredScope: tool.requiredScope,
        status: 'allowed',
        durationMs,
        summary: `Executed ${tool.name} in ${durationMs}ms.`,
      });

      return { ok: true, data, durationMs, credential: auth.credential };
    } catch (err: any) {
      const durationMs = Date.now() - started;
      auth.credential.totalCalls = (auth.credential.totalCalls || 0) + 1;
      auth.credential.lastUsedAt = new Date().toISOString();
      persistCredentials();

      appendAuditLog({
        credentialId: auth.credential.id,
        credentialName: auth.credential.name,
        transport: params.transport,
        toolName: tool.name,
        requiredScope: tool.requiredScope,
        status: 'error',
        durationMs,
        summary: err?.message || 'Tool execution error',
      });

      return {
        ok: false,
        httpStatus: 400,
        code: 'tool_execution_error',
        message: err?.message || 'Tool execution failed.',
      };
    }
  }

  // CORS helper for external MCP & REST agent callers
  const applyAgentCors = (req: Request, res: Response, next: () => void) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-mcp-token, x-api-key, x-mcp-transport, Mcp-Session-Id'
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  // =========================================================================
  // 1. CREDENTIAL MANAGEMENT & SYNC ROUTES (UI Settings Control Center)
  // =========================================================================
  app.get('/api/mcp/tools-catalog', (_req, res) => {
    res.json({
      scopes: MCP_SCOPE_CATALOG,
      tools: TOOLS.map((t) => ({
        name: t.name,
        requiredScope: t.requiredScope,
        description: t.description,
        inputSchema: t.inputSchema,
        exampleArgs: t.exampleArgs,
      })),
    });
  });

  app.get('/api/mcp/credentials', (_req, res) => {
    res.json({ credentials });
  });

  app.post('/api/mcp/credentials', (req, res) => {
    try {
      const {
        name,
        description = '',
        environmentHint = 'multi_env',
        allowAllScopes = false,
        scopes = [],
        enabled = true,
        expiresAt = null,
        userId,
      } = req.body || {};

      const cleanName = String(name || '').trim();
      if (!cleanName) {
        return res.status(400).json({ error: 'Credential name is required.' });
      }

      const finalAllowAll = Boolean(allowAllScopes);
      const finalScopes = finalAllowAll ? [...ALL_MCP_SCOPE_IDS] : sanitizeScopes(scopes);
      if (!finalAllowAll && finalScopes.length === 0) {
        return res.status(400).json({ error: 'Select at least one permission scope or enable All Permissions.' });
      }

      const now = new Date().toISOString();
      const profile: McpCredentialProfile = {
        id: `cred_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        userId: typeof userId === 'string' ? userId : undefined,
        name: cleanName.slice(0, 80),
        description: String(description || '').trim().slice(0, 240),
        environmentHint: sanitizeEnvironment(environmentHint),
        token: generateMcpToken(),
        allowAllScopes: finalAllowAll,
        scopes: finalScopes,
        enabled: Boolean(enabled),
        expiresAt: typeof expiresAt === 'string' && expiresAt.trim() ? expiresAt.trim() : null,
        createdAt: now,
        updatedAt: now,
        lastUsedAt: null,
        totalCalls: 0,
        blockedCalls: 0,
      };

      credentials.unshift(profile);
      persistCredentials();
      return res.status(201).json({ credential: profile });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to create credential.' });
    }
  });

  app.post('/api/mcp/credentials/sync', (req, res) => {
    try {
      const incoming = Array.isArray(req.body?.credentials) ? req.body.credentials : [];
      const byId = new Map<string, McpCredentialProfile>();

      // Preserve existing server-side credentials & counters
      for (const existing of credentials) {
        byId.set(existing.id, existing);
      }

      for (const item of incoming) {
        if (!item || typeof item.id !== 'string' || typeof item.token !== 'string' || !item.token.startsWith('wlc_mcp_')) {
          continue;
        }
        const prev = byId.get(item.id);
        const allowAll = Boolean(item.allowAllScopes);
        const merged: McpCredentialProfile = {
          id: item.id,
          userId: typeof item.userId === 'string' ? item.userId : prev?.userId,
          name: String(item.name || prev?.name || 'Scoped Agent').slice(0, 80),
          description: String(item.description ?? prev?.description ?? '').slice(0, 240),
          environmentHint: sanitizeEnvironment(item.environmentHint || prev?.environmentHint),
          token: item.token,
          allowAllScopes: allowAll,
          scopes: allowAll ? [...ALL_MCP_SCOPE_IDS] : sanitizeScopes(item.scopes),
          enabled: typeof item.enabled === 'boolean' ? item.enabled : prev?.enabled ?? true,
          expiresAt: item.expiresAt === null || typeof item.expiresAt === 'string' ? item.expiresAt : prev?.expiresAt ?? null,
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : prev?.createdAt || new Date().toISOString(),
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
          lastUsedAt: prev?.lastUsedAt || item.lastUsedAt || null,
          totalCalls: Math.max(Number(prev?.totalCalls || 0), Number(item.totalCalls || 0)),
          blockedCalls: Math.max(Number(prev?.blockedCalls || 0), Number(item.blockedCalls || 0)),
        };
        byId.set(merged.id, merged);
      }

      credentials = Array.from(byId.values()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      persistCredentials();
      return res.json({ credentials });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to sync credentials.' });
    }
  });

  app.patch('/api/mcp/credentials/:id', (req, res) => {
    const id = req.params.id;
    const idx = credentials.findIndex((c) => c.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: 'Credential not found.' });
    }

    const current = credentials[idx];
    const body = req.body || {};
    const allowAll = typeof body.allowAllScopes === 'boolean' ? body.allowAllScopes : current.allowAllScopes;
    const nextScopes = allowAll
      ? [...ALL_MCP_SCOPE_IDS]
      : Array.isArray(body.scopes)
        ? sanitizeScopes(body.scopes)
        : current.scopes;

    if (!allowAll && nextScopes.length === 0) {
      return res.status(400).json({ error: 'At least one scope must remain enabled.' });
    }

    const updated: McpCredentialProfile = {
      ...current,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : current.name,
      description: typeof body.description === 'string' ? body.description.trim().slice(0, 240) : current.description,
      environmentHint: body.environmentHint ? sanitizeEnvironment(body.environmentHint) : current.environmentHint,
      allowAllScopes: allowAll,
      scopes: nextScopes,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : current.enabled,
      expiresAt: body.expiresAt === null || typeof body.expiresAt === 'string' ? body.expiresAt : current.expiresAt,
      token: body.rotateToken ? generateMcpToken() : current.token,
      updatedAt: new Date().toISOString(),
    };

    credentials[idx] = updated;
    persistCredentials();
    return res.json({ credential: updated });
  });

  app.delete('/api/mcp/credentials/:id', (req, res) => {
    const id = req.params.id;
    const before = credentials.length;
    credentials = credentials.filter((c) => c.id !== id);
    if (credentials.length === before) {
      return res.status(404).json({ error: 'Credential not found.' });
    }
    persistCredentials();
    return res.json({ deleted: true, id });
  });

  // =========================================================================
  // 2. AUDIT LOGS & WORKSPACE SESSION BRIDGE ROUTES
  // =========================================================================
  app.get('/api/mcp/audit-logs', (req, res) => {
    const credentialId = typeof req.query.credentialId === 'string' ? req.query.credentialId.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), MAX_AUDIT_LOGS);
    const filtered = credentialId ? auditLogs.filter((l) => l.credentialId === credentialId) : auditLogs;
    res.json({ logs: filtered.slice(0, limit), total: filtered.length });
  });

  app.delete('/api/mcp/audit-logs', (_req, res) => {
    auditLogs = [];
    persistAuditLogs();
    res.json({ cleared: true });
  });

  app.post('/api/mcp/sessions-sync', (req, res) => {
    try {
      const incoming = Array.isArray(req.body?.sessions) ? req.body.sessions : [];
      workspaceSessions = incoming.slice(0, MAX_SESSIONS_CACHE).map((s: any) => ({
        id: String(s.id || ''),
        title: String(s.title || 'Untitled Session'),
        type: String(s.type || 'crawler'),
        url: typeof s.url === 'string' ? s.url : '',
        instruction: typeof s.instruction === 'string' ? s.instruction : '',
        aiSummary: typeof s.aiSummary === 'string' ? s.aiSummary : '',
        tags: Array.isArray(s.tags) ? s.tags.map(String) : [],
        notes: typeof s.notes === 'string' ? s.notes : '',
        isPinned: Boolean(s.isPinned),
        isArchived: Boolean(s.isArchived),
        resultsCount: Array.isArray(s.results) ? s.results.length : Number(s.resultsCount || 0),
        results: Array.isArray(s.results) ? s.results.slice(0, 2000).map(String) : [],
        createdAt: typeof s.createdAt === 'string' ? s.createdAt : '',
        updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : '',
        source: 'workspace',
      }));
      persistWorkspaceSessions();
      res.json({ synced: workspaceSessions.length });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to sync sessions.' });
    }
  });

  app.get('/api/mcp/agent-sessions', (_req, res) => {
    res.json({ sessions: agentSessions });
  });

  app.delete('/api/mcp/agent-sessions/:id', (req, res) => {
    const id = req.params.id;
    agentSessions = agentSessions.filter((s) => s.id !== id);
    persistAgentSessions();
    res.json({ deleted: true, id });
  });

  // =========================================================================
  // 3. DOWNLOADABLE ZERO-DEPENDENCY LOCAL STDIO BRIDGE (mcp-bridge.mjs)
  // =========================================================================
  app.get('/api/mcp/bridge-script', (req, res) => {
    const defaultUrl = typeof req.query.url === 'string' && req.query.url.trim() ? req.query.url.trim() : '';
    const script = `#!/usr/bin/env node
/**
 * Web Link Crawler V2 — Zero-Dependency MCP Stdio-to-HTTP Bridge
 * Works with Claude Desktop, Cursor, Gemini CLI, Windsurf, and any local stdio MCP host.
 *
 * Requirements: Node.js 18+ (uses built-in fetch & readline; zero npm packages needed).
 *
 * Usage:
 *   WLC_MCP_URL="https://your-app-url/api/mcp" WLC_MCP_TOKEN="wlc_mcp_..." node mcp-bridge.mjs
 *   OR:
 *   node mcp-bridge.mjs --url "https://your-app-url/api/mcp" --token "wlc_mcp_..."
 */
import readline from 'node:readline';

const argv = process.argv.slice(2);
function getFlag(name) {
  const idx = argv.indexOf(name);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : '';
}

const MCP_URL = (getFlag('--url') || process.env.WLC_MCP_URL || ${JSON.stringify(defaultUrl)}).trim();
const MCP_TOKEN = (getFlag('--token') || process.env.WLC_MCP_TOKEN || '').trim();

if (!MCP_URL || !MCP_TOKEN) {
  process.stderr.write(
    '[mcp-bridge] Missing WLC_MCP_URL or WLC_MCP_TOKEN. Pass --url and --token or set env vars.\\n'
  );
  process.exit(1);
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

function writeMessage(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    writeMessage({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error: ' + err.message },
    });
    return;
  }

  // Notifications without an id do not expect a JSON-RPC response
  const isNotification = msg.id === undefined || msg.id === null;

  try {
    const response = await fetch(MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: 'Bearer ' + MCP_TOKEN,
        'x-mcp-transport': 'mcp-stdio',
      },
      body: JSON.stringify(msg),
    });

    const text = await response.text();
    if (isNotification) return;

    if (!text) {
      writeMessage({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32603, message: 'Empty response from MCP server (HTTP ' + response.status + ')' },
      });
      return;
    }

    try {
      const parsed = JSON.parse(text);
      writeMessage(parsed);
    } catch {
      writeMessage({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32603,
          message: 'Non-JSON response (HTTP ' + response.status + '): ' + text.slice(0, 240),
        },
      });
    }
  } catch (err) {
    if (!isNotification) {
      writeMessage({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: 'Bridge network error: ' + err.message },
      });
    }
  }
});
`;

    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="mcp-bridge.mjs"');
    res.send(script);
  });

  // =========================================================================
  // 4. STANDARD MCP JSON-RPC 2.0 ENDPOINT (Streamable HTTP / Direct POST)
  // =========================================================================
  app.options('/api/mcp', applyAgentCors);
  app.get('/api/mcp', applyAgentCors, (_req, res) => {
    res.json({
      protocol: 'Model Context Protocol (JSON-RPC 2.0)',
      protocolVersion: '2024-11-05',
      serverInfo: {
        name: 'web-link-crawler-v2-mcp',
        version: '2.0.0',
      },
      transports: {
        mcpHttp: 'POST /api/mcp (Authorization: Bearer <wlc_mcp_token>)',
        stdioBridge: 'GET /api/mcp/bridge-script',
        restCli: 'POST /api/v1/agent/execute',
      },
      availableScopes: ALL_MCP_SCOPE_IDS,
    });
  });

  app.post('/api/mcp', applyAgentCors, async (req, res) => {
    const transport = detectTransport(req, 'mcp-http');
    const token = extractBearerToken(req);
    const body = req.body;

    if (!body || typeof body !== 'object' || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      return res.status(400).json({
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
      });
    }

    const { id = null, method, params = {} } = body;

    // Notifications
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return res.status(204).end();
    }

    // Validate credential on every authenticated MCP method
    const auth = authenticateAndAuthorize({
      token,
      transport,
      toolName: method,
    });

    if (!auth.ok) {
      return res.status(auth.httpStatus).json({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32001,
          message: auth.message,
          data: { reason: auth.code },
        },
      });
    }

    if (method === 'ping') {
      return res.json({ jsonrpc: '2.0', id, result: {} });
    }

    if (method === 'initialize') {
      return res.json({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'web-link-crawler-v2-mcp',
            version: '2.0.0',
          },
          instructions: `Authenticated as "${auth.credential.name}". Granted scopes: ${
            auth.credential.allowAllScopes ? 'ALL (*)' : auth.credential.scopes.join(', ')
          }.`,
        },
      });
    }

    if (method === 'tools/list') {
      const permittedTools = TOOLS.filter((t) => hasCredentialScope(auth.credential, t.requiredScope)).map((t) => ({
        name: t.name,
        description: `[Scope: ${t.requiredScope}] ${t.description}`,
        inputSchema: t.inputSchema,
      }));
      return res.json({
        jsonrpc: '2.0',
        id,
        result: { tools: permittedTools },
      });
    }

    if (method === 'tools/call') {
      const toolName = String(params?.name || '').trim();
      const toolArgs = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};

      const outcome = await invokeScopedTool({
        token,
        transport,
        toolName,
        args: toolArgs,
      });

      if (!outcome.ok) {
        return res.status(outcome.httpStatus).json({
          jsonrpc: '2.0',
          id,
          error: {
            code: outcome.code === 'unknown_tool' ? -32601 : -32003,
            message: outcome.message,
            data: { reason: outcome.code },
          },
        });
      }

      return res.json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(outcome.data, null, 2),
            },
          ],
          structuredContent: outcome.data,
          isError: false,
        },
      });
    }

    return res.status(404).json({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method "${method}" is not supported.` },
    });
  });

  // =========================================================================
  // 5. HEADLESS SYNCHRONOUS REST & CLI AGENT API (/api/v1/agent/*)
  // =========================================================================
  app.options('/api/v1/agent/*', applyAgentCors);

  app.get('/api/v1/agent/tools', applyAgentCors, (req, res) => {
    const token = extractBearerToken(req);
    const transport = detectTransport(req, 'rest-cli');
    const auth = authenticateAndAuthorize({
      token,
      transport,
      toolName: 'agent/tools',
    });

    if (!auth.ok) {
      return res.status(auth.httpStatus).json({
        ok: false,
        code: auth.code,
        error: auth.message,
      });
    }

    const permitted = TOOLS.filter((t) => hasCredentialScope(auth.credential, t.requiredScope)).map((t) => ({
      name: t.name,
      requiredScope: t.requiredScope,
      description: t.description,
      inputSchema: t.inputSchema,
      exampleArgs: t.exampleArgs,
    }));

    return res.json({
      ok: true,
      credential: {
        id: auth.credential.id,
        name: auth.credential.name,
        allowAllScopes: auth.credential.allowAllScopes,
        scopes: auth.credential.scopes,
        expiresAt: auth.credential.expiresAt,
      },
      tools: permitted,
    });
  });

  app.post('/api/v1/agent/execute', applyAgentCors, async (req, res) => {
    const token = extractBearerToken(req);
    const transport = detectTransport(req, 'rest-cli');
    const toolName = String(req.body?.tool || req.body?.name || '').trim();
    const args = req.body?.arguments || req.body?.args || req.body?.params || {};

    if (!toolName) {
      return res.status(400).json({
        ok: false,
        code: 'missing_tool',
        error: 'Request body must include "tool" (e.g. "process_urls", "crawl_website").',
      });
    }

    const outcome = await invokeScopedTool({
      token,
      transport,
      toolName,
      args: typeof args === 'object' && args !== null ? args : {},
    });

    if (!outcome.ok) {
      return res.status(outcome.httpStatus).json({
        ok: false,
        code: outcome.code,
        error: outcome.message,
      });
    }

    return res.json({
      ok: true,
      tool: toolName,
      durationMs: outcome.durationMs,
      credentialName: outcome.credential.name,
      result: outcome.data,
    });
  });
}
