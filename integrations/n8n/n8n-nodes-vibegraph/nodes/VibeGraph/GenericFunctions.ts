import { createHmac, timingSafeEqual } from 'node:crypto';
import {
	NodeApiError,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type IHookFunctions,
	type IHttpRequestMethods,
	type IHttpRequestOptions,
	type ITriggerFunctions,
	type IWebhookFunctions,
	type JsonObject,
} from 'n8n-workflow';
import type { CanonicalTriggerEventType, RiskLevel } from './VibeGraphTypes';

export type VibeGraphExecutionContext =
	| IExecuteFunctions
	| IHookFunctions
	| IWebhookFunctions
	| ITriggerFunctions;

export interface ResolvedVibeGraphCredentials {
	baseUrl: string;
	mcpUrl: string;
	apiKey: string;
	authHeaderMode: 'both' | 'xApiKey' | 'bearer' | 'none';
	defaultRepoId: string;
	webhookSecret: string;
	requestTimeoutMs: number;
	allowUnauthorizedCerts: boolean;
}

export interface ParsedSseFrame {
	id?: string;
	event: string;
	data: string;
	retry?: number;
}

const RISK_LEVEL_ORDER: Record<RiskLevel, number> = {
	LOW: 1,
	MEDIUM: 2,
	HIGH: 3,
	CRITICAL: 4,
};

export function normalizeBaseUrl(rawUrl: string | undefined, fallback = 'http://127.0.0.1:8585'): string {
	const trimmed = (rawUrl ?? '').trim();
	const candidate = trimmed.length > 0 ? trimmed : fallback;
	return candidate.replace(/\/+$/, '');
}

export async function getVibeGraphCredentials(
	context: VibeGraphExecutionContext,
): Promise<ResolvedVibeGraphCredentials> {
	const raw = (await context.getCredentials('vibeGraphApi')) as IDataObject;
	const baseUrl = normalizeBaseUrl(raw.baseUrl as string | undefined, 'http://127.0.0.1:8585');
	const mcpUrl = normalizeBaseUrl(
		raw.mcpUrl as string | undefined,
		`${baseUrl}/mcp`,
	);
	const authModeRaw = (raw.authHeaderMode as string | undefined) ?? 'both';
	const authHeaderMode = (
		['both', 'xApiKey', 'bearer', 'none'].includes(authModeRaw) ? authModeRaw : 'both'
	) as ResolvedVibeGraphCredentials['authHeaderMode'];

	const timeoutNum = Number(raw.requestTimeoutMs ?? 30000);
	const requestTimeoutMs = Number.isFinite(timeoutNum) && timeoutNum >= 1000 ? timeoutNum : 30000;

	return {
		baseUrl,
		mcpUrl,
		apiKey: String(raw.apiKey ?? '').trim(),
		authHeaderMode,
		defaultRepoId: String(raw.defaultRepoId ?? '').trim(),
		webhookSecret: String(raw.webhookSecret ?? '').trim(),
		requestTimeoutMs,
		allowUnauthorizedCerts: Boolean(raw.allowUnauthorizedCerts ?? false),
	};
}

export function buildAuthHeaders(creds: ResolvedVibeGraphCredentials): Record<string, string> {
	const headers: Record<string, string> = {};
	if (!creds.apiKey || creds.authHeaderMode === 'none') {
		return headers;
	}
	if (creds.authHeaderMode === 'both' || creds.authHeaderMode === 'xApiKey') {
		headers['X-API-Key'] = creds.apiKey;
	}
	if (creds.authHeaderMode === 'both' || creds.authHeaderMode === 'bearer') {
		headers.Authorization = `Bearer ${creds.apiKey}`;
	}
	return headers;
}

export function resolveRepoId(explicitRepoId: string | undefined, creds: ResolvedVibeGraphCredentials): string | undefined {
	const cleanedExplicit = (explicitRepoId ?? '').trim();
	if (cleanedExplicit.length > 0) {
		return cleanedExplicit;
	}
	if (creds.defaultRepoId.length > 0) {
		return creds.defaultRepoId;
	}
	return undefined;
}

export async function vibeGraphApiRequest(
	context: VibeGraphExecutionContext,
	method: IHttpRequestMethods,
	endpoint: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	const creds = await getVibeGraphCredentials(context);
	const normalizedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
	const options: IHttpRequestOptions = {
		method,
		url: `${creds.baseUrl}${normalizedEndpoint}`,
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...buildAuthHeaders(creds),
		},
		json: true,
		timeout: creds.requestTimeoutMs,
		skipSslCertificateValidation: creds.allowUnauthorizedCerts,
	};

	if (body && Object.keys(body).length > 0 && method !== 'GET') {
		options.body = body;
	}
	if (qs && Object.keys(qs).length > 0) {
		options.qs = qs;
	}

	try {
		const response = await context.helpers.httpRequest(options);
		if (typeof response === 'string') {
			try {
				return JSON.parse(response) as IDataObject;
			} catch {
				return { raw: response };
			}
		}
		if (Array.isArray(response)) {
			return { items: response };
		}
		return (response ?? {}) as IDataObject;
	} catch (error) {
		throw new NodeApiError(context.getNode(), error as JsonObject, {
			message: `VibeGraph API request failed (${method} ${normalizedEndpoint})`,
		});
	}
}

function isHttp404Error(err: unknown): boolean {
	if (!err || typeof err !== 'object') {
		return false;
	}
	const record = err as Record<string, unknown>;
	const httpCode = String(record.httpCode ?? record.statusCode ?? '');
	if (httpCode === '404') {
		return true;
	}
	const cause = record.cause as Record<string, unknown> | undefined;
	if (cause && String(cause.statusCode ?? cause.status ?? '') === '404') {
		return true;
	}
	const msg = String(record.message ?? '');
	return /\b404\b/.test(msg);
}

export async function vibeGraphExplainFailureWithFallback(
	context: VibeGraphExecutionContext,
	payload: IDataObject,
): Promise<IDataObject> {
	try {
		return await vibeGraphApiRequest(context, 'POST', '/api/v1/explain-failure', payload);
	} catch (primaryErr) {
		if (!isHttp404Error(primaryErr)) {
			throw primaryErr;
		}
	}

	try {
		return await vibeGraphApiRequest(context, 'POST', '/api/v1/failure-path', payload);
	} catch (aliasErr) {
		if (!isHttp404Error(aliasErr)) {
			throw aliasErr;
		}
	}

	// Final resilient fallback: invoke vg-mcp Streamable HTTP JSON-RPC 2.0 tool `vibegraph_explain_failure_path`
	const creds = await getVibeGraphCredentials(context);
	const rpcRequest: IDataObject = {
		jsonrpc: '2.0',
		id: `vg-n8n-${Date.now()}`,
		method: 'tools/call',
		params: {
			name: 'vibegraph_explain_failure_path',
			arguments: payload,
		},
	};

	try {
		const rawRpc = (await context.helpers.httpRequest({
			method: 'POST',
			url: creds.mcpUrl,
			headers: {
				Accept: 'application/json, text/event-stream',
				'Content-Type': 'application/json',
				...buildAuthHeaders(creds),
			},
			body: rpcRequest,
			json: true,
			timeout: creds.requestTimeoutMs,
			skipSslCertificateValidation: creds.allowUnauthorizedCerts,
		})) as IDataObject;

		if (rawRpc.error) {
			throw new NodeOperationError(
				context.getNode(),
				`MCP vibegraph_explain_failure_path returned error: ${JSON.stringify(rawRpc.error)}`,
			);
		}
		const result = (rawRpc.result ?? {}) as IDataObject;
		if (result.structuredContent && typeof result.structuredContent === 'object') {
			return result.structuredContent as IDataObject;
		}
		const contentArr = Array.isArray(result.content) ? (result.content as IDataObject[]) : [];
		const firstText = contentArr.find((entry) => entry.type === 'text' && typeof entry.text === 'string');
		if (firstText && typeof firstText.text === 'string') {
			try {
				return JSON.parse(firstText.text) as IDataObject;
			} catch {
				return { summary: firstText.text, mcp_raw: result };
			}
		}
		return result;
	} catch (mcpErr) {
		if (mcpErr instanceof NodeOperationError) {
			throw mcpErr;
		}
		throw new NodeApiError(context.getNode(), mcpErr as JsonObject, {
			message: 'VibeGraph Explain Failure Path failed on REST and MCP fallback endpoints',
		});
	}
}

export function extractChangedFilesFromUnifiedDiff(diffText: string): string[] {
	const files = new Set<string>();
	const lines = diffText.split(/\r?\n/);

	for (const line of lines) {
		const gitHeaderMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
		if (gitHeaderMatch) {
			const bPath = gitHeaderMatch[2].trim();
			if (bPath && bPath !== '/dev/null' && bPath !== 'dev/null') {
				files.add(bPath);
			}
			continue;
		}
		if (line.startsWith('+++ ')) {
			const rawTarget = line.slice(4).trim();
			if (!rawTarget || rawTarget === '/dev/null' || rawTarget === 'dev/null') {
				continue;
			}
			const normalized = rawTarget.startsWith('b/') ? rawTarget.slice(2) : rawTarget;
			// Strip optional git timestamp suffix after tab
			const tabIdx = normalized.indexOf('\t');
			const cleanPath = (tabIdx >= 0 ? normalized.slice(0, tabIdx) : normalized).trim();
			if (cleanPath.length > 0 && cleanPath !== '/dev/null' && cleanPath !== 'dev/null') {
				files.add(cleanPath);
			}
		}
	}

	return Array.from(files);
}

export function parseStringList(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw
			.map((item) => String(item ?? '').trim())
			.filter((item) => item.length > 0);
	}
	if (typeof raw !== 'string') {
		return [];
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return [];
	}
	if (trimmed.startsWith('[')) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (Array.isArray(parsed)) {
				return parsed
					.map((item) => String(item ?? '').trim())
					.filter((item) => item.length > 0);
			}
		} catch {
			// Fall back to delimiter split below
		}
	}
	return trimmed
		.split(/[\r\n,]+/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

export function normalizeRiskLevel(raw: unknown): RiskLevel {
	const upper = String(raw ?? 'LOW').trim().toUpperCase();
	if (upper === 'CRITICAL' || upper === 'HIGH' || upper === 'MEDIUM' || upper === 'LOW') {
		return upper;
	}
	return 'LOW';
}

export function meetsRiskThreshold(actual: unknown, threshold: RiskLevel): boolean {
	const normalizedActual = normalizeRiskLevel(actual);
	return RISK_LEVEL_ORDER[normalizedActual] >= RISK_LEVEL_ORDER[threshold];
}

export function canonicalizeTriggerEventType(raw: unknown): CanonicalTriggerEventType | null {
	const normalized = String(raw ?? '')
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, '_');

	if (
		normalized === 'blast_radius_alert' ||
		normalized === 'blast_radius_detected' ||
		normalized === 'high_blast_radius' ||
		normalized === 'critical_blast_radius'
	) {
		return 'blast_radius_alert';
	}
	if (
		normalized === 'index_completed' ||
		normalized === 'indexing_completed' ||
		normalized === 'analyze_completed'
	) {
		return 'index_completed';
	}
	if (
		normalized === 'architecture_drift' ||
		normalized === 'architecture_drift_alert' ||
		normalized === 'drift_alert'
	) {
		return 'architecture_drift';
	}
	return null;
}

export function verifyWebhookSignature(
	rawBody: string | Buffer,
	signatureHeader: string | undefined,
	secret: string,
): boolean {
	if (!secret) {
		return true;
	}
	if (!signatureHeader || signatureHeader.trim().length === 0) {
		return false;
	}
	const providedHex = signatureHeader.trim().replace(/^sha256=/i, '');
	if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) {
		return false;
	}
	const expectedHex = createHmac('sha256', secret).update(rawBody).digest('hex');
	const expectedBuf = Buffer.from(expectedHex, 'hex');
	const providedBuf = Buffer.from(providedHex, 'hex');
	if (expectedBuf.length !== providedBuf.length) {
		return false;
	}
	return timingSafeEqual(expectedBuf, providedBuf);
}

export class SseStreamParser {
	private buffer = '';

	public feed(chunk: string): ParsedSseFrame[] {
		this.buffer += chunk;
		// Normalize CRLF and CR into LF across complete frame boundaries
		const normalized = this.buffer.replace(/\r\n/g, '\n');
		const blocks = normalized.split('\n\n');
		// Keep trailing incomplete block in buffer
		this.buffer = blocks.pop() ?? '';

		const frames: ParsedSseFrame[] = [];
		for (const block of blocks) {
			const parsed = this.parseBlock(block);
			if (parsed) {
				frames.push(parsed);
			}
		}
		return frames;
	}

	public flush(): ParsedSseFrame[] {
		if (!this.buffer.trim()) {
			this.buffer = '';
			return [];
		}
		const remaining = this.buffer.replace(/\r\n/g, '\n');
		this.buffer = '';
		const parsed = this.parseBlock(remaining);
		return parsed ? [parsed] : [];
	}

	private parseBlock(block: string): ParsedSseFrame | null {
		const lines = block.split('\n');
		let eventName = 'message';
		let eventId: string | undefined;
		let retryMs: number | undefined;
		const dataLines: string[] = [];

		for (const line of lines) {
			if (!line || line.startsWith(':')) {
				// Comment / keepalive heartbeat
				continue;
			}
			const colonIdx = line.indexOf(':');
			const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
			let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : '';
			if (value.startsWith(' ')) {
				value = value.slice(1);
			}

			if (field === 'event' && value.length > 0) {
				eventName = value;
			} else if (field === 'data') {
				dataLines.push(value);
			} else if (field === 'id') {
				eventId = value;
			} else if (field === 'retry') {
				const parsedRetry = Number.parseInt(value, 10);
				if (Number.isFinite(parsedRetry) && parsedRetry >= 0) {
					retryMs = parsedRetry;
				}
			}
		}

		if (dataLines.length === 0) {
			return null;
		}

		return {
			id: eventId,
			event: eventName,
			data: dataLines.join('\n'),
			retry: retryMs,
		};
	}
}
