use std::mem::{align_of, size_of};
use vg_core::{LanguageId, RelationKind, SymbolKind};

/// 8-byte file header magic (`VGSNAP01`).
pub const MAGIC: [u8; 8] = *b"VGSNAP01";

/// 8-byte commit footer magic (`VGSNPCMT`).
pub const FOOTER_MAGIC: [u8; 8] = *b"VGSNPCMT";

/// Current wire format version.
pub const FORMAT_VERSION: u32 = 1;

/// Endianness canary (`0x0102_0304`).
pub const ENDIAN_TAG: u32 = 0x0102_0304;

/// Commit completion sentinel (`"VGSNAPOK"`).
pub const COMMIT_TAG: u64 = 0x5647_534E_4150_4F4B;

/// Fixed 4 KiB header page so section payloads align cleanly with OS pages.
pub const HEADER_SIZE: usize = 4096;

/// Fixed 48-byte commit footer at EOF.
pub const FOOTER_SIZE: usize = 48;

/// Maximum number of typed sections in a `.vgsnap` file.
pub const MAX_SECTIONS: usize = 16;

/// Sentinel string ID indicating `Option::None`.
pub const NONE_SID: u32 = u32::MAX;

/// Sentinel line number indicating `Option::None`.
pub const NONE_LINE: u32 = u32::MAX;

/// Bit flag on `PodNodeRecord::flags` marking `SymbolNode::is_exported`.
pub const NODE_FLAG_EXPORTED: u16 = 1 << 0;

/// Minimum hub degree floor (matching `graphity` `snap-core` `encode::hub_threshold`).
pub const HUB_DEGREE_FLOOR: u32 = 50;

#[inline]
pub const fn align_up_8(len: usize) -> usize {
    (len + 7) & !7
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u32)]
pub enum SectionKind {
    StringPool = 1,
    StringLowerPool = 2,
    Nodes = 3,
    SortedIdPerm = 4,
    OutCsr = 5,
    InCsr = 6,
    PostingIndex = 7,
    MetadataKv = 8,
}

impl SectionKind {
    pub fn from_u32(raw: u32) -> Option<Self> {
        match raw {
            1 => Some(Self::StringPool),
            2 => Some(Self::StringLowerPool),
            3 => Some(Self::Nodes),
            4 => Some(Self::SortedIdPerm),
            5 => Some(Self::OutCsr),
            6 => Some(Self::InCsr),
            7 => Some(Self::PostingIndex),
            8 => Some(Self::MetadataKv),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
#[repr(C)]
pub struct SectionEntry {
    pub kind: u32,
    pub flags: u32,
    pub offset: u64,
    pub byte_len: u64,
    pub fnv1a64: u64,
}

impl SectionEntry {
    pub const ZERO: Self = Self {
        kind: 0,
        flags: 0,
        offset: 0,
        byte_len: 0,
        fnv1a64: 0,
    };
}

/// 4 KiB header page at file offset 0.
#[derive(Clone, Copy)]
#[repr(C)]
pub struct SnapHeader {
    pub magic: [u8; 8],
    pub format_version: u32,
    pub endian_tag: u32,
    pub flags: u32,
    pub section_count: u32,
    pub node_count: u64,
    pub edge_count: u64,
    pub string_count: u64,
    pub generation: u64,
    pub created_unix_ms: u64,
    pub hub_degree_threshold: u32,
    pub repo_id_sid: u32,
    pub sections: [SectionEntry; MAX_SECTIONS],
    pub _reserved: [u8; HEADER_SIZE - 584],
}

impl SnapHeader {
    pub fn zeroed() -> Self {
        Self {
            magic: [0u8; 8],
            format_version: 0,
            endian_tag: 0,
            flags: 0,
            section_count: 0,
            node_count: 0,
            edge_count: 0,
            string_count: 0,
            generation: 0,
            created_unix_ms: 0,
            hub_degree_threshold: 0,
            repo_id_sid: 0,
            sections: [SectionEntry::ZERO; MAX_SECTIONS],
            _reserved: [0u8; HEADER_SIZE - 584],
        }
    }
}

/// 48-byte crash-safe commit footer appended after all 8B-aligned sections.
#[derive(Debug, Clone, Copy)]
#[repr(C)]
pub struct SnapFooter {
    pub footer_magic: [u8; 8],
    pub total_file_len: u64,
    pub header_fnv1a64: u64,
    pub payload_crc64: u64,
    pub generation: u64,
    pub commit_tag: u64,
}

/// 64-byte cache-line-sized POD symbol node record.
#[derive(Debug, Clone, Copy)]
#[repr(C)]
pub struct PodNodeRecord {
    pub id_sid: u32,
    pub name_sid: u32,
    pub qualified_name_sid: u32,
    pub file_path_sid: u32,
    pub signature_sid: u32,
    pub doc_comment_sid: u32,
    pub visibility_sid: u32,
    pub cluster_id_sid: u32,
    pub start_line: u32,
    pub end_line: u32,
    pub meta_offset: u32,
    pub meta_len: u32,
    pub out_degree: u32,
    pub in_degree: u32,
    pub kind: u8,
    pub language: u8,
    pub flags: u16,
    pub _pad: u32,
}

/// 8-byte POD metadata `(key_sid, val_sid)` entry.
#[derive(Debug, Clone, Copy)]
#[repr(C)]
pub struct PodKvPair {
    pub key_sid: u32,
    pub val_sid: u32,
}

/// 20-byte POD CSR adjacency edge record.
#[derive(Debug, Clone, Copy)]
#[repr(C)]
pub struct PodCsrEdge {
    pub peer_node: u32,
    pub confidence_bits: u32,
    pub line: u32,
    pub call_site_sid: u32,
    pub kind: u8,
    pub _reserved: [u8; 3],
}

const _: () = {
    assert!(size_of::<SectionEntry>() == 32);
    assert!(size_of::<SnapHeader>() == HEADER_SIZE);
    assert!(align_of::<SnapHeader>() == 8);
    assert!(size_of::<SnapFooter>() == FOOTER_SIZE);
    assert!(align_of::<SnapFooter>() == 8);
    assert!(size_of::<PodNodeRecord>() == 64);
    assert!(align_of::<PodNodeRecord>() == 4);
    assert!(size_of::<PodKvPair>() == 8);
    assert!(align_of::<PodKvPair>() == 4);
    assert!(size_of::<PodCsrEdge>() == 20);
    assert!(align_of::<PodCsrEdge>() == 4);
};

/// Marker trait for plain-old-data types with no uninitialized padding bytes or invalid bit patterns.
///
/// # Safety
/// Implementors must be `#[repr(C)]` (or primitive integers), contain no pointers/references/bools/enums,
/// and explicitly zero any reserved padding fields on construction.
pub unsafe trait Pod: Copy + Send + Sync + 'static {}

unsafe impl Pod for u8 {}
unsafe impl Pod for u32 {}
unsafe impl Pod for u64 {}
unsafe impl Pod for SectionEntry {}
unsafe impl Pod for SnapHeader {}
unsafe impl Pod for SnapFooter {}
unsafe impl Pod for PodNodeRecord {}
unsafe impl Pod for PodKvPair {}
unsafe impl Pod for PodCsrEdge {}

#[inline]
pub fn pod_as_bytes<T: Pod>(val: &T) -> &[u8] {
    // SAFETY: `T: Pod` guarantees initialized contiguous bytes of `size_of::<T>()`.
    unsafe { std::slice::from_raw_parts((val as *const T).cast::<u8>(), size_of::<T>()) }
}

#[inline]
pub fn pod_slice_as_bytes<T: Pod>(slice: &[T]) -> &[u8] {
    let byte_len = slice.len().checked_mul(size_of::<T>()).expect("POD byte_len overflow");
    // SAFETY: `T: Pod` guarantees contiguous layout with no uninitialized bytes.
    unsafe { std::slice::from_raw_parts(slice.as_ptr().cast::<u8>(), byte_len) }
}

#[inline]
pub fn bytes_as_pod<T: Pod>(bytes: &[u8]) -> Option<&T> {
    if bytes.len() != size_of::<T>() {
        return None;
    }
    let ptr = bytes.as_ptr();
    if (ptr as usize) % align_of::<T>() != 0 {
        return None;
    }
    // SAFETY: Length and alignment verified; `T: Pod` accepts any bit pattern.
    Some(unsafe { &*ptr.cast::<T>() })
}

#[inline]
pub fn bytes_as_pod_slice<T: Pod>(bytes: &[u8]) -> Option<&[T]> {
    let elem = size_of::<T>();
    if elem == 0 || bytes.len() % elem != 0 {
        return None;
    }
    let count = bytes.len() / elem;
    if count == 0 {
        return Some(&[]);
    }
    let ptr = bytes.as_ptr();
    if (ptr as usize) % align_of::<T>() != 0 {
        return None;
    }
    // SAFETY: Byte length is an exact multiple of `size_of::<T>()`, pointer is aligned, and `T: Pod`.
    Some(unsafe { std::slice::from_raw_parts(ptr.cast::<T>(), count) })
}

/// 64-bit FNV-1a checksum (`0xcbf29ce484222325` offset basis, `0x100000001b3` prime).
#[inline]
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

const CRC64_ECMA_POLY: u64 = 0x42F0_E1EB_A9EA_3693;

const fn build_crc64_table() -> [u64; 256] {
    let mut table = [0u64; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = (i as u64) << 56;
        let mut bit = 0;
        while bit < 8 {
            if (crc & (1u64 << 63)) != 0 {
                crc = (crc << 1) ^ CRC64_ECMA_POLY;
            } else {
                crc <<= 1;
            }
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
}

const CRC64_TABLE: [u64; 256] = build_crc64_table();

/// Streaming ECMA-182 64-bit CRC calculator for snapshot payload integrity.
#[derive(Debug, Clone, Copy, Default)]
pub struct Crc64Hasher {
    state: u64,
}

impl Crc64Hasher {
    #[inline]
    pub fn new() -> Self {
        Self { state: 0 }
    }

    #[inline]
    pub fn update(&mut self, bytes: &[u8]) {
        let mut crc = self.state;
        for &b in bytes {
            let idx = (((crc >> 56) as u8) ^ b) as usize;
            crc = CRC64_TABLE[idx] ^ (crc << 8);
        }
        self.state = crc;
    }

    #[inline]
    pub fn finish(self) -> u64 {
        self.state
    }
}

#[inline]
pub fn crc64_ecma(bytes: &[u8]) -> u64 {
    let mut h = Crc64Hasher::new();
    h.update(bytes);
    h.finish()
}

#[inline]
pub fn encode_language(lang: LanguageId) -> u8 {
    match lang {
        LanguageId::Java => 0,
        LanguageId::TypeScript => 1,
        LanguageId::JavaScript => 2,
        LanguageId::Python => 3,
        LanguageId::Rust => 4,
        LanguageId::Go => 5,
        LanguageId::C => 6,
        LanguageId::Cpp => 7,
        LanguageId::CSharp => 8,
        LanguageId::Php => 9,
        LanguageId::Ruby => 10,
        LanguageId::Kotlin => 11,
        LanguageId::Swift => 12,
        LanguageId::Unknown => 13,
        LanguageId::Dart => 14,
        LanguageId::Zig => 15,
        LanguageId::ObjectiveC => 16,
        LanguageId::Cobol => 17,
        LanguageId::Vue => 18,
        LanguageId::Jupyter => 19,
        LanguageId::Scala => 20,
        LanguageId::Elixir => 21,
        LanguageId::Lua => 22,
        LanguageId::Sql => 23,
        LanguageId::Bash => 24,
        LanguageId::Hcl => 25,
        LanguageId::Solidity => 26,
        LanguageId::Haskell => 27,
        LanguageId::OCaml => 28,
        LanguageId::R => 29,
        LanguageId::Julia => 30,
        LanguageId::Groovy => 31,
        LanguageId::Yaml => 32,
        LanguageId::Toml => 33,
        LanguageId::Json => 34,
        LanguageId::Html => 35,
        LanguageId::Css => 36,
        LanguageId::Markdown => 37,
        LanguageId::Dockerfile => 38,
        LanguageId::Bsl => 39,
        LanguageId::PowerShell => 40,
        LanguageId::Erlang => 41,
        LanguageId::Fortran => 42,
        LanguageId::Pascal => 43,
        LanguageId::Verilog => 44,
        LanguageId::CommonLisp => 45,
        LanguageId::Svelte => 46,
        LanguageId::Nix => 47,
        LanguageId::Make => 48,
        LanguageId::CMake => 49,
        LanguageId::Perl => 50,
        LanguageId::VbNet => 51,
        LanguageId::Apex => 52,
        LanguageId::Razor => 53,
        LanguageId::Blade => 54,
        LanguageId::Sln => 55,
        LanguageId::Robot => 56,
        LanguageId::Dm => 57,
    }
}

#[inline]
pub fn decode_language(code: u8) -> LanguageId {
    match code {
        0 => LanguageId::Java,
        1 => LanguageId::TypeScript,
        2 => LanguageId::JavaScript,
        3 => LanguageId::Python,
        4 => LanguageId::Rust,
        5 => LanguageId::Go,
        6 => LanguageId::C,
        7 => LanguageId::Cpp,
        8 => LanguageId::CSharp,
        9 => LanguageId::Php,
        10 => LanguageId::Ruby,
        11 => LanguageId::Kotlin,
        12 => LanguageId::Swift,
        14 => LanguageId::Dart,
        15 => LanguageId::Zig,
        16 => LanguageId::ObjectiveC,
        17 => LanguageId::Cobol,
        18 => LanguageId::Vue,
        19 => LanguageId::Jupyter,
        20 => LanguageId::Scala,
        21 => LanguageId::Elixir,
        22 => LanguageId::Lua,
        23 => LanguageId::Sql,
        24 => LanguageId::Bash,
        25 => LanguageId::Hcl,
        26 => LanguageId::Solidity,
        27 => LanguageId::Haskell,
        28 => LanguageId::OCaml,
        29 => LanguageId::R,
        30 => LanguageId::Julia,
        31 => LanguageId::Groovy,
        32 => LanguageId::Yaml,
        33 => LanguageId::Toml,
        34 => LanguageId::Json,
        35 => LanguageId::Html,
        36 => LanguageId::Css,
        37 => LanguageId::Markdown,
        38 => LanguageId::Dockerfile,
        39 => LanguageId::Bsl,
        40 => LanguageId::PowerShell,
        41 => LanguageId::Erlang,
        42 => LanguageId::Fortran,
        43 => LanguageId::Pascal,
        44 => LanguageId::Verilog,
        45 => LanguageId::CommonLisp,
        46 => LanguageId::Svelte,
        47 => LanguageId::Nix,
        48 => LanguageId::Make,
        49 => LanguageId::CMake,
        50 => LanguageId::Perl,
        51 => LanguageId::VbNet,
        52 => LanguageId::Apex,
        53 => LanguageId::Razor,
        54 => LanguageId::Blade,
        55 => LanguageId::Sln,
        56 => LanguageId::Robot,
        57 => LanguageId::Dm,
        _ => LanguageId::Unknown,
    }
}

#[inline]
pub fn encode_symbol_kind(kind: SymbolKind) -> u8 {
    match kind {
        SymbolKind::File => 0,
        SymbolKind::Module => 1,
        SymbolKind::Namespace => 2,
        SymbolKind::Package => 3,
        SymbolKind::Class => 4,
        SymbolKind::Interface => 5,
        SymbolKind::Struct => 6,
        SymbolKind::Enum => 7,
        SymbolKind::Trait => 8,
        SymbolKind::Method => 9,
        SymbolKind::Function => 10,
        SymbolKind::Constructor => 11,
        SymbolKind::Field => 12,
        SymbolKind::Property => 13,
        SymbolKind::Constant => 14,
        SymbolKind::Variable => 15,
        SymbolKind::Route => 16,
        SymbolKind::Annotation => 17,
    }
}

#[inline]
pub fn decode_symbol_kind(code: u8) -> SymbolKind {
    match code {
        0 => SymbolKind::File,
        1 => SymbolKind::Module,
        2 => SymbolKind::Namespace,
        3 => SymbolKind::Package,
        4 => SymbolKind::Class,
        5 => SymbolKind::Interface,
        6 => SymbolKind::Struct,
        7 => SymbolKind::Enum,
        8 => SymbolKind::Trait,
        9 => SymbolKind::Method,
        10 => SymbolKind::Function,
        11 => SymbolKind::Constructor,
        12 => SymbolKind::Field,
        13 => SymbolKind::Property,
        14 => SymbolKind::Constant,
        15 => SymbolKind::Variable,
        16 => SymbolKind::Route,
        17 => SymbolKind::Annotation,
        _ => SymbolKind::Variable,
    }
}

#[inline]
pub fn encode_relation_kind(kind: RelationKind) -> u8 {
    match kind {
        RelationKind::Defines => 0,
        RelationKind::Contains => 1,
        RelationKind::Calls => 2,
        RelationKind::Imports => 3,
        RelationKind::Extends => 4,
        RelationKind::Implements => 5,
        RelationKind::Overrides => 6,
        RelationKind::TypeOf => 7,
        RelationKind::Returns => 8,
        RelationKind::ParameterType => 9,
        RelationKind::Instantiates => 10,
        RelationKind::Injects => 11,
        RelationKind::HandlesRoute => 12,
        RelationKind::Reads => 13,
        RelationKind::Writes => 14,
        RelationKind::Throws => 15,
        RelationKind::Catches => 16,
        RelationKind::StepInFlow => 17,
    }
}

#[inline]
pub fn decode_relation_kind(code: u8) -> RelationKind {
    match code {
        0 => RelationKind::Defines,
        1 => RelationKind::Contains,
        2 => RelationKind::Calls,
        3 => RelationKind::Imports,
        4 => RelationKind::Extends,
        5 => RelationKind::Implements,
        6 => RelationKind::Overrides,
        7 => RelationKind::TypeOf,
        8 => RelationKind::Returns,
        9 => RelationKind::ParameterType,
        10 => RelationKind::Instantiates,
        11 => RelationKind::Injects,
        12 => RelationKind::HandlesRoute,
        13 => RelationKind::Reads,
        14 => RelationKind::Writes,
        15 => RelationKind::Throws,
        16 => RelationKind::Catches,
        17 => RelationKind::StepInFlow,
        _ => RelationKind::Calls,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_all_57_languages_and_unknown() {
        for &lang in LanguageId::ALL_SUPPORTED {
            let code = encode_language(lang);
            assert_eq!(decode_language(code), lang, "failed roundtrip for {lang:?}");
        }
        assert_eq!(decode_language(encode_language(LanguageId::Unknown)), LanguageId::Unknown);
    }
}
