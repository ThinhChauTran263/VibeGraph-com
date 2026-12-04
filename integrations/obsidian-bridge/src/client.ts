import {
  AnalyzeRequest,
  AnalyzeResponse,
  GraphResponse,
  HealthResponse,
  ImpactReport,
  ImpactRequest,
} from './types';

export interface VibeGraphClientConfig {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class VibeGraphHttpClient {
  public readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: VibeGraphClientConfig = {}) {
    const rawUrl = config.baseUrl ?? process.env.VIBEGRAPH_URL ?? 'http://127.0.0.1:8585';
    this.baseUrl = rawUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey ?? process.env.VIBEGRAPH_API_KEY;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.fetchFn = config.fetchImpl ?? globalThis.fetch;
  }

  private buildHeaders(hasJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (hasJsonBody) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.apiKey && this.apiKey.trim().length > 0) {
      const key = this.apiKey.trim();
      headers['X-API-Key'] = key;
      headers['Authorization'] = `Bearer ${key}`;
    }
    return headers;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    pathWithQuery: string,
    body?: unknown,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const url = `${this.baseUrl}${pathWithQuery}`;
    try {
      const response = await this.fetchFn(url, {
        method,
        headers: this.buildHeaders(body !== undefined),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        throw new Error(
          `VibeGraph HTTP ${response.status} on ${method} ${pathWithQuery}: ${errBody.slice(0, 400)}`,
        );
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  public async health(): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>('GET', '/api/v1/health');
  }

  public async analyze(req: AnalyzeRequest): Promise<AnalyzeResponse> {
    return this.requestJson<AnalyzeResponse>('POST', '/api/v1/analyze', {
      path: req.path,
      repo_id: req.repo_id,
      incremental: req.incremental ?? true,
    });
  }

  public async getGraph(options: { repoId?: string; maxNodes?: number } = {}): Promise<GraphResponse> {
    const params = new URLSearchParams();
    if (options.repoId) {
      params.set('repo_id', options.repoId);
    }
    if (options.maxNodes !== undefined && options.maxNodes > 0) {
      params.set('max_nodes', String(options.maxNodes));
    }
    const qs = params.toString();
    return this.requestJson<GraphResponse>('GET', `/api/v1/graph${qs ? `?${qs}` : ''}`);
  }

  public async computeImpact(req: ImpactRequest): Promise<ImpactReport> {
    return this.requestJson<ImpactReport>('POST', '/api/v1/impact', {
      repo_id: req.repo_id,
      target: req.target,
      direction: req.direction ?? 'both',
      max_depth: req.max_depth ?? 3,
      min_confidence: req.min_confidence ?? 0.5,
      profile: req.profile ?? 'call_graph',
    });
  }
}
