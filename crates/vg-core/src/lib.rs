//! `vg-core` — Canonical Code Property Graph (CPG), symbol, relationship,
//! blast-radius impact, functional cluster, and execution flow models for VibeGraph Next-Gen.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::path::Path;
use std::str::FromStr;

pub mod pdg;
pub use pdg::*;

/// Canonical programming language identifier across the multi-language parser and graph engine.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Default,
)]
#[serde(rename_all = "lowercase")]
pub enum LanguageId {
    Java,
    #[serde(alias = "ts", alias = "tsx", alias = "TypeScript")]
    TypeScript,
    #[serde(alias = "js", alias = "jsx", alias = "mjs", alias = "cjs", alias = "JavaScript")]
    JavaScript,
    #[serde(alias = "py", alias = "Python")]
    Python,
    #[serde(alias = "rs", alias = "Rust")]
    Rust,
    #[serde(alias = "golang", alias = "Go")]
    Go,
    #[serde(alias = "C")]
    C,
    #[serde(alias = "c++", alias = "cxx", alias = "hpp", alias = "Cpp", alias = "CPP")]
    Cpp,
    #[serde(alias = "cs", alias = "c#", alias = "c_sharp", alias = "c-sharp", alias = "CSharp")]
    CSharp,
    #[serde(alias = "PHP", alias = "Php")]
    Php,
    #[serde(alias = "rb", alias = "Ruby")]
    Ruby,
    #[serde(alias = "kt", alias = "kts", alias = "Kotlin")]
    Kotlin,
    #[serde(alias = "Swift")]
    Swift,
    #[serde(alias = "Dart")]
    Dart,
    #[serde(alias = "Zig")]
    Zig,
    #[serde(alias = "objc", alias = "objective-c", alias = "ObjectiveC")]
    ObjectiveC,
    #[serde(alias = "cbl", alias = "cob", alias = "Cobol")]
    Cobol,
    #[serde(alias = "Vue")]
    Vue,
    #[serde(alias = "ipynb", alias = "notebook", alias = "Jupyter")]
    Jupyter,
    #[serde(alias = "Scala")]
    Scala,
    #[serde(alias = "ex", alias = "exs", alias = "Elixir")]
    Elixir,
    #[serde(alias = "Lua")]
    Lua,
    #[serde(alias = "SQL", alias = "Sql")]
    Sql,
    #[serde(alias = "sh", alias = "shell", alias = "zsh", alias = "Bash")]
    Bash,
    #[serde(alias = "tf", alias = "terraform", alias = "Hcl")]
    Hcl,
    #[serde(alias = "sol", alias = "Solidity")]
    Solidity,
    #[serde(alias = "hs", alias = "Haskell")]
    Haskell,
    #[serde(alias = "ml", alias = "OCaml")]
    OCaml,
    #[serde(alias = "r")]
    R,
    #[serde(alias = "jl", alias = "Julia")]
    Julia,
    #[serde(alias = "gradle", alias = "Groovy")]
    Groovy,
    #[serde(alias = "yml", alias = "Yaml")]
    Yaml,
    #[serde(alias = "Toml")]
    Toml,
    #[serde(alias = "jsonc", alias = "Json")]
    Json,
    #[serde(alias = "htm", alias = "Html")]
    Html,
    #[serde(alias = "scss", alias = "less", alias = "Css")]
    Css,
    #[serde(alias = "md", alias = "mdx", alias = "Markdown")]
    Markdown,
    #[serde(alias = "docker", alias = "Dockerfile")]
    Dockerfile,
    #[serde(alias = "1c", alias = "onescript", alias = "Bsl")]
    Bsl,
    #[serde(alias = "ps1", alias = "pwsh", alias = "PowerShell")]
    PowerShell,
    #[serde(alias = "erl", alias = "Erlang")]
    Erlang,
    #[serde(alias = "f90", alias = "f95", alias = "Fortran")]
    Fortran,
    #[serde(alias = "pas", alias = "delphi", alias = "Pascal")]
    Pascal,
    #[serde(alias = "sv", alias = "systemverilog", alias = "Verilog")]
    Verilog,
    #[serde(alias = "lisp", alias = "common-lisp", alias = "cl", alias = "CommonLisp")]
    CommonLisp,
    #[serde(alias = "astro", alias = "Svelte")]
    Svelte,
    #[serde(alias = "Nix")]
    Nix,
    #[serde(alias = "makefile", alias = "mk", alias = "Make")]
    Make,
    #[serde(alias = "CMake")]
    CMake,
    #[serde(alias = "pl", alias = "pm", alias = "Perl")]
    Perl,
    #[serde(alias = "vb", alias = "vb.net", alias = "VbNet")]
    VbNet,
    #[serde(alias = "cls", alias = "trigger", alias = "Apex")]
    Apex,
    #[serde(alias = "cshtml", alias = "Razor")]
    Razor,
    #[serde(alias = "Blade")]
    Blade,
    #[serde(alias = "csproj", alias = "msbuild", alias = "Sln")]
    Sln,
    #[serde(alias = "Robot")]
    Robot,
    #[serde(alias = "byond", alias = "Dm")]
    Dm,
    #[default]
    #[serde(other)]
    Unknown,
}

/// Architectural category of a language in VibeGraph's polyglot engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LanguageFamily {
    TreeSitterCore,
    TreeSitterExtended,
    HybridSfcNotebook,
    StructuredConfigAndDocs,
    StructuredDomain,
}

impl LanguageId {
    /// All supported concrete programming/modeling/config languages (excluding `Unknown`).
    pub const ALL_SUPPORTED: &'static [LanguageId] = &[
        LanguageId::Java,
        LanguageId::TypeScript,
        LanguageId::JavaScript,
        LanguageId::Python,
        LanguageId::Rust,
        LanguageId::Go,
        LanguageId::C,
        LanguageId::Cpp,
        LanguageId::CSharp,
        LanguageId::Php,
        LanguageId::Ruby,
        LanguageId::Kotlin,
        LanguageId::Swift,
        LanguageId::Dart,
        LanguageId::Zig,
        LanguageId::ObjectiveC,
        LanguageId::Cobol,
        LanguageId::Vue,
        LanguageId::Jupyter,
        LanguageId::Scala,
        LanguageId::Elixir,
        LanguageId::Lua,
        LanguageId::Sql,
        LanguageId::Bash,
        LanguageId::Hcl,
        LanguageId::Solidity,
        LanguageId::Haskell,
        LanguageId::OCaml,
        LanguageId::R,
        LanguageId::Julia,
        LanguageId::Groovy,
        LanguageId::Yaml,
        LanguageId::Toml,
        LanguageId::Json,
        LanguageId::Html,
        LanguageId::Css,
        LanguageId::Markdown,
        LanguageId::Dockerfile,
        LanguageId::Bsl,
        LanguageId::PowerShell,
        LanguageId::Erlang,
        LanguageId::Fortran,
        LanguageId::Pascal,
        LanguageId::Verilog,
        LanguageId::CommonLisp,
        LanguageId::Svelte,
        LanguageId::Nix,
        LanguageId::Make,
        LanguageId::CMake,
        LanguageId::Perl,
        LanguageId::VbNet,
        LanguageId::Apex,
        LanguageId::Razor,
        LanguageId::Blade,
        LanguageId::Sln,
        LanguageId::Robot,
        LanguageId::Dm,
    ];

    /// Detect `LanguageId` from a file path extension or well-known build/script filename.
    /// Returns `None` for unrecognized or binary files so directory scanners skip them cleanly.
    pub fn from_path(path: &Path) -> Option<Self> {
        if let Some(file_name) = path.file_name().and_then(|n| n.to_str()) {
            let lower_name = file_name.to_ascii_lowercase();
            // Blade templates must be checked BEFORE generic `.php`
            if lower_name.ends_with(".blade.php") {
                return Some(LanguageId::Blade);
            }
            if lower_name == "dockerfile" || lower_name.starts_with("dockerfile.") {
                return Some(LanguageId::Dockerfile);
            }
            if matches!(lower_name.as_str(), "makefile" | "gnumakefile") {
                return Some(LanguageId::Make);
            }
            if lower_name == "cmakelists.txt" {
                return Some(LanguageId::CMake);
            }
            if matches!(lower_name.as_str(), "rakefile" | "gemfile" | "guardfile" | "podfile") {
                return Some(LanguageId::Ruby);
            }
            if matches!(lower_name.as_str(), "build.sbt") {
                return Some(LanguageId::Scala);
            }
        }

        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "java" => Some(LanguageId::Java),
            "ts" | "tsx" | "mts" | "cts" | "ets" => Some(LanguageId::TypeScript),
            "js" | "jsx" | "mjs" | "cjs" | "ejs" => Some(LanguageId::JavaScript),
            "py" | "pyi" | "pyw" | "ipy" => Some(LanguageId::Python),
            "rs" => Some(LanguageId::Rust),
            "go" => Some(LanguageId::Go),
            "c" | "h" => Some(LanguageId::C),
            "cpp" | "cc" | "cxx" | "c++" | "hpp" | "hh" | "hxx" | "h++" | "ipp" | "inl" | "cu"
            | "cuh" | "metal" => Some(LanguageId::Cpp),
            "cs" | "csx" => Some(LanguageId::CSharp),
            "php" | "phtml" => Some(LanguageId::Php),
            "rb" | "rake" | "gemspec" => Some(LanguageId::Ruby),
            "kt" | "kts" => Some(LanguageId::Kotlin),
            "swift" => Some(LanguageId::Swift),
            "dart" => Some(LanguageId::Dart),
            "zig" | "zon" => Some(LanguageId::Zig),
            "m" | "mm" => Some(LanguageId::ObjectiveC),
            "cbl" | "cob" | "cobol" | "cpy" | "jcl" => Some(LanguageId::Cobol),
            "vue" => Some(LanguageId::Vue),
            "ipynb" => Some(LanguageId::Jupyter),
            "scala" | "sc" | "sbt" => Some(LanguageId::Scala),
            "ex" | "exs" => Some(LanguageId::Elixir),
            "lua" | "luau" | "toc" => Some(LanguageId::Lua),
            "sql" | "ddl" | "dml" => Some(LanguageId::Sql),
            "sh" | "bash" | "zsh" | "ksh" => Some(LanguageId::Bash),
            "tf" | "tfvars" | "hcl" => Some(LanguageId::Hcl),
            "sol" => Some(LanguageId::Solidity),
            "hs" | "lhs" => Some(LanguageId::Haskell),
            "ml" | "mli" => Some(LanguageId::OCaml),
            "r" | "rmd" => Some(LanguageId::R),
            "jl" => Some(LanguageId::Julia),
            "groovy" | "gradle" | "gvy" => Some(LanguageId::Groovy),
            "yaml" | "yml" => Some(LanguageId::Yaml),
            "toml" => Some(LanguageId::Toml),
            "json" | "jsonc" | "json5" => Some(LanguageId::Json),
            "html" | "htm" | "j2" | "jinja" | "jinja2" => Some(LanguageId::Html),
            "css" | "scss" | "less" => Some(LanguageId::Css),
            "md" | "mdx" | "qmd" | "rst" => Some(LanguageId::Markdown),
            "dockerfile" => Some(LanguageId::Dockerfile),
            "bsl" | "os" | "osl" | "mdo" | "rights" | "form" | "dcs" | "oform" | "cmi" => {
                Some(LanguageId::Bsl)
            }
            "ps1" | "psm1" | "psd1" => Some(LanguageId::PowerShell),
            "erl" | "hrl" | "escript" => Some(LanguageId::Erlang),
            "f" | "f90" | "f95" | "f03" | "f08" | "for" => Some(LanguageId::Fortran),
            "pas" | "pp" | "dpr" | "dpk" | "lpr" | "dfm" | "lfm" | "inc" | "lpk" => Some(LanguageId::Pascal),
            "v" | "sv" | "svh" | "vh" => Some(LanguageId::Verilog),
            "lisp" | "cl" | "lsp" | "asd" => Some(LanguageId::CommonLisp),
            "svelte" | "astro" => Some(LanguageId::Svelte),
            "nix" => Some(LanguageId::Nix),
            "mk" | "mak" => Some(LanguageId::Make),
            "cmake" => Some(LanguageId::CMake),
            "pl" | "pm" | "t" => Some(LanguageId::Perl),
            "vb" | "vbs" => Some(LanguageId::VbNet),
            "cls" | "trigger" => Some(LanguageId::Apex),
            "razor" | "cshtml" => Some(LanguageId::Razor),
            "sln" | "slnx" | "csproj" | "fsproj" | "vbproj" | "xaml" => Some(LanguageId::Sln),
            "robot" | "resource" => Some(LanguageId::Robot),
            "dm" | "dme" | "dmi" | "dmm" | "dmf" => Some(LanguageId::Dm),
            _ => None,
        }
    }

    /// Parse a loose language name or extension alias, returning `LanguageId::Unknown` if unrecognized.
    pub fn from_name(name: &str) -> Self {
        Self::from_str(name).unwrap_or(LanguageId::Unknown)
    }

    /// Canonical lowercase wire string matching serde serialization.
    pub const fn as_str(&self) -> &'static str {
        match self {
            LanguageId::Java => "java",
            LanguageId::TypeScript => "typescript",
            LanguageId::JavaScript => "javascript",
            LanguageId::Python => "python",
            LanguageId::Rust => "rust",
            LanguageId::Go => "go",
            LanguageId::C => "c",
            LanguageId::Cpp => "cpp",
            LanguageId::CSharp => "csharp",
            LanguageId::Php => "php",
            LanguageId::Ruby => "ruby",
            LanguageId::Kotlin => "kotlin",
            LanguageId::Swift => "swift",
            LanguageId::Dart => "dart",
            LanguageId::Zig => "zig",
            LanguageId::ObjectiveC => "objectivec",
            LanguageId::Cobol => "cobol",
            LanguageId::Vue => "vue",
            LanguageId::Jupyter => "jupyter",
            LanguageId::Scala => "scala",
            LanguageId::Elixir => "elixir",
            LanguageId::Lua => "lua",
            LanguageId::Sql => "sql",
            LanguageId::Bash => "bash",
            LanguageId::Hcl => "hcl",
            LanguageId::Solidity => "solidity",
            LanguageId::Haskell => "haskell",
            LanguageId::OCaml => "ocaml",
            LanguageId::R => "r",
            LanguageId::Julia => "julia",
            LanguageId::Groovy => "groovy",
            LanguageId::Yaml => "yaml",
            LanguageId::Toml => "toml",
            LanguageId::Json => "json",
            LanguageId::Html => "html",
            LanguageId::Css => "css",
            LanguageId::Markdown => "markdown",
            LanguageId::Dockerfile => "dockerfile",
            LanguageId::Bsl => "bsl",
            LanguageId::PowerShell => "powershell",
            LanguageId::Erlang => "erlang",
            LanguageId::Fortran => "fortran",
            LanguageId::Pascal => "pascal",
            LanguageId::Verilog => "verilog",
            LanguageId::CommonLisp => "commonlisp",
            LanguageId::Svelte => "svelte",
            LanguageId::Nix => "nix",
            LanguageId::Make => "make",
            LanguageId::CMake => "cmake",
            LanguageId::Perl => "perl",
            LanguageId::VbNet => "vbnet",
            LanguageId::Apex => "apex",
            LanguageId::Razor => "razor",
            LanguageId::Blade => "blade",
            LanguageId::Sln => "sln",
            LanguageId::Robot => "robot",
            LanguageId::Dm => "dm",
            LanguageId::Unknown => "unknown",
        }
    }

    /// Human-readable display label for UI and CLI tables.
    pub const fn display_name(&self) -> &'static str {
        match self {
            LanguageId::Java => "Java",
            LanguageId::TypeScript => "TypeScript",
            LanguageId::JavaScript => "JavaScript",
            LanguageId::Python => "Python",
            LanguageId::Rust => "Rust",
            LanguageId::Go => "Go",
            LanguageId::C => "C",
            LanguageId::Cpp => "C++",
            LanguageId::CSharp => "C#",
            LanguageId::Php => "PHP",
            LanguageId::Ruby => "Ruby",
            LanguageId::Kotlin => "Kotlin",
            LanguageId::Swift => "Swift",
            LanguageId::Dart => "Dart",
            LanguageId::Zig => "Zig",
            LanguageId::ObjectiveC => "Objective-C",
            LanguageId::Cobol => "COBOL",
            LanguageId::Vue => "Vue SFC",
            LanguageId::Jupyter => "Jupyter (.ipynb)",
            LanguageId::Scala => "Scala",
            LanguageId::Elixir => "Elixir",
            LanguageId::Lua => "Lua",
            LanguageId::Sql => "SQL",
            LanguageId::Bash => "Bash / Shell",
            LanguageId::Hcl => "HCL / Terraform",
            LanguageId::Solidity => "Solidity",
            LanguageId::Haskell => "Haskell",
            LanguageId::OCaml => "OCaml",
            LanguageId::R => "R",
            LanguageId::Julia => "Julia",
            LanguageId::Groovy => "Groovy / Gradle",
            LanguageId::Yaml => "YAML",
            LanguageId::Toml => "TOML",
            LanguageId::Json => "JSON",
            LanguageId::Html => "HTML",
            LanguageId::Css => "CSS / SCSS",
            LanguageId::Markdown => "Markdown",
            LanguageId::Dockerfile => "Dockerfile",
            LanguageId::Bsl => "1C / BSL",
            LanguageId::PowerShell => "PowerShell",
            LanguageId::Erlang => "Erlang",
            LanguageId::Fortran => "Fortran",
            LanguageId::Pascal => "Pascal / Delphi",
            LanguageId::Verilog => "Verilog / SV",
            LanguageId::CommonLisp => "Common Lisp",
            LanguageId::Svelte => "Svelte / Astro",
            LanguageId::Nix => "Nix",
            LanguageId::Make => "Makefile",
            LanguageId::CMake => "CMake",
            LanguageId::Perl => "Perl",
            LanguageId::VbNet => "VB.NET",
            LanguageId::Apex => "Salesforce Apex",
            LanguageId::Razor => "Razor / CSHTML",
            LanguageId::Blade => "Laravel Blade",
            LanguageId::Sln => "MSBuild / .sln",
            LanguageId::Robot => "Robot Framework",
            LanguageId::Dm => "DreamMaker",
            LanguageId::Unknown => "Unknown",
        }
    }

    pub const fn family(&self) -> LanguageFamily {
        match self {
            LanguageId::Java
            | LanguageId::TypeScript
            | LanguageId::JavaScript
            | LanguageId::Python
            | LanguageId::Rust
            | LanguageId::Go
            | LanguageId::C
            | LanguageId::Cpp
            | LanguageId::CSharp
            | LanguageId::Php
            | LanguageId::Ruby
            | LanguageId::Kotlin
            | LanguageId::Swift => LanguageFamily::TreeSitterCore,
            LanguageId::Dart
            | LanguageId::Zig
            | LanguageId::ObjectiveC
            | LanguageId::Scala
            | LanguageId::Elixir
            | LanguageId::Lua
            | LanguageId::Sql
            | LanguageId::Bash
            | LanguageId::Hcl
            | LanguageId::Solidity
            | LanguageId::Haskell
            | LanguageId::OCaml
            | LanguageId::R
            | LanguageId::Julia
            | LanguageId::Groovy
            | LanguageId::Bsl
            | LanguageId::PowerShell
            | LanguageId::Erlang
            | LanguageId::Fortran
            | LanguageId::Pascal
            | LanguageId::Verilog
            | LanguageId::CommonLisp
            | LanguageId::Nix
            | LanguageId::Make
            | LanguageId::CMake => LanguageFamily::TreeSitterExtended,
            LanguageId::Vue | LanguageId::Jupyter | LanguageId::Svelte => {
                LanguageFamily::HybridSfcNotebook
            }
            LanguageId::Yaml
            | LanguageId::Toml
            | LanguageId::Json
            | LanguageId::Html
            | LanguageId::Css
            | LanguageId::Markdown
            | LanguageId::Dockerfile => LanguageFamily::StructuredConfigAndDocs,
            LanguageId::Cobol
            | LanguageId::Perl
            | LanguageId::VbNet
            | LanguageId::Apex
            | LanguageId::Razor
            | LanguageId::Blade
            | LanguageId::Sln
            | LanguageId::Robot
            | LanguageId::Dm
            | LanguageId::Unknown => LanguageFamily::StructuredDomain,
        }
    }
}

impl fmt::Display for LanguageId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for LanguageId {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "java" => Ok(LanguageId::Java),
            "typescript" | "ts" | "tsx" | "mts" | "cts" => Ok(LanguageId::TypeScript),
            "javascript" | "js" | "jsx" | "mjs" | "cjs" => Ok(LanguageId::JavaScript),
            "python" | "py" => Ok(LanguageId::Python),
            "rust" | "rs" => Ok(LanguageId::Rust),
            "go" | "golang" => Ok(LanguageId::Go),
            "c" => Ok(LanguageId::C),
            "cpp" | "c++" | "cxx" | "cc" | "metal" => Ok(LanguageId::Cpp),
            "csharp" | "cs" | "c#" | "c_sharp" | "c-sharp" => Ok(LanguageId::CSharp),
            "php" => Ok(LanguageId::Php),
            "ruby" | "rb" => Ok(LanguageId::Ruby),
            "kotlin" | "kt" | "kts" => Ok(LanguageId::Kotlin),
            "swift" => Ok(LanguageId::Swift),
            "dart" => Ok(LanguageId::Dart),
            "zig" => Ok(LanguageId::Zig),
            "objectivec" | "objective-c" | "objc" | "mm" => Ok(LanguageId::ObjectiveC),
            "cobol" | "cbl" | "cob" | "jcl" => Ok(LanguageId::Cobol),
            "vue" | "vue-sfc" => Ok(LanguageId::Vue),
            "jupyter" | "ipynb" | "notebook" => Ok(LanguageId::Jupyter),
            "scala" | "sbt" => Ok(LanguageId::Scala),
            "elixir" | "ex" | "exs" => Ok(LanguageId::Elixir),
            "lua" | "luau" | "toc" => Ok(LanguageId::Lua),
            "sql" | "ddl" => Ok(LanguageId::Sql),
            "bash" | "sh" | "shell" | "zsh" => Ok(LanguageId::Bash),
            "hcl" | "terraform" | "tf" => Ok(LanguageId::Hcl),
            "solidity" | "sol" => Ok(LanguageId::Solidity),
            "haskell" | "hs" => Ok(LanguageId::Haskell),
            "ocaml" | "ml" => Ok(LanguageId::OCaml),
            "r" | "rmd" => Ok(LanguageId::R),
            "julia" | "jl" => Ok(LanguageId::Julia),
            "groovy" | "gradle" => Ok(LanguageId::Groovy),
            "yaml" | "yml" => Ok(LanguageId::Yaml),
            "toml" => Ok(LanguageId::Toml),
            "json" | "jsonc" | "json5" => Ok(LanguageId::Json),
            "html" | "htm" | "jinja" | "jinja2" => Ok(LanguageId::Html),
            "css" | "scss" | "less" => Ok(LanguageId::Css),
            "markdown" | "md" | "mdx" | "rst" => Ok(LanguageId::Markdown),
            "dockerfile" | "docker" => Ok(LanguageId::Dockerfile),
            "bsl" | "1c" | "onescript" => Ok(LanguageId::Bsl),
            "powershell" | "ps1" | "pwsh" => Ok(LanguageId::PowerShell),
            "erlang" | "erl" => Ok(LanguageId::Erlang),
            "fortran" | "f90" | "f95" => Ok(LanguageId::Fortran),
            "pascal" | "pas" | "delphi" => Ok(LanguageId::Pascal),
            "verilog" | "systemverilog" | "sv" => Ok(LanguageId::Verilog),
            "commonlisp" | "common-lisp" | "lisp" | "cl" => Ok(LanguageId::CommonLisp),
            "svelte" | "astro" => Ok(LanguageId::Svelte),
            "nix" => Ok(LanguageId::Nix),
            "make" | "makefile" | "mk" => Ok(LanguageId::Make),
            "cmake" => Ok(LanguageId::CMake),
            "perl" | "pl" | "pm" => Ok(LanguageId::Perl),
            "vbnet" | "vb" | "vb.net" => Ok(LanguageId::VbNet),
            "apex" | "cls" | "trigger" => Ok(LanguageId::Apex),
            "razor" | "cshtml" => Ok(LanguageId::Razor),
            "blade" => Ok(LanguageId::Blade),
            "sln" | "csproj" | "msbuild" | "xaml" => Ok(LanguageId::Sln),
            "robot" => Ok(LanguageId::Robot),
            "dm" | "dreammaker" | "byond" => Ok(LanguageId::Dm),
            "unknown" => Ok(LanguageId::Unknown),
            other => Err(format!("unrecognized language: {other}")),
        }
    }
}

/// Canonical Code Property Graph (CPG) symbol node kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SymbolKind {
    File,
    Module,
    Namespace,
    Package,
    Class,
    Interface,
    Struct,
    Enum,
    Trait,
    Method,
    Function,
    Constructor,
    Field,
    Property,
    Constant,
    Variable,
    Route,
    Annotation,
}

impl SymbolKind {
    pub const fn as_str(&self) -> &'static str {
        match self {
            SymbolKind::File => "file",
            SymbolKind::Module => "module",
            SymbolKind::Namespace => "namespace",
            SymbolKind::Package => "package",
            SymbolKind::Class => "class",
            SymbolKind::Interface => "interface",
            SymbolKind::Struct => "struct",
            SymbolKind::Enum => "enum",
            SymbolKind::Trait => "trait",
            SymbolKind::Method => "method",
            SymbolKind::Function => "function",
            SymbolKind::Constructor => "constructor",
            SymbolKind::Field => "field",
            SymbolKind::Property => "property",
            SymbolKind::Constant => "constant",
            SymbolKind::Variable => "variable",
            SymbolKind::Route => "route",
            SymbolKind::Annotation => "annotation",
        }
    }

    /// True if this symbol represents an executable callable (`Method`, `Function`, `Constructor`).
    pub const fn is_callable(&self) -> bool {
        matches!(
            self,
            SymbolKind::Method | SymbolKind::Function | SymbolKind::Constructor
        )
    }

    /// True if this symbol is a nominal type/container (`Class`, `Interface`, `Struct`, `Enum`, `Trait`).
    pub const fn is_type_container(&self) -> bool {
        matches!(
            self,
            SymbolKind::Class
                | SymbolKind::Interface
                | SymbolKind::Struct
                | SymbolKind::Enum
                | SymbolKind::Trait
        )
    }

    /// True if this symbol is a scope/module container (`File`, `Module`, `Namespace`, `Package`).
    pub const fn is_scope_container(&self) -> bool {
        matches!(
            self,
            SymbolKind::File | SymbolKind::Module | SymbolKind::Namespace | SymbolKind::Package
        )
    }

    /// Parse a loose node kind string (case-insensitive, supports legacy aliases like `APIEndpoint`, `Record`).
    pub fn from_str_loose(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().replace(['-', ' '], "_").as_str() {
            "file" => Some(SymbolKind::File),
            "module" => Some(SymbolKind::Module),
            "namespace" => Some(SymbolKind::Namespace),
            "package" => Some(SymbolKind::Package),
            "class" | "dbmodel" | "db_model" | "entity" => Some(SymbolKind::Class),
            "interface" => Some(SymbolKind::Interface),
            "struct" | "record" => Some(SymbolKind::Struct),
            "enum" => Some(SymbolKind::Enum),
            "trait" => Some(SymbolKind::Trait),
            "method" => Some(SymbolKind::Method),
            "function" | "fn" => Some(SymbolKind::Function),
            "constructor" | "ctor" => Some(SymbolKind::Constructor),
            "field" => Some(SymbolKind::Field),
            "property" | "prop" => Some(SymbolKind::Property),
            "constant" | "const" => Some(SymbolKind::Constant),
            "variable" | "var" | "localvariable" | "local_variable" => Some(SymbolKind::Variable),
            "route" | "apiendpoint" | "api_endpoint" | "endpoint" => Some(SymbolKind::Route),
            "annotation" | "decorator" => Some(SymbolKind::Annotation),
            _ => None,
        }
    }
}

impl fmt::Display for SymbolKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Canonical Code Property Graph (CPG) relationship edge kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelationKind {
    Defines,
    Contains,
    Calls,
    Imports,
    Extends,
    Implements,
    Overrides,
    TypeOf,
    Returns,
    ParameterType,
    Instantiates,
    Injects,
    HandlesRoute,
    Reads,
    Writes,
    Throws,
    Catches,
    StepInFlow,
}

impl RelationKind {
    pub const fn as_str(&self) -> &'static str {
        match self {
            RelationKind::Defines => "defines",
            RelationKind::Contains => "contains",
            RelationKind::Calls => "calls",
            RelationKind::Imports => "imports",
            RelationKind::Extends => "extends",
            RelationKind::Implements => "implements",
            RelationKind::Overrides => "overrides",
            RelationKind::TypeOf => "type_of",
            RelationKind::Returns => "returns",
            RelationKind::ParameterType => "parameter_type",
            RelationKind::Instantiates => "instantiates",
            RelationKind::Injects => "injects",
            RelationKind::HandlesRoute => "handles_route",
            RelationKind::Reads => "reads",
            RelationKind::Writes => "writes",
            RelationKind::Throws => "throws",
            RelationKind::Catches => "catches",
            RelationKind::StepInFlow => "step_in_flow",
        }
    }

    /// Parse a loose edge kind string (case-insensitive, accepts legacy aliases like `HAS_METHOD` -> `Contains`).
    pub fn from_str_loose(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().replace(['-', ' '], "_").as_str() {
            "defines" => Some(RelationKind::Defines),
            "contains" | "has_method" | "has_field" | "has_inner" => Some(RelationKind::Contains),
            "calls" | "resolves_to" | "triggers" => Some(RelationKind::Calls),
            "imports" => Some(RelationKind::Imports),
            "extends" => Some(RelationKind::Extends),
            "implements" => Some(RelationKind::Implements),
            "overrides" => Some(RelationKind::Overrides),
            "type_of" | "typeof" => Some(RelationKind::TypeOf),
            "returns" => Some(RelationKind::Returns),
            "parameter_type" | "parametertype" => Some(RelationKind::ParameterType),
            "instantiates" => Some(RelationKind::Instantiates),
            "injects" => Some(RelationKind::Injects),
            "handles_route" | "handlesroute" => Some(RelationKind::HandlesRoute),
            "reads" => Some(RelationKind::Reads),
            "writes" => Some(RelationKind::Writes),
            "throws" => Some(RelationKind::Throws),
            "catches" => Some(RelationKind::Catches),
            "step_in_flow" | "stepinflow" => Some(RelationKind::StepInFlow),
            _ => None,
        }
    }

    /// Returns whether this edge kind participates in the selected `ImpactProfile`.
    pub const fn matches_profile(&self, profile: ImpactProfile) -> bool {
        match profile {
            ImpactProfile::CallGraph => matches!(
                self,
                RelationKind::Calls
                    | RelationKind::Instantiates
                    | RelationKind::Overrides
                    | RelationKind::HandlesRoute
                    | RelationKind::Injects
            ),
            ImpactProfile::Dependency => matches!(
                self,
                RelationKind::Calls
                    | RelationKind::Instantiates
                    | RelationKind::Imports
                    | RelationKind::Injects
                    | RelationKind::Extends
                    | RelationKind::Implements
                    | RelationKind::Overrides
                    | RelationKind::HandlesRoute
            ),
            ImpactProfile::Structural => matches!(
                self,
                RelationKind::Defines
                    | RelationKind::Contains
                    | RelationKind::Extends
                    | RelationKind::Implements
                    | RelationKind::Overrides
                    | RelationKind::Imports
            ),
            ImpactProfile::TypeDataFlow => matches!(
                self,
                RelationKind::Calls
                    | RelationKind::TypeOf
                    | RelationKind::Returns
                    | RelationKind::ParameterType
                    | RelationKind::Instantiates
                    | RelationKind::Injects
                    | RelationKind::Reads
                    | RelationKind::Writes
                    | RelationKind::Throws
                    | RelationKind::Catches
            ),
        }
    }
}

impl fmt::Display for RelationKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

fn is_false(v: &bool) -> bool {
    !*v
}

/// Canonical Code Property Graph symbol node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SymbolNode {
    pub id: String,
    pub name: String,
    pub qualified_name: String,
    pub kind: SymbolKind,
    pub language: LanguageId,
    pub file_path: String,
    pub start_line: u32,
    pub end_line: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc_comment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visibility: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_exported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cluster_id: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub metadata: BTreeMap<String, String>,
}

impl SymbolNode {
    /// Deterministic CPG node ID format: `"{repo_id}::{file_path}::{kind}::{qualified_name}"`.
    pub fn make_id(
        repo_id: &str,
        file_path: &str,
        kind: SymbolKind,
        qualified_name: &str,
    ) -> String {
        let normalized_path = file_path.replace('\\', "/");
        format!(
            "{repo_id}::{normalized_path}::{}::{qualified_name}",
            kind.as_str()
        )
    }

    /// Construct a new `SymbolNode` with deterministic ID and default optional metadata.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        repo_id: &str,
        file_path: impl Into<String>,
        kind: SymbolKind,
        language: LanguageId,
        name: impl Into<String>,
        qualified_name: impl Into<String>,
        start_line: u32,
        end_line: u32,
    ) -> Self {
        let file_path = file_path.into().replace('\\', "/");
        let name = name.into();
        let qualified_name = qualified_name.into();
        let id = Self::make_id(repo_id, &file_path, kind, &qualified_name);
        Self {
            id,
            name,
            qualified_name,
            kind,
            language,
            file_path,
            start_line,
            end_line,
            signature: None,
            doc_comment: None,
            visibility: None,
            is_exported: false,
            cluster_id: None,
            metadata: BTreeMap::new(),
        }
    }

    /// Estimated in-memory heap footprint of owned strings and map entries (bytes).
    pub fn estimated_heap_bytes(&self) -> usize {
        self.id.capacity()
            + self.name.capacity()
            + self.qualified_name.capacity()
            + self.file_path.capacity()
            + self.signature.as_ref().map_or(0, String::capacity)
            + self.doc_comment.as_ref().map_or(0, String::capacity)
            + self.visibility.as_ref().map_or(0, String::capacity)
            + self.cluster_id.as_ref().map_or(0, String::capacity)
            + self
                .metadata
                .iter()
                .map(|(k, v)| k.capacity() + v.capacity() + 32)
                .sum::<usize>()
    }
}

/// Canonical directed relationship edge between two `SymbolNode`s.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelationEdge {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub source_id: String,
    pub target_id: String,
    pub kind: RelationKind,
    pub confidence: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_site: Option<String>,
}

impl RelationEdge {
    /// Deterministic compact 18-byte edge identifier (`e_<16-lowercase-hex>`),
    /// derived via FNV-1a-128 mixed with SplitMix64 avalanche over `(source_id, kind, target_id)`.
    /// Eliminates repeating 160B+ node IDs twice inside every edge (~15.6 MB saved on 50k edges).
    pub fn make_id(source_id: &str, kind: RelationKind, target_id: &str) -> String {
        const FNV128_OFFSET: u128 = 0x6c62272e07bb0142_62b821756295c58d;
        const FNV128_PRIME: u128 = 0x0000000001000000_000000000000013b;

        let mut h = FNV128_OFFSET;
        for &b in source_id.as_bytes() {
            h ^= b as u128;
            h = h.wrapping_mul(FNV128_PRIME);
        }
        h ^= 0x1fu128;
        h = h.wrapping_mul(FNV128_PRIME);
        for &b in kind.as_str().as_bytes() {
            h ^= b as u128;
            h = h.wrapping_mul(FNV128_PRIME);
        }
        h ^= 0x1fu128;
        h = h.wrapping_mul(FNV128_PRIME);
        for &b in target_id.as_bytes() {
            h ^= b as u128;
            h = h.wrapping_mul(FNV128_PRIME);
        }
        // Fold 128-bit hash to 64 bits with SplitMix64 avalanche for uniform distribution
        let mut z = (h as u64) ^ ((h >> 64) as u64);
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^= z >> 31;
        format!("e_{z:016x}")
    }

    /// Return the explicit `id` if present, otherwise compute the deterministic edge identifier.
    pub fn stable_id(&self) -> String {
        self.id
            .clone()
            .unwrap_or_else(|| Self::make_id(&self.source_id, self.kind, &self.target_id))
    }

    /// Populate `self.id` if absent so serialized wire payloads always carry a stable edge ID.
    pub fn ensure_id(&mut self) {
        if self.id.is_none() {
            self.id = Some(Self::make_id(&self.source_id, self.kind, &self.target_id));
        }
    }

    pub fn new(
        source_id: impl Into<String>,
        target_id: impl Into<String>,
        kind: RelationKind,
        confidence: f32,
    ) -> Self {
        let source_id = source_id.into();
        let target_id = target_id.into();
        let id = Some(Self::make_id(&source_id, kind, &target_id));
        Self {
            id,
            source_id,
            target_id,
            kind,
            confidence,
            line: None,
            call_site: None,
        }
    }

    pub fn with_site(mut self, line: Option<u32>, call_site: Option<String>) -> Self {
        self.line = line;
        self.call_site = call_site;
        self
    }

    pub fn estimated_heap_bytes(&self) -> usize {
        self.id.as_ref().map_or(0, String::capacity)
            + self.source_id.capacity()
            + self.target_id.capacity()
            + self.call_site.as_ref().map_or(0, String::capacity)
    }
}

/// Content digest and file metadata used for incremental SHA-256 diffing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileDigest {
    pub file_path: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub language: LanguageId,
    pub last_modified_ms: u64,
}

/// Unresolved cross-file or intra-file symbol reference emitted by `vg-lang` AST extractors
/// and resolved by `vg-graph`'s scope/import/dispatch engine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnresolvedRef {
    pub from_symbol_id: String,
    pub target_name: String,
    pub kind: RelationKind,
    pub line: u32,
    pub qualifier: Option<String>,
    pub confidence: f32,
}

/// Complete extracted CPG payload for a single parsed source file (`Tree` and source text dropped).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExtractedFile {
    pub digest: FileDigest,
    pub nodes: Vec<SymbolNode>,
    pub raw_refs: Vec<UnresolvedRef>,
    pub edges: Vec<RelationEdge>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pdg_cfgs: Vec<pdg::FunctionCfg>,
}

impl ExtractedFile {
    pub fn estimated_heap_bytes(&self) -> usize {
        self.digest.file_path.capacity()
            + self.digest.sha256.capacity()
            + self
                .nodes
                .iter()
                .map(SymbolNode::estimated_heap_bytes)
                .sum::<usize>()
            + self
                .edges
                .iter()
                .map(RelationEdge::estimated_heap_bytes)
                .sum::<usize>()
            + self
                .raw_refs
                .iter()
                .map(|r| {
                    r.from_symbol_id.capacity()
                        + r.target_name.capacity()
                        + r.qualifier.as_ref().map_or(0, String::capacity)
                })
                .sum::<usize>()
    }
}

/// Incremental directory indexing result produced by `vg_lang::WorkspaceIndexer`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IndexBatch {
    pub added_or_modified: Vec<ExtractedFile>,
    pub unchanged_paths: Vec<String>,
    pub removed_paths: Vec<String>,
    pub digests: HashMap<String, FileDigest>,
}

/// Blast-radius severity level (`UPPERCASE` on the wire: `UNKNOWN | LOW | MEDIUM | HIGH | CRITICAL`).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Default,
)]
#[serde(rename_all = "UPPERCASE")]
pub enum RiskLevel {
    #[serde(alias = "unknown", alias = "Unknown")]
    Unknown,
    #[default]
    #[serde(alias = "low", alias = "Low")]
    Low,
    #[serde(alias = "medium", alias = "Medium")]
    Medium,
    #[serde(alias = "high", alias = "High")]
    High,
    #[serde(alias = "critical", alias = "Critical")]
    Critical,
}

impl RiskLevel {
    pub const fn as_str(&self) -> &'static str {
        match self {
            RiskLevel::Unknown => "UNKNOWN",
            RiskLevel::Low => "LOW",
            RiskLevel::Medium => "MEDIUM",
            RiskLevel::High => "HIGH",
            RiskLevel::Critical => "CRITICAL",
        }
    }
}

impl fmt::Display for RiskLevel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for RiskLevel {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_uppercase().as_str() {
            "UNKNOWN" => Ok(RiskLevel::Unknown),
            "LOW" => Ok(RiskLevel::Low),
            "MEDIUM" => Ok(RiskLevel::Medium),
            "HIGH" => Ok(RiskLevel::High),
            "CRITICAL" => Ok(RiskLevel::Critical),
            other => Err(format!("invalid risk level: {other}")),
        }
    }
}

/// Traversal direction for blast-radius impact analysis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ImpactDirection {
    #[default]
    #[serde(alias = "UPSTREAM", alias = "callers", alias = "inbound")]
    Upstream,
    #[serde(alias = "DOWNSTREAM", alias = "callees", alias = "outbound")]
    Downstream,
    #[serde(alias = "BOTH", alias = "all")]
    Both,
}

impl ImpactDirection {
    pub const fn as_str(&self) -> &'static str {
        match self {
            ImpactDirection::Upstream => "upstream",
            ImpactDirection::Downstream => "downstream",
            ImpactDirection::Both => "both",
        }
    }

    pub fn from_str_loose(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "downstream" | "callees" | "out" | "outgoing" | "outbound" => Self::Downstream,
            "both" | "bidirectional" | "all" => Self::Both,
            _ => Self::Upstream,
        }
    }
}

impl FromStr for ImpactDirection {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "upstream" | "callers" | "inbound" => Ok(ImpactDirection::Upstream),
            "downstream" | "callees" | "outbound" => Ok(ImpactDirection::Downstream),
            "both" | "all" => Ok(ImpactDirection::Both),
            other => Err(format!("invalid impact direction: {other}")),
        }
    }
}

/// Edge-filtering profile for blast-radius traversal (preserving VibeGraph's 3 profiles + `call_graph`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ImpactProfile {
    #[default]
    #[serde(alias = "callgraph", alias = "call-graph", alias = "CALL_GRAPH")]
    CallGraph,
    #[serde(alias = "DEPENDENCY")]
    Dependency,
    #[serde(alias = "STRUCTURAL")]
    Structural,
    #[serde(alias = "type-data-flow", alias = "typedataflow", alias = "TYPE_DATA_FLOW")]
    TypeDataFlow,
}

impl ImpactProfile {
    pub const fn as_str(&self) -> &'static str {
        match self {
            ImpactProfile::CallGraph => "call_graph",
            ImpactProfile::Dependency => "dependency",
            ImpactProfile::Structural => "structural",
            ImpactProfile::TypeDataFlow => "type_data_flow",
        }
    }

    pub fn from_str_loose(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "dependency" | "dep" => Self::Dependency,
            "structural" | "struct" | "structure" => Self::Structural,
            "type_data_flow" | "type-data-flow" | "typedataflow" | "pdg" | "dataflow" => {
                Self::TypeDataFlow
            }
            _ => Self::CallGraph,
        }
    }
}

impl FromStr for ImpactProfile {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "call_graph" | "callgraph" | "call-graph" => Ok(ImpactProfile::CallGraph),
            "dependency" | "dep" => Ok(ImpactProfile::Dependency),
            "structural" | "structure" => Ok(ImpactProfile::Structural),
            "type_data_flow" | "type-data-flow" | "typedataflow" | "dataflow" => {
                Ok(ImpactProfile::TypeDataFlow)
            }
            other => Err(format!("invalid impact profile: {other}")),
        }
    }
}

/// Single impacted symbol entry grouped by hop depth in an `ImpactReport`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImpactedSymbol {
    pub node: SymbolNode,
    pub depth: usize,
    pub confidence: f32,
    pub via_edge: RelationKind,
    pub path: Vec<String>,
}

/// Full upstream/downstream blast-radius impact analysis report.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImpactReport {
    pub repo_id: String,
    pub target: String,
    pub target_symbols: Vec<SymbolNode>,
    pub direction: ImpactDirection,
    pub max_depth: usize,
    pub risk_level: RiskLevel,
    pub risk_score: f32,
    pub blast_radius_count: usize,
    pub affected_files: Vec<String>,
    pub affected_processes: Vec<String>,
    pub affected_clusters: Vec<String>,
    pub by_depth: BTreeMap<usize, Vec<ImpactedSymbol>>,
    #[serde(default)]
    pub affected_edges: Vec<RelationEdge>,
    pub summary: String,
}

/// Functional module/community cluster discovered via modularity clustering (Louvain/Leiden).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FunctionalCluster {
    pub cluster_id: String,
    pub label: String,
    pub cohesion_score: f32,
    pub member_ids: Vec<String>,
    pub dominant_files: Vec<String>,
    pub keywords: Vec<String>,
}

/// Ordered execution step within a traced `ExecutionFlow` (`process`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExecutionStep {
    pub step_index: usize,
    pub symbol_id: String,
    #[serde(default)]
    pub name: String,
    pub qualified_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<SymbolKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub declaring_type: Option<String>,
    pub file_path: String,
    pub line: u32,
    pub confidence: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relation_from_prev: Option<RelationKind>,
}

/// End-to-end execution flow (`process`) traced from an entry point (`Route`, CLI `main`, controller).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExecutionFlow {
    pub process_id: String,
    pub label: String,
    pub entry_point_id: String,
    pub entry_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    pub steps: Vec<ExecutionStep>,
    #[serde(default)]
    pub edge_ids: Vec<String>,
    #[serde(default)]
    pub file_count: usize,
    pub cluster_span: Vec<String>,
}

/// Typed graph connection attached to a symbol's incoming or outgoing neighborhood.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SymbolConnection {
    pub other_node: SymbolNode,
    pub relation_kind: RelationKind,
    pub direction: String,
    pub confidence: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

/// Rich 360-degree symbol context (callers, callees, importers, type refs, typed incoming/outgoing, cluster, flows, snippet).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SymbolContext {
    pub symbol: SymbolNode,
    pub callers: Vec<SymbolNode>,
    pub callees: Vec<SymbolNode>,
    pub importers: Vec<SymbolNode>,
    pub type_refs: Vec<SymbolNode>,
    #[serde(default)]
    pub incoming: Vec<SymbolConnection>,
    #[serde(default)]
    pub outgoing: Vec<SymbolConnection>,
    pub cluster: Option<FunctionalCluster>,
    pub processes: Vec<ExecutionFlow>,
    pub source_snippet: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_content: Option<String>,
}

/// Multi-hop neighborhood & typed connections for a single symbol (`GET /api/v1/neighbors`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NodeNeighborsReport {
    pub repo_id: String,
    pub node: SymbolNode,
    pub hops: usize,
    pub incoming: Vec<SymbolConnection>,
    pub outgoing: Vec<SymbolConnection>,
    pub nodes: Vec<SymbolNode>,
    pub edges: Vec<RelationEdge>,
}

/// Clean, bounded, secret-redacted source file slice for the in-app Code Viewer (`GET /api/v1/source`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceFileResponse {
    pub found: bool,
    pub relative_path: String,
    pub language: String,
    pub start_line: u32,
    pub end_line: u32,
    pub total_lines: u32,
    pub content: String,
    pub truncated: bool,
    #[serde(default)]
    pub redacted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncation_reason: Option<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// Single indexed source file entry for the Explorer file tree (`GET /api/v1/explorer`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExplorerFileEntry {
    pub path: String,
    pub name: String,
    pub language: LanguageId,
    pub symbol_count: usize,
    pub primary_node_id: Option<String>,
    pub file_node_id: Option<String>,
    #[serde(default)]
    pub kinds: BTreeMap<SymbolKind, usize>,
}

/// Recursive directory/file node for the Explorer tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExplorerTreeNode {
    pub name: String,
    pub path: String,
    /// `"dir"` or `"file"`
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<LanguageId>,
    pub symbol_count: usize,
    pub file_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<ExplorerTreeNode>,
}

/// Complete repository Explorer payload independent of viewport truncation (`GET /api/v1/explorer`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExplorerResponse {
    pub repo_id: String,
    pub total_files: usize,
    pub total_nodes: usize,
    pub total_edges: usize,
    pub tree: Vec<ExplorerTreeNode>,
    pub files: Vec<ExplorerFileEntry>,
    pub node_counts_by_kind: BTreeMap<SymbolKind, usize>,
    pub edge_counts_by_kind: BTreeMap<RelationKind, usize>,
    pub language_breakdown: BTreeMap<LanguageId, usize>,
}

/// Server-side filtering & payload compaction options for `GET|POST /api/v1/graph`.
#[derive(Debug, Clone, Default)]
pub struct GraphFilterOptions {
    pub kinds: Vec<SymbolKind>,
    pub edge_kinds: Vec<RelationKind>,
    pub languages: Vec<LanguageId>,
    pub file_prefix: Option<String>,
    pub include_files: Option<bool>,
    pub compact: bool,
}

/// Git diff / changed-file blast-radius report with affected test discovery.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChangeImpactReport {
    pub repo_id: String,
    pub changed_files: Vec<String>,
    pub changed_symbols: Vec<SymbolNode>,
    pub impact: ImpactReport,
    pub affected_tests: Vec<String>,
}

/// Single graph-verified source edit proposed by `RenamePlan`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlannedEdit {
    pub file_path: String,
    pub line: u32,
    pub column: Option<u32>,
    pub old_text: String,
    pub new_text: String,
    pub confidence: f32,
    pub review_required: bool,
    pub reason: String,
}

/// Multi-file semantic rename plan across declarations, call sites, imports, and type references.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenamePlan {
    pub symbol_id: String,
    pub old_name: String,
    pub new_name: String,
    pub edits: Vec<PlannedEdit>,
    pub review_required_count: usize,
}

/// Stacktrace frame mapped against indexed project symbols.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedFrame {
    pub raw_frame: String,
    pub file_path: Option<String>,
    pub line: Option<u32>,
    pub function_name: String,
    pub resolved_symbol: Option<SymbolNode>,
    pub is_in_project: bool,
}

/// Failure-path root-cause report mapping runtime/CI stacktraces onto the CPG.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FailurePathReport {
    pub frames: Vec<ResolvedFrame>,
    pub root_cause_candidates: Vec<SymbolNode>,
    pub execution_flows: Vec<ExecutionFlow>,
    pub summary: String,
}

/// Live low-RAM memory & cardinality telemetry for `/api/v1/health` and Obsidian Graph Studio.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct GraphMemoryStats {
    pub node_count: usize,
    pub edge_count: usize,
    pub cluster_count: usize,
    pub process_count: usize,
    pub file_count: usize,
    pub estimated_heap_bytes: usize,
}

/// Bounded viewport / N-hop local subgraph slice for smooth WebGL/Canvas rendering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubgraphView {
    pub nodes: Vec<SymbolNode>,
    pub edges: Vec<RelationEdge>,
    pub truncated: bool,
    pub total_nodes: usize,
    pub total_edges: usize,
}

/// Core error type shared across VibeGraph crates.
#[derive(Debug, thiserror::Error)]
pub enum VgError {
    #[error("I/O error at {path}: {source}")]
    Io {
        path: String,
        #[source]
        source: std::io::Error,
    },
    #[error("Tree-sitter language setup failed for {language}: {reason}")]
    LanguageSetup {
        language: LanguageId,
        reason: String,
    },
    #[error("Tree-sitter query compilation failed for {language}: {reason}")]
    QueryCompile {
        language: LanguageId,
        reason: String,
    },
    #[error("Parse failed for {file_path} ({language})")]
    ParseFailed {
        file_path: String,
        language: LanguageId,
    },
    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("{0}")]
    Other(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_detection_covers_all_57_languages() {
        let cases = [
            ("src/Main.java", Some(LanguageId::Java)),
            ("web/app.ts", Some(LanguageId::TypeScript)),
            ("web/View.tsx", Some(LanguageId::TypeScript)),
            ("web/Comp.vue", Some(LanguageId::Vue)),
            ("web/Widget.svelte", Some(LanguageId::Svelte)),
            ("notebooks/eval.ipynb", Some(LanguageId::Jupyter)),
            ("cli/index.mjs", Some(LanguageId::JavaScript)),
            ("pkg/service.py", Some(LanguageId::Python)),
            ("crates/lib.rs", Some(LanguageId::Rust)),
            ("cmd/server.go", Some(LanguageId::Go)),
            ("include/api.h", Some(LanguageId::C)),
            ("src/kernel.c", Some(LanguageId::C)),
            ("src/engine.cpp", Some(LanguageId::Cpp)),
            ("include/engine.hpp", Some(LanguageId::Cpp)),
            ("Domain/Order.cs", Some(LanguageId::CSharp)),
            ("app/User.php", Some(LanguageId::Php)),
            ("resources/views/home.blade.php", Some(LanguageId::Blade)),
            ("app/models/user.rb", Some(LanguageId::Ruby)),
            ("Rakefile", Some(LanguageId::Ruby)),
            ("src/Main.kt", Some(LanguageId::Kotlin)),
            ("Sources/App.swift", Some(LanguageId::Swift)),
            ("lib/main.dart", Some(LanguageId::Dart)),
            ("src/allocator.zig", Some(LanguageId::Zig)),
            ("ios/AppDelegate.mm", Some(LanguageId::ObjectiveC)),
            ("mainframe/PAYROLL.cbl", Some(LanguageId::Cobol)),
            ("scala/Router.scala", Some(LanguageId::Scala)),
            ("lib/worker.ex", Some(LanguageId::Elixir)),
            ("scripts/init.lua", Some(LanguageId::Lua)),
            ("db/schema.sql", Some(LanguageId::Sql)),
            ("scripts/deploy.sh", Some(LanguageId::Bash)),
            ("infra/main.tf", Some(LanguageId::Hcl)),
            ("contracts/Vault.sol", Some(LanguageId::Solidity)),
            ("src/Parser.hs", Some(LanguageId::Haskell)),
            ("lib/lexer.ml", Some(LanguageId::OCaml)),
            ("analysis/fit.R", Some(LanguageId::R)),
            ("src/solver.jl", Some(LanguageId::Julia)),
            ("build.gradle", Some(LanguageId::Groovy)),
            (".github/ci.yml", Some(LanguageId::Yaml)),
            ("Cargo.toml", Some(LanguageId::Toml)),
            ("package.json", Some(LanguageId::Json)),
            ("public/index.html", Some(LanguageId::Html)),
            ("styles/theme.css", Some(LanguageId::Css)),
            ("README.md", Some(LanguageId::Markdown)),
            ("Dockerfile", Some(LanguageId::Dockerfile)),
            ("1c/CommonModule.bsl", Some(LanguageId::Bsl)),
            ("scripts/setup.ps1", Some(LanguageId::PowerShell)),
            ("src/sup.erl", Some(LanguageId::Erlang)),
            ("src/matrix.f90", Some(LanguageId::Fortran)),
            ("src/Unit1.pas", Some(LanguageId::Pascal)),
            ("rtl/alu.sv", Some(LanguageId::Verilog)),
            ("src/core.lisp", Some(LanguageId::CommonLisp)),
            ("flake.nix", Some(LanguageId::Nix)),
            ("Makefile", Some(LanguageId::Make)),
            ("CMakeLists.txt", Some(LanguageId::CMake)),
            ("bin/check.pl", Some(LanguageId::Perl)),
            ("Legacy/Form1.vb", Some(LanguageId::VbNet)),
            ("force-app/AccountHandler.cls", Some(LanguageId::Apex)),
            ("Views/Home/Index.cshtml", Some(LanguageId::Razor)),
            ("App.sln", Some(LanguageId::Sln)),
            ("MainWindow.xaml", Some(LanguageId::Sln)),
            ("shader.metal", Some(LanguageId::Cpp)),
            ("Addon.toc", Some(LanguageId::Lua)),
            ("defs.inc", Some(LanguageId::Pascal)),
            ("pkg.lpk", Some(LanguageId::Pascal)),
            ("tests/login.robot", Some(LanguageId::Robot)),
            ("game/world.dm", Some(LanguageId::Dm)),
            ("game/map.dmm", Some(LanguageId::Dm)),
            ("Cargo.lock", None),
        ];

        for (path, expected) in cases {
            assert_eq!(
                LanguageId::from_path(Path::new(path)),
                expected,
                "failed for path {path}"
            );
        }
        assert_eq!(LanguageId::ALL_SUPPORTED.len(), 57);
        for lang in LanguageId::ALL_SUPPORTED {
            assert_eq!(LanguageId::from_name(lang.as_str()), *lang);
        }
    }

    #[test]
    fn serde_wire_contract_matches_unified_spec() {
        assert_eq!(serde_json::to_string(&RiskLevel::Critical).unwrap(), "\"CRITICAL\"");
        assert_eq!(serde_json::to_string(&RiskLevel::Low).unwrap(), "\"LOW\"");
        assert_eq!(
            serde_json::from_str::<RiskLevel>("\"high\"").unwrap(),
            RiskLevel::High
        );
        assert_eq!(
            serde_json::to_string(&LanguageId::CSharp).unwrap(),
            "\"csharp\""
        );
        assert_eq!(
            serde_json::from_str::<LanguageId>("\"c#\"").unwrap(),
            LanguageId::CSharp
        );
        assert_eq!(
            serde_json::to_string(&SymbolKind::Constructor).unwrap(),
            "\"constructor\""
        );
        assert_eq!(
            serde_json::to_string(&RelationKind::HandlesRoute).unwrap(),
            "\"handles_route\""
        );
        assert_eq!(
            serde_json::to_string(&ImpactDirection::Upstream).unwrap(),
            "\"upstream\""
        );
        assert_eq!(
            serde_json::from_str::<ImpactProfile>("\"type-data-flow\"").unwrap(),
            ImpactProfile::TypeDataFlow
        );

        let node = SymbolNode::new(
            "demo",
            "src\\service\\UserService.java",
            SymbolKind::Method,
            LanguageId::Java,
            "save",
            "com.demo.UserService.save",
            42,
            58,
        );
        assert_eq!(
            node.id,
            "demo::src/service/UserService.java::method::com.demo.UserService.save"
        );

        // P4-1: Compact 18-byte deterministic RelationEdge IDs + backward-compat serde skips
        let eid1 = RelationEdge::make_id(&node.id, RelationKind::Calls, "demo::b::method::foo");
        let eid2 = RelationEdge::make_id(&node.id, RelationKind::Calls, "demo::b::method::foo");
        let eid3 = RelationEdge::make_id(&node.id, RelationKind::Imports, "demo::b::method::foo");
        assert_eq!(eid1, eid2);
        assert_ne!(eid1, eid3);
        assert_eq!(eid1.len(), 18);
        assert!(eid1.starts_with("e_"));

        let compact_json = serde_json::to_string(&node).unwrap();
        assert!(!compact_json.contains("\"metadata\""));
        assert!(!compact_json.contains("\"visibility\""));
        assert!(!compact_json.contains("\"is_exported\""));
        let roundtrip: SymbolNode = serde_json::from_str(&compact_json).unwrap();
        assert_eq!(roundtrip, node);
    }
}
