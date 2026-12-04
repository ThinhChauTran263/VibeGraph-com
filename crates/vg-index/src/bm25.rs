use crate::tokenizer::{tokenize_code_and_text, unique_query_terms};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const BM25_K1: f32 = 1.2;
const BM25_B: f32 = 0.75;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Bm25Index {
    doc_lengths: Vec<u32>,
    doc_exact_names: Vec<String>,
    avg_doc_len: f32,
    postings: HashMap<String, Vec<(u32, u32)>>, // term -> [(doc_idx, weighted_tf)]
}

impl Bm25Index {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn build(docs: &[(String, Vec<(String, u32)>)]) -> Self {
        let mut doc_lengths = Vec::with_capacity(docs.len());
        let mut doc_exact_names = Vec::with_capacity(docs.len());
        let mut postings: HashMap<String, Vec<(u32, u32)>> = HashMap::new();
        let mut total_len: u64 = 0;

        for (doc_idx, (exact_name, weighted_fields)) in docs.iter().enumerate() {
            doc_exact_names.push(exact_name.to_ascii_lowercase());
            let mut tf_map: HashMap<String, u32> = HashMap::new();
            let mut doc_len: u32 = 0;

            for (field_text, weight) in weighted_fields {
                let w = (*weight).max(1);
                for tok in tokenize_code_and_text(field_text) {
                    *tf_map.entry(tok).or_insert(0) += w;
                    doc_len = doc_len.saturating_add(w);
                }
            }

            let doc_len = doc_len.max(1);
            doc_lengths.push(doc_len);
            total_len += doc_len as u64;

            for (term, tf) in tf_map {
                postings.entry(term).or_default().push((doc_idx as u32, tf));
            }
        }

        let avg_doc_len = if docs.is_empty() {
            1.0
        } else {
            (total_len as f32 / docs.len() as f32).max(1.0)
        };

        Self {
            doc_lengths,
            doc_exact_names,
            avg_doc_len,
            postings,
        }
    }

    pub fn doc_count(&self) -> usize {
        self.doc_lengths.len()
    }

    pub fn vocab_size(&self) -> usize {
        self.postings.len()
    }

    /// Ranked Okapi BM25F search with squared term coverage boost + exact/prefix identifier boost.
    pub fn search(&self, query: &str, limit: usize) -> Vec<(usize, f32)> {
        let n_docs = self.doc_lengths.len();
        if n_docs == 0 || limit == 0 {
            return Vec::new();
        }

        let q_terms = unique_query_terms(query);
        if q_terms.is_empty() {
            return Vec::new();
        }

        let q_raw_lower = query.trim().to_ascii_lowercase();
        let mut scores: HashMap<u32, (f32, usize)> = HashMap::new(); // doc_idx -> (score, matched_terms)
        let n_f32 = n_docs as f32;

        for term in &q_terms {
            if let Some(plist) = self.postings.get(term) {
                let df = plist.len() as f32;
                let idf = (1.0 + (n_f32 - df + 0.5) / (df + 0.5)).ln();
                for &(doc_idx, tf_u32) in plist {
                    let tf = tf_u32 as f32;
                    let dl = self.doc_lengths[doc_idx as usize] as f32;
                    let denom = tf + BM25_K1 * (1.0 - BM25_B + BM25_B * (dl / self.avg_doc_len));
                    let term_score = idf * ((tf * (BM25_K1 + 1.0)) / denom);
                    let entry = scores.entry(doc_idx).or_insert((0.0, 0));
                    entry.0 += term_score;
                    entry.1 += 1;
                }
            } else if term.len() >= 3 {
                // Prefix fallback on vocabulary terms for partial symbol lookups (`authServ` -> `authservice`)
                for (vocab_term, plist) in &self.postings {
                    if vocab_term.starts_with(term) {
                        let df = plist.len() as f32;
                        let idf = 0.65 * (1.0 + (n_f32 - df + 0.5) / (df + 0.5)).ln();
                        for &(doc_idx, tf_u32) in plist {
                            let tf = tf_u32 as f32;
                            let dl = self.doc_lengths[doc_idx as usize] as f32;
                            let denom =
                                tf + BM25_K1 * (1.0 - BM25_B + BM25_B * (dl / self.avg_doc_len));
                            let entry = scores.entry(doc_idx).or_insert((0.0, 0));
                            entry.0 += idf * ((tf * (BM25_K1 + 1.0)) / denom);
                            entry.1 += 1;
                        }
                    }
                }
            }
        }

        let n_q = q_terms.len().max(1) as f32;
        let mut ranked: Vec<(usize, f32)> = scores
            .into_iter()
            .map(|(doc_idx, (base_score, matched))| {
                let idx = doc_idx as usize;
                let coverage = (matched.min(q_terms.len()) as f32) / n_q;
                let coverage_mult = 0.5 + 0.5 * coverage * coverage;
                let exact_name = &self.doc_exact_names[idx];
                let exact_boost = if *exact_name == q_raw_lower {
                    8.0
                } else if exact_name.starts_with(&q_raw_lower) && q_raw_lower.len() >= 3 {
                    3.0
                } else if exact_name.contains(&q_raw_lower) && q_raw_lower.len() >= 3 {
                    1.5
                } else {
                    0.0
                };
                (idx, base_score * coverage_mult + exact_boost)
            })
            .collect();

        ranked.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });
        ranked.truncate(limit);
        ranked
    }
}
