import {
	NodeConnectionTypes,
	type IDataObject,
	type IHookFunctions,
	type INodeType,
	type INodeTypeDescription,
	type ITriggerFunctions,
	type ITriggerResponse,
	type IWebhookFunctions,
	type IWebhookResponseData,
} from 'n8n-workflow';
import {
	SseStreamParser,
	buildAuthHeaders,
	canonicalizeTriggerEventType,
	getVibeGraphCredentials,
	meetsRiskThreshold,
	normalizeRiskLevel,
	resolveRepoId,
	verifyWebhookSignature,
	vibeGraphApiRequest,
	type ParsedSseFrame,
} from '../VibeGraph/GenericFunctions';
import type { CanonicalTriggerEventType, RiskLevel } from '../VibeGraph/VibeGraphTypes';

interface FilterCriteria {
	allowedEvents: Set<CanonicalTriggerEventType>;
	minBlastRadiusRisk: RiskLevel;
	repoIdFilter?: string;
}

function evaluateEventFilter(
	rawPayload: IDataObject,
	sseEventHeader: string | undefined,
	criteria: FilterCriteria,
): IDataObject | null {
	const candidateType =
		canonicalizeTriggerEventType(rawPayload.event_type) ??
		canonicalizeTriggerEventType(rawPayload.event) ??
		canonicalizeTriggerEventType(sseEventHeader);

	if (!candidateType || !criteria.allowedEvents.has(candidateType)) {
		return null;
	}

	if (criteria.repoIdFilter) {
		const eventRepoId = String(rawPayload.repo_id ?? '').trim();
		if (eventRepoId && eventRepoId !== criteria.repoIdFilter) {
			return null;
		}
	}

	const nestedData =
		rawPayload.data && typeof rawPayload.data === 'object'
			? (rawPayload.data as IDataObject)
			: undefined;

	const rawRisk = rawPayload.risk_level ?? nestedData?.risk_level;
	const normalizedRisk = rawRisk ? normalizeRiskLevel(rawRisk) : undefined;

	if (candidateType === 'blast_radius_alert') {
		const effectiveRisk = normalizedRisk ?? 'HIGH';
		if (!meetsRiskThreshold(effectiveRisk, criteria.minBlastRadiusRisk)) {
			return null;
		}
		return {
			...rawPayload,
			event_type: candidateType,
			risk_level: effectiveRisk,
			timestamp: rawPayload.timestamp ?? new Date().toISOString(),
		};
	}

	return {
		...rawPayload,
		event_type: candidateType,
		...(normalizedRisk ? { risk_level: normalizedRisk } : {}),
		timestamp: rawPayload.timestamp ?? new Date().toISOString(),
	};
}

export class VibeGraphTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'VibeGraph Trigger',
		name: 'vibeGraphTrigger',
		icon: 'file:vibegraph.svg',
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["transportMode"] + ": " + ($parameter["events"] || []).join(", ")}}',
		description:
			'Starts an n8n workflow via real-time SSE stream or webhook push when VibeGraph detects High/Critical Blast Radius, Index Completion, or Architecture Drift',
		defaults: {
			name: 'VibeGraph Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'vibeGraphApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'vibegraph-events',
			},
		],
		properties: [
			{
				displayName: 'Transport Mode',
				name: 'transportMode',
				type: 'options',
				options: [
					{
						name: 'Webhook Push (Recommended for Production / Queue Mode)',
						value: 'webhook',
						description:
							'Receives outbound HTTP POST event webhooks from vg-server (auto-subscribes via /api/v1/webhooks/subscribe)',
					},
					{
						name: 'Server-Sent Events Stream (SSE — Firewall-Friendly Outbound)',
						value: 'sse',
						description:
							'Connects directly to GET /api/v1/events/stream on vg-server without requiring a publicly reachable n8n webhook URL',
					},
				],
				default: 'webhook',
				description: 'How VibeGraph events are delivered to this trigger node',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				options: [
					{
						name: 'High/Critical Blast Radius Detected',
						value: 'blast_radius_alert',
						description:
							'Fires when a commit, PR, or live file change impacts a symbol with HIGH or CRITICAL blast radius',
					},
					{
						name: 'Index Completed',
						value: 'index_completed',
						description:
							'Fires when full or incremental repository indexing completes in vg-server',
					},
					{
						name: 'Architecture Drift Alert',
						value: 'architecture_drift',
						description:
							'Fires when VibeGraph detects cross-layer boundary violations, new cyclic clusters, or modularity degradation',
					},
				],
				default: ['blast_radius_alert'],
				description: 'Which VibeGraph lifecycle and governance events trigger this workflow',
			},
			{
				displayName: 'Minimum Blast-Radius Severity',
				name: 'minRiskLevel',
				type: 'options',
				options: [
					{
						name: 'HIGH or CRITICAL (Recommended)',
						value: 'HIGH',
					},
					{
						name: 'CRITICAL Only',
						value: 'CRITICAL',
					},
				],
				default: 'HIGH',
				displayOptions: {
					show: {
						events: ['blast_radius_alert'],
					},
				},
				description: 'Minimum risk level required to fire High/Critical Blast Radius alerts',
			},
			{
				displayName: 'Repository ID Filter',
				name: 'repoIdFilter',
				type: 'string',
				default: '',
				placeholder: 'vibegraph',
				description:
					'Optional repository ID to restrict events to a single project. Leave empty to listen across all repositories.',
			},
			{
				displayName: 'Auto-Register Webhook on vg-server',
				name: 'autoRegisterWebhook',
				type: 'boolean',
				default: true,
				displayOptions: {
					show: {
						transportMode: ['webhook'],
					},
				},
				description:
					'Whether to automatically register/unregister this n8n webhook URL on vg-server (/api/v1/webhooks/subscribe) when the workflow is activated or deactivated',
			},
			{
				displayName: 'SSE Reconnect Base Delay (ms)',
				name: 'sseReconnectDelayMs',
				type: 'number',
				default: 2000,
				typeOptions: {
					minValue: 250,
					maxValue: 60000,
				},
				displayOptions: {
					show: {
						transportMode: ['sse'],
					},
				},
				description:
					'Initial reconnection backoff in milliseconds if the /api/v1/events/stream connection drops',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const transportMode = this.getNodeParameter('transportMode', 'webhook') as string;
				const autoRegister = this.getNodeParameter('autoRegisterWebhook', true) as boolean;
				if (transportMode !== 'webhook' || !autoRegister) {
					return true;
				}
				const webhookData = this.getWorkflowStaticData('node');
				return typeof webhookData.subscriptionId === 'string' && webhookData.subscriptionId.length > 0;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const transportMode = this.getNodeParameter('transportMode', 'webhook') as string;
				const autoRegister = this.getNodeParameter('autoRegisterWebhook', true) as boolean;
				if (transportMode !== 'webhook' || !autoRegister) {
					return true;
				}

				const webhookUrl = this.getNodeWebhookUrl('default');
				if (!webhookUrl) {
					return false;
				}

				const creds = await getVibeGraphCredentials(this);
				const events = this.getNodeParameter('events', []) as string[];
				const explicitRepo = this.getNodeParameter('repoIdFilter', '') as string;
				const repoId = explicitRepo.trim() || undefined;

				const body: IDataObject = {
					callback_url: webhookUrl,
					events,
				};
				if (repoId) {
					body.repo_id = repoId;
				}
				if (creds.webhookSecret) {
					body.secret = creds.webhookSecret;
				}

				try {
					const response = await vibeGraphApiRequest(
						this,
						'POST',
						'/api/v1/webhooks/subscribe',
						body,
					);
					const webhookData = this.getWorkflowStaticData('node');
					webhookData.subscriptionId = String(
						response.subscription_id ?? response.id ?? `local-${Date.now()}`,
					);
					return true;
				} catch {
					// Allow manual / external webhook delivery even if vg-server is offline at activation time
					const webhookData = this.getWorkflowStaticData('node');
					webhookData.subscriptionId = `passive-${Date.now()}`;
					return true;
				}
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const webhookData = this.getWorkflowStaticData('node');
				const subscriptionId = webhookData.subscriptionId as string | undefined;
				delete webhookData.subscriptionId;

				if (!subscriptionId || subscriptionId.startsWith('passive-')) {
					return true;
				}

				try {
					await vibeGraphApiRequest(
						this,
						'DELETE',
						`/api/v1/webhooks/subscribe/${encodeURIComponent(subscriptionId)}`,
					);
				} catch {
					// Ignore cleanup errors if subscription was already removed or server restarted
				}
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const creds = await getVibeGraphCredentials(this);
		const req = this.getRequestObject();
		const headers = this.getHeaderData();
		const bodyData = this.getBodyData();

		if (creds.webhookSecret) {
			const sigHeader =
				(headers['x-vibegraph-signature'] as string | undefined) ??
				(headers['x-hub-signature-256'] as string | undefined);
			const rawBody =
				(req as unknown as { rawBody?: Buffer | string }).rawBody ?? JSON.stringify(bodyData);
			if (!verifyWebhookSignature(rawBody, sigHeader, creds.webhookSecret)) {
				const res = this.getResponseObject();
				res.status(401).json({ error: 'Invalid VibeGraph webhook HMAC signature' });
				return {
					noWebhookResponse: true,
				};
			}
		}

		const selectedEvents = (this.getNodeParameter('events', []) as string[])
			.map((e) => canonicalizeTriggerEventType(e))
			.filter((e): e is CanonicalTriggerEventType => e !== null);
		const minRiskLevel = (this.getNodeParameter('minRiskLevel', 'HIGH') as RiskLevel) ?? 'HIGH';
		const repoIdFilter = (this.getNodeParameter('repoIdFilter', '') as string).trim() || undefined;

		const headerEvent = headers['x-vibegraph-event'] as string | undefined;
		const matched = evaluateEventFilter(bodyData, headerEvent, {
			allowedEvents: new Set(selectedEvents),
			minBlastRadiusRisk: minRiskLevel,
			repoIdFilter,
		});

		if (!matched) {
			return {
				webhookResponse: {
					accepted: true,
					triggered: false,
					reason: 'Event filtered out by VibeGraph Trigger criteria',
				},
			};
		}

		return {
			webhookResponse: {
				accepted: true,
				triggered: true,
				event_type: matched.event_type,
			},
			workflowData: [
				this.helpers.returnJsonArray([
					{
						...matched,
						_trigger_transport: 'webhook',
					},
				]),
			],
		};
	}

	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		const transportMode = this.getNodeParameter('transportMode', 'webhook') as string;
		if (transportMode !== 'sse') {
			return {
				closeFunction: async () => {},
			};
		}

		const creds = await getVibeGraphCredentials(this);
		const selectedEvents = (this.getNodeParameter('events', []) as string[])
			.map((e) => canonicalizeTriggerEventType(e))
			.filter((e): e is CanonicalTriggerEventType => e !== null);
		const minRiskLevel = (this.getNodeParameter('minRiskLevel', 'HIGH') as RiskLevel) ?? 'HIGH';
		const explicitRepoFilter = (this.getNodeParameter('repoIdFilter', '') as string).trim();
		const repoIdFilter = explicitRepoFilter || resolveRepoId('', creds) || undefined;
		const baseDelayMs = Math.max(
			250,
			Number(this.getNodeParameter('sseReconnectDelayMs', 2000)) || 2000,
		);

		const criteria: FilterCriteria = {
			allowedEvents: new Set(selectedEvents),
			minBlastRadiusRisk: minRiskLevel,
			repoIdFilter: explicitRepoFilter || undefined,
		};

		let closed = false;
		let activeAbortController: AbortController | null = null;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let lastEventId: string | undefined;

		const handleParsedFrame = (frame: ParsedSseFrame): void => {
			if (frame.id) {
				lastEventId = frame.id;
			}
			let parsedJson: IDataObject;
			try {
				parsedJson = JSON.parse(frame.data) as IDataObject;
			} catch {
				parsedJson = {
					summary: frame.data,
					event_type: frame.event,
				};
			}

			const matched = evaluateEventFilter(parsedJson, frame.event, criteria);
			if (matched) {
				this.emit([
					this.helpers.returnJsonArray([
						{
							...matched,
							_trigger_transport: 'sse',
							...(frame.id ? { _sse_event_id: frame.id } : {}),
						},
					]),
				]);
			}
		};

		const connectLoop = async (): Promise<void> => {
			let attempt = 0;
			while (!closed) {
				activeAbortController = new AbortController();
				const parser = new SseStreamParser();
				const streamUrl = new URL(`${creds.baseUrl}/api/v1/events/stream`);
				if (repoIdFilter && explicitRepoFilter) {
					streamUrl.searchParams.set('repo_id', explicitRepoFilter);
				}

				const headers: Record<string, string> = {
					Accept: 'text/event-stream',
					'Cache-Control': 'no-cache',
					...buildAuthHeaders(creds),
				};
				if (lastEventId) {
					headers['Last-Event-ID'] = lastEventId;
				}

				try {
					const response = await fetch(streamUrl.toString(), {
						method: 'GET',
						headers,
						signal: activeAbortController.signal,
					});

					if (!response.ok || !response.body) {
						throw new Error(
							`SSE connection to ${streamUrl.toString()} failed with HTTP ${response.status}`,
						);
					}

					attempt = 0;
					const reader = response.body.getReader();
					const decoder = new TextDecoder('utf-8');

					while (!closed) {
						const { value, done } = await reader.read();
						if (done) {
							break;
						}
						if (value) {
							const chunk = decoder.decode(value, { stream: true });
							const frames = parser.feed(chunk);
							for (const frame of frames) {
								handleParsedFrame(frame);
							}
						}
					}

					for (const trailingFrame of parser.flush()) {
						handleParsedFrame(trailingFrame);
					}
				} catch {
					if (closed) {
						return;
					}
				}

				if (closed) {
					return;
				}

				attempt += 1;
				const delay = Math.min(30000, baseDelayMs * Math.pow(2, Math.min(attempt - 1, 4)));
				await new Promise<void>((resolve) => {
					reconnectTimer = setTimeout(() => {
						reconnectTimer = null;
						resolve();
					}, delay);
				});
			}
		};

		void connectLoop();

		return {
			closeFunction: async () => {
				closed = true;
				if (reconnectTimer) {
					clearTimeout(reconnectTimer);
					reconnectTimer = null;
				}
				if (activeAbortController) {
					activeAbortController.abort();
					activeAbortController = null;
				}
			},
		};
	}
}
