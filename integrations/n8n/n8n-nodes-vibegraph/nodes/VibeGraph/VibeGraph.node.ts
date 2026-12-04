import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import {
	extractChangedFilesFromUnifiedDiff,
	getVibeGraphCredentials,
	meetsRiskThreshold,
	normalizeRiskLevel,
	parseStringList,
	resolveRepoId,
	vibeGraphApiRequest,
	vibeGraphExplainFailureWithFallback,
} from './GenericFunctions';
import type { RiskLevel } from './VibeGraphTypes';

export class VibeGraph implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'VibeGraph',
		name: 'vibeGraph',
		icon: 'file:vibegraph.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Execute Code Property Graph analysis, blast-radius impact checks, execution flow queries, symbol context lookups, git change risk detection, and stacktrace failure-path triage against vg-server',
		defaults: {
			name: 'VibeGraph',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'vibeGraphApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Analyze Repository',
						value: 'analyzeRepository',
						description: 'Index or incrementally re-index a multi-language repository into VibeGraph',
						action: 'Analyze a multi-language repository',
					},
					{
						name: 'Detect Git Changes',
						value: 'detectGitChanges',
						description:
							'Map changed files, git refs, or unified PR diffs to affected symbols, processes, risk level, and tests',
						action: 'Detect git changes and blast radius',
					},
					{
						name: 'Explain Failure Path',
						value: 'explainFailurePath',
						description:
							'Resolve runtime stacktrace frames onto the Code Property Graph to isolate root-cause candidates and execution flows',
						action: 'Explain stacktrace failure path',
					},
					{
						name: 'Get Symbol Context',
						value: 'getSymbolContext',
						description:
							'Retrieve 360-degree callers, callees, importers, type references, functional cluster, execution flows, and source snippet for a symbol',
						action: 'Get 360-degree symbol context',
					},
					{
						name: 'Impact Analysis (Blast Radius)',
						value: 'impactAnalysis',
						description:
							'Compute upstream/downstream blast radius, affected execution flows, and LOW/MEDIUM/HIGH/CRITICAL risk score for a symbol',
						action: 'Compute blast-radius impact analysis',
					},
					{
						name: 'Query Execution Flows',
						value: 'queryExecutionFlows',
						description:
							'Run hybrid BM25 + semantic search over symbols, functional clusters, and end-to-end execution flows',
						action: 'Query symbols and execution flows',
					},
				],
				default: 'impactAnalysis',
			},
			{
				displayName: 'Repository ID',
				name: 'repoId',
				type: 'string',
				default: '',
				placeholder: 'vibegraph',
				description:
					'Repository identifier in vg-server. Leave blank to use the Default Repository ID configured in credentials.',
			},

			// ------------------------------------------------------------------
			// 1. Analyze Repository
			// ------------------------------------------------------------------
			{
				displayName: 'Repository Path',
				name: 'repoPath',
				type: 'string',
				required: true,
				default: '',
				placeholder: '/workspace/repos/my-service',
				displayOptions: {
					show: {
						operation: ['analyzeRepository'],
					},
				},
				description: 'Server-accessible filesystem path of the repository to index',
			},
			{
				displayName: 'Incremental Re-Index',
				name: 'incremental',
				type: 'boolean',
				default: true,
				displayOptions: {
					show: {
						operation: ['analyzeRepository'],
					},
				},
				description:
					'Whether to use SHA-256 FileDigest diffing so only added, modified, or deleted files are re-parsed',
			},
			{
				displayName: 'Languages Filter',
				name: 'languages',
				type: 'multiOptions',
				options: [
					{ name: 'C', value: 'c' },
					{ name: 'C#', value: 'csharp' },
					{ name: 'C++', value: 'cpp' },
					{ name: 'Go', value: 'go' },
					{ name: 'Java', value: 'java' },
					{ name: 'JavaScript', value: 'javascript' },
					{ name: 'Kotlin', value: 'kotlin' },
					{ name: 'PHP', value: 'php' },
					{ name: 'Python', value: 'python' },
					{ name: 'Ruby', value: 'ruby' },
					{ name: 'Rust', value: 'rust' },
					{ name: 'Swift', value: 'swift' },
					{ name: 'TypeScript', value: 'typescript' },
				],
				default: [],
				displayOptions: {
					show: {
						operation: ['analyzeRepository'],
					},
				},
				description:
					'Optional subset of programming languages to index. Leave empty to auto-detect all supported languages.',
			},

			// ------------------------------------------------------------------
			// 2. Impact Analysis (Blast Radius)
			// ------------------------------------------------------------------
			{
				displayName: 'Target Symbol',
				name: 'targetSymbol',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'PaymentService::authorizeCapture',
				displayOptions: {
					show: {
						operation: ['impactAnalysis'],
					},
				},
				description: 'Symbol name, qualified name, or deterministic symbol ID to analyze',
			},
			{
				displayName: 'Traversal Direction',
				name: 'direction',
				type: 'options',
				options: [
					{
						name: 'Upstream (Callers / Dependents — What Will Break)',
						value: 'upstream',
					},
					{
						name: 'Downstream (Callees / Dependencies)',
						value: 'downstream',
					},
					{
						name: 'Both Directions',
						value: 'both',
					},
				],
				default: 'upstream',
				displayOptions: {
					show: {
						operation: ['impactAnalysis'],
					},
				},
				description: 'Graph traversal direction for blast-radius calculation',
			},
			{
				displayName: 'Max Traversal Depth',
				name: 'maxDepth',
				type: 'number',
				default: 3,
				typeOptions: {
					minValue: 1,
					maxValue: 10,
				},
				displayOptions: {
					show: {
						operation: ['impactAnalysis'],
					},
				},
				description: 'Maximum N-hop traversal depth (depth=1 direct dependents, depth=2..3 transitive)',
			},
			{
				displayName: 'Impact Profile',
				name: 'profile',
				type: 'options',
				options: [
					{ name: 'Call Graph (Calls + Route Flows)', value: 'call_graph' },
					{ name: 'Dependency (Calls + Imports + DI)', value: 'dependency' },
					{ name: 'Structural (Extends + Implements + Overrides)', value: 'structural' },
					{ name: 'Type & Data Flow (Reads + Writes + Returns + Params)', value: 'type_data_flow' },
				],
				default: 'call_graph',
				displayOptions: {
					show: {
						operation: ['impactAnalysis'],
					},
				},
				description: 'Relationship edge profile included in the blast-radius traversal',
			},
			{
				displayName: 'Minimum Edge Confidence',
				name: 'minConfidence',
				type: 'number',
				default: 0.5,
				typeOptions: {
					minValue: 0,
					maxValue: 1,
					numberPrecision: 2,
				},
				displayOptions: {
					show: {
						operation: ['impactAnalysis'],
					},
				},
				description: 'Minimum resolution confidence score (0.0 to 1.0) required to traverse an edge',
			},
			{
				displayName: 'Risk Gate Threshold',
				name: 'riskGateThreshold',
				type: 'options',
				options: [
					{ name: 'None (Report Only)', value: 'none' },
					{ name: 'MEDIUM or Higher', value: 'MEDIUM' },
					{ name: 'HIGH or Higher', value: 'HIGH' },
					{ name: 'CRITICAL Only', value: 'CRITICAL' },
				],
				default: 'none',
				displayOptions: {
					show: {
						operation: ['impactAnalysis'],
					},
				},
				description:
					'Annotates output with gate_blocked=true when the computed risk_level meets or exceeds this threshold',
			},
			{
				displayName: 'Fail Node When Gate Blocks',
				name: 'failOnGateBlock',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						operation: ['impactAnalysis'],
						riskGateThreshold: ['MEDIUM', 'HIGH', 'CRITICAL'],
					},
				},
				description:
					'Whether to throw an execution error when risk_level meets or exceeds Risk Gate Threshold (useful for hard CI/CD pipeline stops)',
			},

			// ------------------------------------------------------------------
			// 3. Query Execution Flows
			// ------------------------------------------------------------------
			{
				displayName: 'Search Query',
				name: 'query',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'jwt authentication token refresh flow',
				displayOptions: {
					show: {
						operation: ['queryExecutionFlows'],
					},
				},
				description:
					'Natural-language concept, keyword, or symbol pattern to search across symbols, clusters, and execution flows',
			},
			{
				displayName: 'Max Results',
				name: 'limit',
				type: 'number',
				default: 10,
				typeOptions: {
					minValue: 1,
					maxValue: 100,
				},
				displayOptions: {
					show: {
						operation: ['queryExecutionFlows'],
					},
				},
				description: 'Maximum number of ranked hits and execution flows to return',
			},
			{
				displayName: 'Search Mode',
				name: 'searchMode',
				type: 'options',
				options: [
					{ name: 'Hybrid (BM25 + Vector Semantic)', value: 'hybrid' },
					{ name: 'Lexical (BM25 Exact/Token)', value: 'lexical' },
					{ name: 'Semantic (Vector Embedding)', value: 'semantic' },
				],
				default: 'hybrid',
				displayOptions: {
					show: {
						operation: ['queryExecutionFlows'],
					},
				},
				description: 'Ranking strategy used by vg-index',
			},
			{
				displayName: 'Include Source Snippets',
				name: 'includeSource',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						operation: ['queryExecutionFlows'],
					},
				},
				description: 'Whether to attach bounded source code snippets to matched symbols',
			},

			// ------------------------------------------------------------------
			// 4. Get Symbol Context
			// ------------------------------------------------------------------
			{
				displayName: 'Symbol',
				name: 'symbol',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'GraphController::getImpactAnalysis',
				displayOptions: {
					show: {
						operation: ['getSymbolContext'],
					},
				},
				description: 'Symbol name, qualified name, or ID to inspect',
			},
			{
				displayName: 'File Path Filter',
				name: 'filePath',
				type: 'string',
				default: '',
				placeholder: 'src/server/routes.rs',
				displayOptions: {
					show: {
						operation: ['getSymbolContext'],
					},
				},
				description: 'Optional relative file path to disambiguate identically named symbols',
			},
			{
				displayName: 'Include Source Snippet',
				name: 'contextIncludeSource',
				type: 'boolean',
				default: true,
				displayOptions: {
					show: {
						operation: ['getSymbolContext'],
					},
				},
				description: 'Whether to include the symbol implementation source snippet in the response',
			},

			// ------------------------------------------------------------------
			// 5. Detect Git Changes
			// ------------------------------------------------------------------
			{
				displayName: 'Change Input Mode',
				name: 'changeInputMode',
				type: 'options',
				options: [
					{
						name: 'Git Refs (Base & Head)',
						value: 'gitRefs',
						description: 'Compare two git refs (e.g. origin/main...HEAD) in the indexed repository',
					},
					{
						name: 'Explicit Changed Files List',
						value: 'changedFiles',
						description: 'Provide a list of modified file paths from a GitHub/GitLab webhook payload',
					},
					{
						name: 'Raw Unified Diff',
						value: 'unifiedDiff',
						description: 'Provide raw unified git diff text (extracts changed_files automatically)',
					},
				],
				default: 'gitRefs',
				displayOptions: {
					show: {
						operation: ['detectGitChanges'],
					},
				},
				description: 'How the code changes to evaluate are supplied',
			},
			{
				displayName: 'Base Git Ref',
				name: 'baseRef',
				type: 'string',
				default: 'origin/main',
				displayOptions: {
					show: {
						operation: ['detectGitChanges'],
						changeInputMode: ['gitRefs'],
					},
				},
				description: 'Base commit SHA or branch reference to compare from',
			},
			{
				displayName: 'Head Git Ref',
				name: 'headRef',
				type: 'string',
				default: 'HEAD',
				displayOptions: {
					show: {
						operation: ['detectGitChanges'],
						changeInputMode: ['gitRefs'],
					},
				},
				description: 'Head commit SHA or branch reference to compare to',
			},
			{
				displayName: 'Changed Files',
				name: 'changedFiles',
				type: 'string',
				default: '',
				placeholder: 'crates/vg-graph/src/impact.rs, crates/vg-server/src/routes.rs',
				displayOptions: {
					show: {
						operation: ['detectGitChanges'],
						changeInputMode: ['changedFiles'],
					},
				},
				description: 'Comma-separated, newline-separated, or JSON array of project-relative file paths',
			},
			{
				displayName: 'Unified Diff Text',
				name: 'diffText',
				type: 'string',
				typeOptions: {
					rows: 6,
				},
				default: '',
				placeholder: 'diff --git a/src/auth.rs b/src/auth.rs\n--- a/src/auth.rs\n+++ b/src/auth.rs',
				displayOptions: {
					show: {
						operation: ['detectGitChanges'],
						changeInputMode: ['unifiedDiff'],
					},
				},
				description: 'Raw unified git diff from a GitHub/GitLab Pull Request or commit patch',
			},
			{
				displayName: 'Max Blast-Radius Depth',
				name: 'changesMaxDepth',
				type: 'number',
				default: 3,
				typeOptions: {
					minValue: 1,
					maxValue: 10,
				},
				displayOptions: {
					show: {
						operation: ['detectGitChanges'],
					},
				},
				description: 'Maximum upstream traversal hops when computing change blast radius',
			},

			// ------------------------------------------------------------------
			// 6. Explain Failure Path
			// ------------------------------------------------------------------
			{
				displayName: 'Stacktrace',
				name: 'stacktrace',
				type: 'string',
				typeOptions: {
					rows: 8,
				},
				required: true,
				default: '',
				placeholder:
					'panicked at crates/vg-graph/src/impact.rs:88:14:\ncalled Option::unwrap() on a None value\n   0: vg_graph::impact::compute_impact\n   1: vg_server::routes::handle_impact',
				displayOptions: {
					show: {
						operation: ['explainFailurePath'],
					},
				},
				description:
					'Raw runtime stacktrace or panic backtrace (Java, TypeScript/Node, Python, Rust, Go, C#, Ruby, PHP, Kotlin, Swift)',
			},
			{
				displayName: 'Error Message',
				name: 'errorMessage',
				type: 'string',
				default: '',
				placeholder: 'NullPointerException / panicked on None unwrap during checkout',
				displayOptions: {
					show: {
						operation: ['explainFailurePath'],
					},
				},
				description: 'Optional top-level exception message or Sentry/Datadog alert title',
			},
			{
				displayName: 'Max Call-Graph Hops',
				name: 'maxHops',
				type: 'number',
				default: 4,
				typeOptions: {
					minValue: 1,
					maxValue: 10,
				},
				displayOptions: {
					show: {
						operation: ['explainFailurePath'],
					},
				},
				description: 'Maximum call-graph hops between resolved stack frames when reconstructing failure flows',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const creds = await getVibeGraphCredentials(this);

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;
				const explicitRepoId = this.getNodeParameter('repoId', i, '') as string;
				const repoId = resolveRepoId(explicitRepoId, creds);

				let responseData: IDataObject;

				if (operation === 'analyzeRepository') {
					const repoPath = (this.getNodeParameter('repoPath', i) as string).trim();
					if (!repoPath) {
						throw new NodeOperationError(this.getNode(), 'Repository Path cannot be empty', {
							itemIndex: i,
						});
					}
					const incremental = this.getNodeParameter('incremental', i, true) as boolean;
					const languages = this.getNodeParameter('languages', i, []) as string[];

					const body: IDataObject = {
						path: repoPath,
						incremental,
					};
					if (repoId) {
						body.repo_id = repoId;
					}
					if (Array.isArray(languages) && languages.length > 0) {
						body.languages = languages;
					}

					responseData = await vibeGraphApiRequest(this, 'POST', '/api/v1/analyze', body);
				} else if (operation === 'impactAnalysis') {
					const targetSymbol = (this.getNodeParameter('targetSymbol', i) as string).trim();
					if (!targetSymbol) {
						throw new NodeOperationError(this.getNode(), 'Target Symbol cannot be empty', {
							itemIndex: i,
						});
					}
					const direction = this.getNodeParameter('direction', i, 'upstream') as string;
					const maxDepth = this.getNodeParameter('maxDepth', i, 3) as number;
					const profile = this.getNodeParameter('profile', i, 'call_graph') as string;
					const minConfidence = this.getNodeParameter('minConfidence', i, 0.5) as number;
					const riskGateThreshold = this.getNodeParameter('riskGateThreshold', i, 'none') as string;

					const body: IDataObject = {
						target: targetSymbol,
						direction,
						max_depth: maxDepth,
						profile,
						min_confidence: minConfidence,
					};
					if (repoId) {
						body.repo_id = repoId;
					}

					responseData = await vibeGraphApiRequest(this, 'POST', '/api/v1/impact', body);
					const normalizedRisk = normalizeRiskLevel(responseData.risk_level);
					responseData.risk_level = normalizedRisk;

					if (riskGateThreshold !== 'none') {
						const threshold = riskGateThreshold as RiskLevel;
						const gateBlocked = meetsRiskThreshold(normalizedRisk, threshold);
						responseData.gate_threshold = threshold;
						responseData.gate_blocked = gateBlocked;

						const failOnGateBlock = this.getNodeParameter('failOnGateBlock', i, false) as boolean;
						if (gateBlocked && failOnGateBlock) {
							throw new NodeOperationError(
								this.getNode(),
								`VibeGraph Blast-Radius Gate blocked execution: symbol "${targetSymbol}" has risk_level=${normalizedRisk} (threshold=${threshold}, blast_radius_count=${String(responseData.blast_radius_count ?? 'unknown')})`,
								{ itemIndex: i },
							);
						}
					} else {
						responseData.gate_blocked = false;
					}
				} else if (operation === 'queryExecutionFlows') {
					const query = (this.getNodeParameter('query', i) as string).trim();
					if (!query) {
						throw new NodeOperationError(this.getNode(), 'Search Query cannot be empty', {
							itemIndex: i,
						});
					}
					const limit = this.getNodeParameter('limit', i, 10) as number;
					const searchMode = this.getNodeParameter('searchMode', i, 'hybrid') as string;
					const includeSource = this.getNodeParameter('includeSource', i, false) as boolean;

					const body: IDataObject = {
						query,
						limit,
						mode: searchMode,
						include_source: includeSource,
						include_flows: true,
					};
					if (repoId) {
						body.repo_id = repoId;
					}

					responseData = await vibeGraphApiRequest(this, 'POST', '/api/v1/query', body);
				} else if (operation === 'getSymbolContext') {
					const symbol = (this.getNodeParameter('symbol', i) as string).trim();
					if (!symbol) {
						throw new NodeOperationError(this.getNode(), 'Symbol cannot be empty', {
							itemIndex: i,
						});
					}
					const filePath = (this.getNodeParameter('filePath', i, '') as string).trim();
					const includeSource = this.getNodeParameter('contextIncludeSource', i, true) as boolean;

					const body: IDataObject = {
						symbol,
						include_source: includeSource,
					};
					if (repoId) {
						body.repo_id = repoId;
					}
					if (filePath) {
						body.file_path = filePath;
					}

					responseData = await vibeGraphApiRequest(this, 'POST', '/api/v1/context', body);
				} else if (operation === 'detectGitChanges') {
					const changeInputMode = this.getNodeParameter('changeInputMode', i, 'gitRefs') as string;
					const changesMaxDepth = this.getNodeParameter('changesMaxDepth', i, 3) as number;

					const body: IDataObject = {
						max_depth: changesMaxDepth,
					};
					if (repoId) {
						body.repo_id = repoId;
					}

					if (changeInputMode === 'gitRefs') {
						const baseRef = (this.getNodeParameter('baseRef', i, 'origin/main') as string).trim();
						const headRef = (this.getNodeParameter('headRef', i, 'HEAD') as string).trim();
						if (baseRef) {
							body.base_ref = baseRef;
						}
						if (headRef) {
							body.head_ref = headRef;
						}
					} else if (changeInputMode === 'changedFiles') {
						const rawChanged = this.getNodeParameter('changedFiles', i, '');
						const parsedFiles = parseStringList(rawChanged);
						if (parsedFiles.length === 0) {
							throw new NodeOperationError(
								this.getNode(),
								'Changed Files list cannot be empty when Change Input Mode is Explicit Changed Files List',
								{ itemIndex: i },
							);
						}
						body.changed_files = parsedFiles;
					} else if (changeInputMode === 'unifiedDiff') {
						const diffText = this.getNodeParameter('diffText', i, '') as string;
						if (!diffText.trim()) {
							throw new NodeOperationError(
								this.getNode(),
								'Unified Diff Text cannot be empty when Change Input Mode is Raw Unified Diff',
								{ itemIndex: i },
							);
						}
						const extractedFiles = extractChangedFilesFromUnifiedDiff(diffText);
						body.diff_text = diffText;
						body.changed_files = extractedFiles;
					}

					responseData = await vibeGraphApiRequest(this, 'POST', '/api/v1/changes', body);
					const nestedImpact = responseData.impact as IDataObject | undefined;
					if (nestedImpact && nestedImpact.risk_level) {
						nestedImpact.risk_level = normalizeRiskLevel(nestedImpact.risk_level);
						responseData.risk_level = nestedImpact.risk_level;
					} else if (responseData.risk_level) {
						responseData.risk_level = normalizeRiskLevel(responseData.risk_level);
					}
				} else if (operation === 'explainFailurePath') {
					const stacktrace = (this.getNodeParameter('stacktrace', i) as string).trim();
					if (!stacktrace) {
						throw new NodeOperationError(this.getNode(), 'Stacktrace cannot be empty', {
							itemIndex: i,
						});
					}
					const errorMessage = (this.getNodeParameter('errorMessage', i, '') as string).trim();
					const maxHops = this.getNodeParameter('maxHops', i, 4) as number;

					const body: IDataObject = {
						stacktrace,
						max_hops: maxHops,
					};
					if (repoId) {
						body.repo_id = repoId;
					}
					if (errorMessage) {
						body.error_message = errorMessage;
					}

					responseData = await vibeGraphExplainFailureWithFallback(this, body);
				} else {
					throw new NodeOperationError(this.getNode(), `Unsupported operation: ${operation}`, {
						itemIndex: i,
					});
				}

				returnData.push({
					json: {
						...responseData,
						_vibegraph_operation: operation,
					},
					pairedItem: { item: i },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: {
							error: error instanceof Error ? error.message : String(error),
						},
						pairedItem: { item: i },
					});
					continue;
				}
				throw error;
			}
		}

		return [returnData];
	}
}
