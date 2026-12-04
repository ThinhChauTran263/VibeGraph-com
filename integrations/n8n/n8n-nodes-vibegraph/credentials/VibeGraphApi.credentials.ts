import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class VibeGraphApi implements ICredentialType {
	name = 'vibeGraphApi';

	displayName = 'VibeGraph API';

	documentationUrl = 'https://github.com/vibegraph/vibegraph/tree/main/integrations/n8n';

	icon = 'file:vibegraph.svg' as const;

	properties: INodeProperties[] = [
		{
			displayName: 'Server Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'http://127.0.0.1:8585',
			placeholder: 'http://127.0.0.1:8585',
			required: true,
			description:
				'Base URL of the local vg-server instance (default http://127.0.0.1:8585 for local-first zero-Docker mode, or http://vibegraph-server:8585 inside optional Docker Compose)',
		},
		{
			displayName: 'MCP Streamable HTTP URL',
			name: 'mcpUrl',
			type: 'string',
			default: 'http://127.0.0.1:8585/mcp',
			placeholder: 'http://127.0.0.1:8585/mcp',
			description:
				'Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint exposed by vg-server / vg-mcp',
		},
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			description:
				'Optional project or server API key. Sent in X-API-Key and/or Authorization: Bearer headers when provided.',
		},
		{
			displayName: 'Auth Header Mode',
			name: 'authHeaderMode',
			type: 'options',
			options: [
				{
					name: 'Both X-API-Key and Bearer Token (Recommended)',
					value: 'both',
				},
				{
					name: 'X-API-Key Only',
					value: 'xApiKey',
				},
				{
					name: 'Authorization Bearer Only',
					value: 'bearer',
				},
				{
					name: 'No Authentication Header',
					value: 'none',
				},
			],
			default: 'both',
			description: 'How the API key should be attached to requests sent to vg-server and vg-mcp',
		},
		{
			displayName: 'Default Repository ID',
			name: 'defaultRepoId',
			type: 'string',
			default: 'default',
			placeholder: 'vibegraph',
			description:
				'Fallback repository identifier used when an operation leaves Repository ID blank',
		},
		{
			displayName: 'Webhook Signing Secret',
			name: 'webhookSecret',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			description:
				'Optional HMAC-SHA256 secret used by VibeGraph Trigger to verify X-VibeGraph-Signature headers on inbound webhooks',
		},
		{
			displayName: 'Request Timeout (ms)',
			name: 'requestTimeoutMs',
			type: 'number',
			default: 30000,
			typeOptions: {
				minValue: 1000,
				maxValue: 300000,
			},
			description: 'HTTP request timeout in milliseconds for vg-server REST calls',
		},
		{
			displayName: 'Ignore SSL Issues',
			name: 'allowUnauthorizedCerts',
			type: 'boolean',
			default: false,
			description:
				'Whether to connect even if TLS certificate validation fails (for self-signed internal staging endpoints)',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				'X-API-Key':
					'={{($credentials.apiKey && ($credentials.authHeaderMode === "both" || $credentials.authHeaderMode === "xApiKey")) ? $credentials.apiKey : undefined}}',
				Authorization:
					'={{($credentials.apiKey && ($credentials.authHeaderMode === "both" || $credentials.authHeaderMode === "bearer")) ? ("Bearer " + $credentials.apiKey) : undefined}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "")}}',
			url: '/api/v1/health',
			method: 'GET',
			skipSslCertificateValidation: '={{$credentials.allowUnauthorizedCerts}}',
		},
	};
}
