use crate::tokenizer::tokenize_code_and_text;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Pluggable vector embedding provider trait for hybrid lexical + semantic search.
pub trait EmbeddingProvider: Send + Sync {
    fn model_name(&self) -> &str;
    fn dimension(&self) -> usize;
    fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>>;

    fn embed_query(&self, query: &str) -> Result<Vec<f32>> {
        let mut batch = self.embed_batch(&[query.to_string()])?;
        batch
            .pop()
            .context("embedding provider returned empty batch for query")
    }
}

/// Ultra-fast, zero-external-daemon local deterministic embedding provider (#17 Local-First).
/// Combines signed FNV-1a feature hashing over code subtokens, character 3-grams (typo/morphology
/// resilience), and code-domain semantic concept clusters into an L2-normalized dense vector.
#[derive(Debug, Clone)]
pub struct FeatureHashEmbedder {
    dim: usize,
    name: String,
}

impl Default for FeatureHashEmbedder {
    fn default() -> Self {
        Self::new(256)
    }
}

impl FeatureHashEmbedder {
    pub fn new(dim: usize) -> Self {
        let dim = dim.clamp(32, 1024);
        Self {
            dim,
            name: format!("vibegraph-local-hash-{}d", dim),
        }
    }

    pub fn low_memory() -> Self {
        Self::new(64)
    }

    fn embed_one(&self, text: &str) -> Vec<f32> {
        let mut vec = vec![0.0f32; self.dim];
        let tokens = tokenize_code_and_text(text);

        for tok in &tokens {
            // 1. Direct token projection (weight 2.0)
            self.project_feature(&mut vec, tok.as_bytes(), 2.0);

            // 2. Semantic concept cluster projection (bridges vocabulary gaps like auth <-> login/jwt/token)
            if let Some(concept) = semantic_concept_bucket(tok) {
                self.project_feature(&mut vec, concept.as_bytes(), 1.6);
            }

            // 3. Character 3-grams for morphological & partial-identifier similarity
            let bytes = tok.as_bytes();
            if bytes.len() >= 3 {
                for win in bytes.windows(3) {
                    self.project_feature(&mut vec, win, 0.45);
                }
            }
        }

        l2_normalize(&mut vec);
        vec
    }

    fn project_feature(&self, vec: &mut [f32], bytes: &[u8], weight: f32) {
        let h = fnv1a_64(bytes);
        let idx = (h as usize) % self.dim;
        let sign = if (h >> 63) == 0 { 1.0 } else { -1.0 };
        vec[idx] += sign * weight;
    }
}

impl EmbeddingProvider for FeatureHashEmbedder {
    fn model_name(&self) -> &str {
        &self.name
    }

    fn dimension(&self) -> usize {
        self.dim
    }

    fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        Ok(texts.iter().map(|t| self.embed_one(t)).collect())
    }
}

/// Pluggable OpenAI / Ollama / vLLM compatible HTTP `/v1/embeddings` provider.
#[derive(Clone)]
pub struct HttpEmbeddingProvider {
    endpoint_url: String,
    model: String,
    api_key: Option<String>,
    dim: usize,
    client: reqwest::blocking::Client,
}

#[derive(Serialize)]
struct OpenAiEmbedReq<'a> {
    model: &'a str,
    input: &'a [String],
}

#[derive(Deserialize)]
struct OpenAiEmbedResp {
    data: Vec<OpenAiEmbedItem>,
}

#[derive(Deserialize)]
struct OpenAiEmbedItem {
    embedding: Vec<f32>,
}

impl HttpEmbeddingProvider {
    pub fn new(
        endpoint_url: impl Into<String>,
        model: impl Into<String>,
        dim: usize,
        api_key: Option<String>,
    ) -> Result<Self> {
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .context("failed to build HTTP embedding client")?;
        Ok(Self {
            endpoint_url: endpoint_url.into(),
            model: model.into(),
            api_key,
            dim,
            client,
        })
    }
}

impl EmbeddingProvider for HttpEmbeddingProvider {
    fn model_name(&self) -> &str {
        &self.model
    }

    fn dimension(&self) -> usize {
        self.dim
    }

    fn embed_batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let mut req = self.client.post(&self.endpoint_url).json(&OpenAiEmbedReq {
            model: &self.model,
            input: texts,
        });
        if let Some(key) = &self.api_key {
            req = req.bearer_auth(key);
        }
        let resp: OpenAiEmbedResp = req
            .send()
            .context("HTTP embedding request failed")?
            .error_for_status()
            .context("HTTP embedding endpoint returned error status")?
            .json()
            .context("invalid JSON from HTTP embedding endpoint")?;

        Ok(resp
            .data
            .into_iter()
            .map(|mut item| {
                l2_normalize(&mut item.embedding);
                item.embedding
            })
            .collect())
    }
}

/// Contiguous flat float buffer for cache-friendly, low-RAM cosine similarity search.
#[derive(Clone, Serialize, Deserialize)]
pub struct DenseVectorIndex {
    dim: usize,
    model_name: String,
    flat_vectors: Vec<f32>, // length = num_docs * dim
}

impl std::fmt::Debug for DenseVectorIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DenseVectorIndex")
            .field("dim", &self.dim)
            .field("model_name", &self.model_name)
            .field("doc_count", &self.doc_count())
            .finish()
    }
}

impl DenseVectorIndex {
    pub fn empty(dim: usize, model_name: impl Into<String>) -> Self {
        Self {
            dim: dim.max(1),
            model_name: model_name.into(),
            flat_vectors: Vec::new(),
        }
    }

    pub fn build(provider: &Arc<dyn EmbeddingProvider>, texts: &[String]) -> Result<Self> {
        let dim = provider.dimension().max(1);
        if texts.is_empty() {
            return Ok(Self::empty(dim, provider.model_name()));
        }
        let vectors = provider.embed_batch(texts)?;
        let mut flat_vectors = Vec::with_capacity(texts.len() * dim);
        for mut v in vectors {
            v.resize(dim, 0.0);
            l2_normalize(&mut v);
            flat_vectors.extend_from_slice(&v);
        }
        Ok(Self {
            dim,
            model_name: provider.model_name().to_string(),
            flat_vectors,
        })
    }

    pub fn doc_count(&self) -> usize {
        if self.dim == 0 {
            0
        } else {
            self.flat_vectors.len() / self.dim
        }
    }

    pub fn memory_bytes(&self) -> usize {
        self.flat_vectors.len() * std::mem::size_of::<f32>()
    }

    pub fn search(&self, query_vec: &[f32], limit: usize) -> Vec<(usize, f32)> {
        let n = self.doc_count();
        if n == 0 || limit == 0 || query_vec.len() != self.dim {
            return Vec::new();
        }

        let mut q = query_vec.to_vec();
        l2_normalize(&mut q);

        let mut scored: Vec<(usize, f32)> = (0..n)
            .filter_map(|doc_idx| {
                let start = doc_idx * self.dim;
                let slice = &self.flat_vectors[start..start + self.dim];
                let sim = dot_product(&q, slice);
                if sim > 0.05 {
                    Some((doc_idx, sim))
                } else {
                    None
                }
            })
            .collect();

        scored.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });
        scored.truncate(limit);
        scored
    }
}

fn dot_product(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

pub fn l2_normalize(vec: &mut [f32]) {
    let norm_sq: f32 = vec.iter().map(|x| x * x).sum();
    if norm_sq > 1e-12 {
        let inv = 1.0 / norm_sq.sqrt();
        for x in vec.iter_mut() {
            *x *= inv;
        }
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn semantic_concept_bucket(token: &str) -> Option<&'static str> {
    match token {
        "auth" | "authenticate" | "authentication" | "login" | "signin" | "jwt" | "oauth"
        | "token" | "credential" | "credentials" | "session" | "password" | "permission"
        | "rbac" => Some("concept::security_auth"),
        "db" | "database" | "sql" | "postgres" | "sqlite" | "neo4j" | "query" | "repository"
        | "repo" | "dao" | "entity" | "schema" | "migration" | "transaction" => {
            Some("concept::persistence_db")
        }
        "http" | "rest" | "api" | "route" | "router" | "endpoint" | "controller" | "handler"
        | "request" | "response" | "webhook" | "sse" | "middleware" => Some("concept::http_api"),
        "error" | "err" | "exception" | "failure" | "panic" | "crash" | "fault" | "stacktrace"
        | "trace" | "retry" | "fallback" => Some("concept::error_handling"),
        "test" | "spec" | "assert" | "mock" | "fixture" | "verify" | "benchmark" => {
            Some("concept::testing")
        }
        "cache" | "snapshot" | "index" | "search" | "bm25" | "vector" | "embed" | "embedding"
        | "rank" => Some("concept::indexing_search"),
        "graph" | "node" | "edge" | "vertex" | "cluster" | "community" | "flow" | "process"
        | "impact" | "blast" => Some("concept::graph_topology"),
        _ => None,
    }
}
