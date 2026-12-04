use crate::format::{align_up_8, bytes_as_pod_slice, pod_slice_as_bytes, NONE_SID};
use anyhow::{bail, Result};
use memchr::memmem;
use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};

/// Match tier produced by SIMD string-pool scans (modeled after `graphity` `snap-core`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchTier {
    Substring,
    Prefix,
    Exact,
}

impl MatchTier {
    #[inline]
    pub fn base_weight(self) -> f32 {
        match self {
            Self::Exact => 1000.0,
            Self::Prefix => 250.0,
            Self::Substring => 50.0,
        }
    }
}

/// Deduplicated NUL-framed string pool builder (`\0 s_0 \0 s_1 \0 ...`).
///
/// Mirrors every interned string `sid` into a parallel ASCII-lowercased pool so
/// case-insensitive `memchr::memmem` SIMD scans run in a single contiguous pass
/// over the mmap'd blob with zero allocations at query time.
pub struct StringPoolBuilder {
    index: FxHashMap<String, u32>,
    exact_offsets: Vec<u64>,
    exact_blob: Vec<u8>,
    lower_offsets: Vec<u64>,
    lower_blob: Vec<u8>,
}

impl Default for StringPoolBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl StringPoolBuilder {
    pub fn new() -> Self {
        let mut builder = Self {
            index: FxHashMap::default(),
            exact_offsets: Vec::with_capacity(1024),
            exact_blob: vec![0u8], // leading NUL sentinel at byte 0
            lower_offsets: Vec::with_capacity(1024),
            lower_blob: vec![0u8], // leading NUL sentinel at byte 0
        };
        // Reserve `sid == 0` for the empty string `""`.
        let zero = builder.intern("");
        debug_assert_eq!(zero, 0);
        builder
    }

    pub fn with_capacity(approx_strings: usize) -> Self {
        let mut builder = Self {
            index: FxHashMap::with_capacity_and_hasher(approx_strings, Default::default()),
            exact_offsets: Vec::with_capacity(approx_strings + 2),
            exact_blob: Vec::with_capacity(approx_strings * 24 + 16),
            lower_offsets: Vec::with_capacity(approx_strings + 2),
            lower_blob: Vec::with_capacity(approx_strings * 24 + 16),
        };
        builder.exact_blob.push(0);
        builder.lower_blob.push(0);
        let zero = builder.intern("");
        debug_assert_eq!(zero, 0);
        builder
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.exact_offsets.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.exact_offsets.is_empty()
    }

    pub fn intern(&mut self, value: &str) -> u32 {
        if let Some(&sid) = self.index.get(value) {
            return sid;
        }
        let sid = u32::try_from(self.exact_offsets.len()).expect("string pool exceeded u32::MAX entries");

        // Strip interior NULs defensively so `\0` strictly frames string boundaries.
        let clean_cow: std::borrow::Cow<'_, str> = if memchr::memchr(0, value.as_bytes()).is_some() {
            std::borrow::Cow::Owned(value.replace('\0', " "))
        } else {
            std::borrow::Cow::Borrowed(value)
        };

        let exact_start = self.exact_blob.len() as u64;
        self.exact_offsets.push(exact_start);
        self.exact_blob.extend_from_slice(clean_cow.as_bytes());
        self.exact_blob.push(0);

        let lower_start = self.lower_blob.len() as u64;
        self.lower_offsets.push(lower_start);
        for &b in clean_cow.as_bytes() {
            self.lower_blob.push(b.to_ascii_lowercase());
        }
        self.lower_blob.push(0);

        self.index.insert(value.to_owned(), sid);
        sid
    }

    #[inline]
    pub fn intern_opt(&mut self, value: Option<&str>) -> u32 {
        match value {
            Some(s) => self.intern(s),
            None => NONE_SID,
        }
    }

    /// Serializes `(exact_pool_bytes, lower_pool_bytes)` as 8-byte-aligned section payloads.
    pub fn finish(mut self) -> (Vec<u8>, Vec<u8>) {
        self.exact_offsets.push(self.exact_blob.len() as u64);
        self.lower_offsets.push(self.lower_blob.len() as u64);
        let count = (self.exact_offsets.len() - 1) as u64;
        (
            encode_pool_section(count, &self.exact_offsets, &self.exact_blob),
            encode_pool_section(count, &self.lower_offsets, &self.lower_blob),
        )
    }
}

fn encode_pool_section(count: u64, offsets: &[u64], blob: &[u8]) -> Vec<u8> {
    let header_and_offsets_bytes = (2 + offsets.len()) * 8;
    let total_unaligned = header_and_offsets_bytes + blob.len();
    let total_aligned = align_up_8(total_unaligned);
    let mut out = Vec::with_capacity(total_aligned);
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&(blob.len() as u64).to_le_bytes());
    out.extend_from_slice(pod_slice_as_bytes(offsets));
    out.extend_from_slice(blob);
    out.resize(total_aligned, 0);
    out
}

/// Zero-copy view over a serialized NUL-framed string pool section in `Mmap`.
#[derive(Clone, Copy)]
pub struct StringPoolView<'a> {
    count: usize,
    offsets: &'a [u64],
    blob: &'a [u8],
}

impl<'a> StringPoolView<'a> {
    /// Parses section framing in O(1) without paging interior string bytes.
    pub fn from_section_bytes(section: &'a [u8]) -> Result<Self> {
        if section.len() < 16 || (section.as_ptr() as usize) % 8 != 0 {
            bail!("StringPool section too small or unaligned ({} bytes)", section.len());
        }
        let count = u64::from_le_bytes(section[0..8].try_into().unwrap()) as usize;
        let blob_len = u64::from_le_bytes(section[8..16].try_into().unwrap()) as usize;
        let offsets_len = count
            .checked_add(1)
            .and_then(|n| n.checked_mul(8))
            .ok_or_else(|| anyhow::anyhow!("StringPool count overflow"))?;
        let blob_start = 16usize
            .checked_add(offsets_len)
            .ok_or_else(|| anyhow::anyhow!("StringPool offsets overflow"))?;
        let blob_end = blob_start
            .checked_add(blob_len)
            .ok_or_else(|| anyhow::anyhow!("StringPool blob overflow"))?;
        if blob_end > section.len() || blob_len == 0 {
            bail!(
                "StringPool section truncated: need {} bytes, have {}",
                blob_end,
                section.len()
            );
        }
        let offsets = bytes_as_pod_slice::<u64>(&section[16..blob_start])
            .ok_or_else(|| anyhow::anyhow!("Invalid StringPool offsets slice"))?;
        let blob = &section[blob_start..blob_end];
        Ok(Self { count, offsets, blob })
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.count
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    #[inline]
    pub fn get_bytes(&self, sid: u32) -> Option<&'a [u8]> {
        if sid == NONE_SID {
            return None;
        }
        let idx = sid as usize;
        if idx >= self.count {
            return None;
        }
        let start = self.offsets[idx] as usize;
        let next = self.offsets[idx + 1] as usize;
        if next == 0 || start >= next || next > self.blob.len() {
            return None;
        }
        let end = next - 1; // exclude trailing NUL byte
        Some(&self.blob[start..end])
    }

    #[inline]
    pub fn get_str(&self, sid: u32) -> Option<&'a str> {
        let bytes = self.get_bytes(sid)?;
        std::str::from_utf8(bytes).ok()
    }

    #[inline]
    pub fn get_str_or_empty(&self, sid: u32) -> &'a str {
        self.get_str(sid).unwrap_or("")
    }

    /// Single-pass SIMD `memchr::memmem` scan over the entire NUL-framed pool blob.
    ///
    /// Expects `needle_lower` to be non-empty and containing no NUL bytes.
    /// Invokes `on_hit(sid, MatchTier)` at most once per matching `sid` in ascending `sid` order.
    pub fn scan_simd(&self, needle_lower: &[u8], mut on_hit: impl FnMut(u32, MatchTier)) {
        if needle_lower.is_empty() || self.count == 0 || self.blob.len() <= 1 {
            return;
        }
        let finder = memmem::Finder::new(needle_lower);
        let mut cursor = 1usize; // skip leading sentinel NUL at byte 0
        while cursor < self.blob.len() {
            let Some(rel_pos) = finder.find(&self.blob[cursor..]) else {
                break;
            };
            let abs_pos = cursor + rel_pos;
            // `offsets[sid]` is the first byte of string `sid`; `offsets[sid + 1]` is the start of `sid + 1`
            // (immediately after `sid`'s trailing NUL at `offsets[sid + 1] - 1`).
            let upper = self.offsets.partition_point(|&off| (off as usize) <= abs_pos);
            if upper == 0 || upper > self.count {
                cursor = abs_pos + 1;
                continue;
            }
            let sid = upper - 1;
            let str_start = self.offsets[sid] as usize;
            let next_start = self.offsets[sid + 1] as usize;
            let str_end = next_start.saturating_sub(1);
            let hit_end = abs_pos + needle_lower.len();

            if hit_end <= str_end {
                let tier = if abs_pos == str_start && hit_end == str_end {
                    MatchTier::Exact
                } else if abs_pos == str_start {
                    MatchTier::Prefix
                } else {
                    MatchTier::Substring
                };
                on_hit(sid as u32, tier);
                // Jump directly past this string's trailing NUL so repeated occurrences inside the
                // same string never trigger duplicate callbacks or binary searches.
                cursor = next_start;
            } else {
                // Match straddled a NUL boundary (impossible when `needle_lower` has no `\0`,
                // guarded defensively).
                cursor = abs_pos + 1;
            }
        }
    }
}
