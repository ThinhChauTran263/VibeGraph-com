use std::collections::HashSet;

/// Code-aware tokenizer that splits `camelCase`, `PascalCase`, `snake_case`, `kebab-case`,
/// paths (`src/auth/jwt_service.rs`), and docstrings while preserving exact compound tokens.
pub fn tokenize_code_and_text(input: &str) -> Vec<String> {
    if input.is_empty() {
        return Vec::new();
    }

    let mut tokens = Vec::new();

    for raw_seg in input.split(|c: char| !c.is_alphanumeric() && c != '_') {
        let seg = raw_seg.trim_matches('_');
        if seg.is_empty() {
            continue;
        }

        let full_lower = seg.to_ascii_lowercase();
        if full_lower.len() >= 2 && !is_stopword(&full_lower) {
            tokens.push(full_lower.clone());
        }

        // Split snake_case and camelCase/PascalCase sub-words
        for snake_part in seg.split('_') {
            if snake_part.is_empty() {
                continue;
            }
            let subwords = split_camel_case(snake_part);
            if subwords.len() > 1 {
                for sw in subwords {
                    if sw.len() >= 2 && !is_stopword(&sw) && sw != full_lower {
                        tokens.push(sw);
                    }
                }
            } else {
                let sw = snake_part.to_ascii_lowercase();
                if sw.len() >= 2 && !is_stopword(&sw) && sw != full_lower {
                    tokens.push(sw);
                }
            }
        }
    }

    tokens
}

pub fn split_camel_case(word: &str) -> Vec<String> {
    let chars: Vec<char> = word.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    let mut parts = Vec::new();
    let mut current = String::new();

    for i in 0..chars.len() {
        let ch = chars[i];
        if i > 0 {
            let prev = chars[i - 1];
            let next_is_lower = chars.get(i + 1).map(|c| c.is_lowercase()).unwrap_or(false);
            let boundary = (prev.is_lowercase() && ch.is_uppercase())
                || (prev.is_alphabetic() && ch.is_ascii_digit())
                || (prev.is_ascii_digit() && ch.is_alphabetic())
                || (prev.is_uppercase() && ch.is_uppercase() && next_is_lower);
            if boundary && !current.is_empty() {
                parts.push(current.to_ascii_lowercase());
                current.clear();
            }
        }
        current.push(ch);
    }

    if !current.is_empty() {
        parts.push(current.to_ascii_lowercase());
    }
    parts
}

pub fn unique_query_terms(query: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for tok in tokenize_code_and_text(query) {
        if seen.insert(tok.clone()) {
            out.push(tok);
        }
    }
    out
}

fn is_stopword(word: &str) -> bool {
    matches!(
        word,
        "the"
            | "and"
            | "for"
            | "with"
            | "that"
            | "this"
            | "from"
            | "into"
            | "are"
            | "was"
            | "were"
            | "will"
            | "can"
            | "not"
            | "but"
            | "all"
            | "any"
            | "how"
            | "what"
            | "when"
            | "where"
            | "which"
            | "who"
    )
}
