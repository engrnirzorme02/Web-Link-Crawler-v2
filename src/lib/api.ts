/**
 * Client API & Resilient Networking Service
 * Provides exponential backoff retries, status code logging, and SSE reconnect management.
 */

/**
 * Resolve API paths for same-origin web deployment or a separately hosted backend.
 * VITE_API_BASE_URL is public client configuration only; never place secrets in it.
 */
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").trim().replace(/\/+$/, "");

export function apiUrl(path: string): string {
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export interface RetryOptions {
  maxRetries?: number;
  initialDelayMs?: number;
  backoffFactor?: number;
  onLog?: (message: string, type?: 'info' | 'error' | 'warning' | 'success') => void;
}

/**
 * Log networking event with structured tag to console and optional log callback.
 */
export function logNetworkEvent(
  message: string,
  type: 'info' | 'error' | 'warning' | 'success' = 'info',
  onLog?: (msg: string, type?: 'info' | 'error' | 'warning' | 'success') => void
) {
  const timestamp = new Date().toLocaleTimeString();
  const consoleMsg = `[CRAWL_NETWORK_LOG ${timestamp}] ${message}`;

  if (type === 'error') {
    console.error(consoleMsg);
  } else if (type === 'warning') {
    console.warn(consoleMsg);
  } else {
    console.log(consoleMsg);
  }

  if (onLog) {
    onLog(message, type);
  }
}

/**
 * Perform standard HTTP fetch with exponential backoff retry.
 * Handles network disconnections, server timeouts, and 5xx / 429 status codes gracefully.
 */
export async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  retryOpts: RetryOptions = {}
): Promise<Response> {
  const { maxRetries = 3, initialDelayMs = 1000, backoffFactor = 2, onLog } = retryOpts;
  const requestUrl = apiUrl(url);

  let attempt = 0;

  while (true) {
    try {
      logNetworkEvent(`Requesting: ${options.method || 'GET'} ${requestUrl} (Attempt ${attempt + 1}/${maxRetries + 1})`, 'info', onLog);

      const response = await fetch(requestUrl, options);

      logNetworkEvent(`Response status code: HTTP ${response.status} (${response.statusText || 'OK'}) for ${requestUrl}`, 
        response.ok ? 'success' : 'warning', 
        onLog
      );

      // If status code is 429 or 5xx, and we still have retry attempts remaining:
      if ((response.status === 429 || (response.status >= 500 && response.status <= 599)) && attempt < maxRetries) {
        attempt++;
        const delay = Math.min(initialDelayMs * Math.pow(backoffFactor, attempt - 1) + Math.random() * 200, 10000);
        logNetworkEvent(
          `Server returned HTTP ${response.status}. Retrying in ${Math.round(delay)}ms (Attempt ${attempt}/${maxRetries})...`,
          'warning',
          onLog
        );
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      return response;
    } catch (error: any) {
      attempt++;
      const isNetworkError = error.name === 'TypeError' || error.message?.includes('Failed to fetch') || error.message?.includes('NetworkError');
      const errDetail = isNetworkError ? 'Network glitch or connection refused' : error.message;

      logNetworkEvent(
        `Connection failure on ${requestUrl}: ${errDetail} (Attempt ${attempt}/${maxRetries + 1})`,
        'error',
        onLog
      );

      if (attempt > maxRetries) {
        throw new Error(`Connection error to server (${errDetail}) after ${maxRetries} retry attempts.`);
      }

      const delay = Math.min(initialDelayMs * Math.pow(backoffFactor, attempt - 1) + Math.random() * 200, 10000);
      logNetworkEvent(`Retrying connection to server in ${Math.round(delay)}ms...`, 'warning', onLog);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

/**
 * EventSource wrapper with exponential backoff reconnect logic.
 */
export interface SSEOptions {
  url: string;
  onMessage: (data: any) => void;
  onError?: (errorMessage: string) => void;
  onLog?: (message: string, type?: 'info' | 'error' | 'warning' | 'success') => void;
  maxRetries?: number;
  initialDelayMs?: number;
}

export function createEventSourceConnection({
  url,
  onMessage,
  onError,
  onLog,
  maxRetries = 4,
  initialDelayMs = 1000
}: SSEOptions) {
  const resolvedUrl = apiUrl(url);
  let abortController: AbortController | null = null;
  let retryCount = 0;
  let isClosedManually = false;
  let receivedTerminalEvent = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let eventCountInAttempt = 0;

  const scheduleRetry = (reason: string) => {
    if (isClosedManually || receivedTerminalEvent) return;
    retryCount++;
    if (retryCount <= maxRetries) {
      const delay = Math.min(initialDelayMs * Math.pow(2, retryCount - 1) + Math.random() * 250, 10000);
      logNetworkEvent(
        `${reason}. Retrying in ${Math.round(delay)}ms (Attempt ${retryCount}/${maxRetries})...`,
        'warning',
        onLog
      );
      reconnectTimer = setTimeout(() => {
        connect();
      }, delay);
    } else {
      const fatalMsg = `Connection error to server after ${maxRetries} reconnect attempts (${reason}). Please check network or server status.`;
      logNetworkEvent(fatalMsg, 'error', onLog);
      if (onError) {
        onError(fatalMsg);
      }
    }
  };

  const failImmediately = (reason: string) => {
    if (isClosedManually || receivedTerminalEvent) return;
    logNetworkEvent(reason, 'error', onLog);
    if (onError) {
      onError(reason);
    }
  };

  const dispatchSseBlock = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) continue; // Ignore heartbeats/comments
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''));
      }
    }

    if (dataLines.length === 0) return;

    const payloadText = dataLines.join('\n').trim();
    if (!payloadText) return;

    try {
      let parsed = JSON.parse(payloadText);
      // Normalize legacy { error: "..." } payloads
      if (parsed && typeof parsed === 'object' && !parsed.type && typeof parsed.error === 'string') {
        parsed = { type: 'error', message: parsed.error };
      }

      eventCountInAttempt++;
      if (eventCountInAttempt >= 3) {
        retryCount = 0;
      }

      if (parsed && (parsed.type === 'done' || parsed.type === 'error')) {
        receivedTerminalEvent = true;
      }

      onMessage(parsed);
    } catch (err) {
      console.error('Failed to parse SSE JSON chunk:', err, payloadText.slice(0, 120));
    }
  };

  const connect = async () => {
    if (isClosedManually || receivedTerminalEvent) return;

    abortController = new AbortController();
    eventCountInAttempt = 0;
    logNetworkEvent(`Connecting SSE stream to ${resolvedUrl} (Attempt ${retryCount + 1}/${maxRetries + 1})...`, 'info', onLog);

    try {
      const response = await fetch(resolvedUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: abortController.signal,
      });

      if (isClosedManually || receivedTerminalEvent) return;

      const contentType = (response.headers.get('content-type') || '').toLowerCase();

      if (!response.ok) {
        let detail = '';
        try {
          const text = await response.text();
          detail = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
        } catch {}

        const statusMsg = `Server returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`;
        // Retry only transient status codes (408, 429, 5xx)
        if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
          scheduleRetry(statusMsg);
        } else {
          failImmediately(statusMsg);
        }
        return;
      }

      if (!contentType.includes('text/event-stream')) {
        failImmediately(
          `Unexpected response type "${contentType || 'unknown'}" from server instead of SSE stream. Refresh the page if your preview session expired.`
        );
        return;
      }

      if (!response.body) {
        scheduleRetry('Server response stream has no readable body');
        return;
      }

      logNetworkEvent(`SSE stream connected successfully (HTTP ${response.status} OK) for ${resolvedUrl}`, 'success', onLog);

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!isClosedManually && !receivedTerminalEvent) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // Process complete SSE blocks separated by \n\n or \r\n\r\n
        let boundaryMatch: RegExpExecArray | null;
        const boundaryRegex = /\r?\n\r?\n/;
        while ((boundaryMatch = boundaryRegex.exec(buffer)) !== null) {
          const block = buffer.slice(0, boundaryMatch.index);
          buffer = buffer.slice(boundaryMatch.index + boundaryMatch[0].length);
          if (block.trim()) {
            dispatchSseBlock(block);
          }
          if (isClosedManually || receivedTerminalEvent) break;
        }
      }

      // Flush any trailing block if stream ended cleanly
      buffer += decoder.decode();
      if (!isClosedManually && !receivedTerminalEvent && buffer.trim()) {
        dispatchSseBlock(buffer);
      }

      if (!isClosedManually && !receivedTerminalEvent) {
        scheduleRetry('SSE stream closed unexpectedly before crawl completed');
      }
    } catch (err: any) {
      if (isClosedManually || receivedTerminalEvent || err?.name === 'AbortError') {
        return;
      }
      const msg = err?.message || 'Network connection error on SSE stream';
      scheduleRetry(msg);
    }
  };

  connect();

  return {
    close: () => {
      isClosedManually = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      logNetworkEvent(`SSE stream closed by client.`, 'info', onLog);
    }
  };
}

