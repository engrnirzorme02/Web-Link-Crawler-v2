export type McpScopeId =
  | 'crawler:execute'
  | 'smart_crawler:execute'
  | 'processor:filter'
  | 'extractor:clean'
  | 'bulk:fetch'
  | 'page:parse'
  | 'health:check'
  | 'youtube:analyze'
  | 'sessions:read'
  | 'sessions:write';

export type McpEnvironmentType =
  | 'multi_env'
  | 'cli_terminal'
  | 'ide_agent'
  | 'cloud_agent'
  | 'custom_script';

export type McpTransportType = 'mcp-http' | 'mcp-stdio' | 'rest-cli';

export interface McpScopeDefinition {
  id: McpScopeId;
  label: string;
  category: 'Crawling' | 'Filtering & Processing' | 'Content & Media' | 'Workspace Data';
  description: string;
  tools: string[];
  riskLevel: 'standard' | 'elevated';
}

export const MCP_SCOPE_CATALOG: McpScopeDefinition[] = [
  {
    id: 'crawler:execute',
    label: 'Web Link Crawler',
    category: 'Crawling',
    description: 'Crawl single pages, subdirectories, or domains with depth, regex, extension, and domain filters.',
    tools: ['crawl_website'],
    riskLevel: 'standard',
  },
  {
    id: 'smart_crawler:execute',
    label: 'AI Smart Crawler & Semantic Filter',
    category: 'Crawling',
    description: 'Run natural-language guided crawling (English/Bengali) and AI-powered URL relevance filtering.',
    tools: ['smart_crawl', 'smart_filter_urls'],
    riskLevel: 'standard',
  },
  {
    id: 'processor:filter',
    label: 'URL Processor & Filter Pipeline',
    category: 'Filtering & Processing',
    description: 'Execute remove_duplicates, purify, polish, filter, and exclude rules with string or regex matching.',
    tools: ['process_urls'],
    riskLevel: 'standard',
  },
  {
    id: 'extractor:clean',
    label: 'Text & Link Extractor',
    category: 'Filtering & Processing',
    description: 'Extract sanitized unique URLs or strip URLs to clean readable paragraphs from raw text/markdown.',
    tools: ['extract_clean_urls', 'sanitize_paragraphs'],
    riskLevel: 'standard',
  },
  {
    id: 'bulk:fetch',
    label: 'Bulk Content Fetcher',
    category: 'Content & Media',
    description: 'Fetch clean structured Markdown/text and raw GitHub code across batches of URLs.',
    tools: ['bulk_fetch_content'],
    riskLevel: 'standard',
  },
  {
    id: 'page:parse',
    label: 'Page Metadata & Entity Parser',
    category: 'Content & Media',
    description: 'Extract SEO metadata, headings, emails, phone numbers, and social links from target pages.',
    tools: ['parse_page_entities'],
    riskLevel: 'standard',
  },
  {
    id: 'health:check',
    label: 'URL Health & Broken Link Scanner',
    category: 'Content & Media',
    description: 'Probe URLs via HEAD/GET to verify HTTP status codes and identify 404/500 broken links.',
    tools: ['check_urls_health'],
    riskLevel: 'standard',
  },
  {
    id: 'youtube:analyze',
    label: 'YouTube Search & Playlist Analyzer',
    category: 'Content & Media',
    description: 'Search YouTube videos or extract video catalogs from channels and playlists.',
    tools: ['youtube_search', 'youtube_analyze'],
    riskLevel: 'standard',
  },
  {
    id: 'sessions:read',
    label: 'Workspace Sessions (Read)',
    category: 'Workspace Data',
    description: 'List and inspect saved crawl/filter sessions and URL lists from your workspace.',
    tools: ['list_sessions', 'get_session_details'],
    riskLevel: 'standard',
  },
  {
    id: 'sessions:write',
    label: 'Workspace Sessions (Write)',
    category: 'Workspace Data',
    description: 'Save agent-generated crawl or filtered URL outputs back into the workspace session list.',
    tools: ['save_session'],
    riskLevel: 'elevated',
  },
];

export const ALL_MCP_SCOPE_IDS: McpScopeId[] = MCP_SCOPE_CATALOG.map((s) => s.id);

export interface McpScopePreset {
  id: string;
  label: string;
  description: string;
  allowAllScopes: boolean;
  scopes: McpScopeId[];
}

export const MCP_SCOPE_PRESETS: McpScopePreset[] = [
  {
    id: 'full_access',
    label: 'All Permissions',
    description: 'Unrestricted access to every crawler, filter, extractor, media, and session tool.',
    allowAllScopes: true,
    scopes: ALL_MCP_SCOPE_IDS,
  },
  {
    id: 'filter_processor',
    label: 'Filter & Processor Only',
    description: 'Ideal for CLI cleaning pipelines: URL processor and raw text/link extraction only.',
    allowAllScopes: false,
    scopes: ['processor:filter', 'extractor:clean'],
  },
  {
    id: 'crawl_research',
    label: 'Crawl & Research Agent',
    description: 'Standard web crawling, AI smart crawl, bulk content fetch, entity parsing, and health checks.',
    allowAllScopes: false,
    scopes: ['crawler:execute', 'smart_crawler:execute', 'bulk:fetch', 'page:parse', 'health:check'],
  },
  {
    id: 'readonly_workspace',
    label: 'Read-Only & Health Audit',
    description: 'Inspect saved workspace sessions, filter URLs, and scan for broken links without writing.',
    allowAllScopes: false,
    scopes: ['sessions:read', 'processor:filter', 'health:check'],
  },
];

export interface McpCredentialProfile {
  id: string;
  userId?: string;
  name: string;
  description?: string;
  environmentHint: McpEnvironmentType;
  token: string;
  allowAllScopes: boolean;
  scopes: McpScopeId[];
  enabled: boolean;
  expiresAt: string | null; // ISO timestamp or null for never
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  totalCalls: number;
  blockedCalls: number;
}

export interface McpAuditLogEntry {
  id: string;
  timestamp: string;
  credentialId: string | null;
  credentialName: string;
  transport: McpTransportType;
  toolName: string;
  requiredScope: McpScopeId | 'auth';
  status: 'allowed' | 'denied_scope' | 'denied_inactive' | 'denied_expired' | 'denied_invalid' | 'error';
  durationMs: number;
  summary: string;
}

export function isCredentialExpired(cred: Pick<McpCredentialProfile, 'expiresAt'>): boolean {
  if (!cred.expiresAt) return false;
  const ts = Date.parse(cred.expiresAt);
  if (Number.isNaN(ts)) return false;
  return ts <= Date.now();
}

export function hasCredentialScope(
  cred: Pick<McpCredentialProfile, 'allowAllScopes' | 'scopes'>,
  scope: McpScopeId
): boolean {
  if (cred.allowAllScopes) return true;
  return Array.isArray(cred.scopes) && cred.scopes.includes(scope);
}
