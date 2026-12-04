//! Pluggable Tree-sitter grammar & `.scm` S-expression query pack registry covering all
//! built-in Tree-sitter languages plus runtime dynamic `.scm` query loading from
//! `.vibegraph/queries/<lang>.scm` (override) or `<lang>.extra.scm` (extension).

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use tree_sitter::{Language, Query};
use vg_core::{LanguageId, VgError};

/// Compiled language grammar + `.scm` query specification.
pub struct CompiledLanguageSpec {
    pub language_id: LanguageId,
    pub ts_language: Language,
    pub query_source: &'static str,
    pub query: Query,
}

/// Dynamically loaded project/user `.scm` query overrides and additive extensions.
#[derive(Debug, Default)]
pub struct CustomQueryRegistry {
    pub overrides: HashMap<LanguageId, Query>,
    pub extras: HashMap<LanguageId, Query>,
    pub override_sources: HashMap<LanguageId, String>,
    pub extra_sources: HashMap<LanguageId, String>,
    variant_cache: Mutex<HashMap<(LanguageId, bool, bool), Query>>,
    pub loaded_paths: Vec<String>,
    pub warnings: Vec<String>,
}

impl CustomQueryRegistry {
    pub fn is_empty(&self) -> bool {
        self.overrides.is_empty()
            && self.extras.is_empty()
            && self.override_sources.is_empty()
            && self.extra_sources.is_empty()
    }

    /// Execute `f` with the best-matching custom query for `(lang, parse_lang, rel_path, ts_lang)`,
    /// safely compiling dialect variants (`.tsx`, `.mli`) on demand and caching them thread-safely.
    pub fn with_query<R>(
        &self,
        is_extra: bool,
        lang: LanguageId,
        parse_lang: LanguageId,
        rel_path: &str,
        ts_lang: &Language,
        f: impl FnOnce(&Query) -> R,
    ) -> Option<R> {
        let lower = rel_path.to_ascii_lowercase();
        let is_tsx = parse_lang == LanguageId::TypeScript && lower.ends_with(".tsx");
        let is_mli = parse_lang == LanguageId::OCaml && lower.ends_with(".mli");

        if !is_tsx && !is_mli {
            let map = if is_extra { &self.extras } else { &self.overrides };
            if let Some(q) = map.get(&lang).or_else(|| map.get(&parse_lang)) {
                return Some(f(q));
            }
            return None;
        }

        let sources = if is_extra {
            &self.extra_sources
        } else {
            &self.override_sources
        };
        let (resolved_lang, scm) = sources
            .get(&lang)
            .map(|s| (lang, s.as_str()))
            .or_else(|| sources.get(&parse_lang).map(|s| (parse_lang, s.as_str())))?;

        let cache_key = (resolved_lang, is_extra, is_tsx || is_mli);
        let mut guard = self.variant_cache.lock().ok()?;
        if !guard.contains_key(&cache_key) {
            match Query::new(ts_lang, scm) {
                Ok(q) => {
                    guard.insert(cache_key, q);
                }
                Err(err) => {
                    eprintln!(
                        "[vg-lang] warning: custom query for `{}` incompatible with `{}`: {}",
                        resolved_lang, rel_path, err
                    );
                    return None;
                }
            }
        }
        guard.get(&cache_key).map(f)
    }

    /// Load custom `.scm` files from `<dir>`:
    /// - `<lang>.scm` replaces built-in query for `<lang>`
    /// - `<lang>.extra.scm` runs alongside built-in query
    pub fn load_from_dir(dir: &Path) -> Self {
        let mut reg = Self::default();
        if !dir.is_dir() {
            return reg;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return reg;
        };
        let mut sorted: Vec<_> = entries.flatten().map(|e| e.path()).collect();
        sorted.sort();
        for path in sorted {
            if !path.is_file() {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let lower = fname.to_ascii_lowercase();
            let (is_extra, lang_key) = if let Some(stem) = lower.strip_suffix(".extra.scm") {
                (true, stem)
            } else if let Some(stem) = lower.strip_suffix(".scm") {
                (false, stem)
            } else {
                continue;
            };
            let lang = LanguageId::from_name(lang_key);
            if lang == LanguageId::Unknown {
                continue;
            }
            let Ok(scm) = fs::read_to_string(&path) else {
                continue;
            };
            let mut compiled_any = false;
            let default_res = compile_custom_query(lang, &scm);
            match default_res {
                Ok(query) => {
                    compiled_any = true;
                    if is_extra {
                        reg.extras.insert(lang, query);
                    } else {
                        reg.overrides.insert(lang, query);
                    }
                }
                Err(ref err) => {
                    // Try variant grammar (e.g. `.tsx` for TypeScript or `.mli` for OCaml)
                    let variant_path = match lang {
                        LanguageId::TypeScript => Some("variant.tsx"),
                        LanguageId::OCaml => Some("variant.mli"),
                        _ => None,
                    };
                    if let Some(vp) = variant_path.and_then(|p| tree_sitter_language(lang, p)) {
                        if Query::new(&vp, &scm).is_ok() {
                            compiled_any = true;
                        }
                    }
                    if !compiled_any {
                        let msg = format!(
                            "failed to compile custom query `{}` ({}): {}",
                            path.display(),
                            lang,
                            err
                        );
                        eprintln!("[vg-lang] warning: {msg}");
                        reg.warnings.push(msg);
                    }
                }
            }
            if compiled_any {
                if is_extra {
                    reg.extra_sources.insert(lang, scm);
                } else {
                    reg.override_sources.insert(lang, scm);
                }
                reg.loaded_paths
                    .push(path.to_string_lossy().replace('\\', "/"));
            }
        }
        reg
    }
}

/// Resolve the Tree-sitter `Language` for a given `LanguageId` and file path (e.g. `.tsx` vs `.ts`).
pub fn tree_sitter_language(lang: LanguageId, rel_path: &str) -> Option<Language> {
    let lower = rel_path.to_ascii_lowercase();
    match lang {
        LanguageId::Java => Some(tree_sitter_java::LANGUAGE.into()),
        LanguageId::TypeScript => {
            if lower.ends_with(".tsx") {
                Some(tree_sitter_typescript::LANGUAGE_TSX.into())
            } else {
                Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
            }
        }
        LanguageId::JavaScript | LanguageId::Vue => Some(tree_sitter_javascript::LANGUAGE.into()),
        LanguageId::Python | LanguageId::Jupyter => Some(tree_sitter_python::LANGUAGE.into()),
        LanguageId::Rust => Some(tree_sitter_rust::LANGUAGE.into()),
        LanguageId::Go => Some(tree_sitter_go::LANGUAGE.into()),
        LanguageId::C => Some(tree_sitter_c::LANGUAGE.into()),
        LanguageId::Cpp => Some(tree_sitter_cpp::LANGUAGE.into()),
        LanguageId::CSharp => Some(tree_sitter_c_sharp::LANGUAGE.into()),
        LanguageId::Php => Some(tree_sitter_php::LANGUAGE_PHP.into()),
        LanguageId::Ruby => Some(tree_sitter_ruby::LANGUAGE.into()),
        LanguageId::Kotlin => Some(tree_sitter_kotlin_ng::LANGUAGE.into()),
        LanguageId::Swift => Some(tree_sitter_swift::LANGUAGE.into()),
        LanguageId::Dart => Some(tree_sitter_dart::LANGUAGE.into()),
        LanguageId::Zig => Some(tree_sitter_zig::LANGUAGE.into()),
        LanguageId::ObjectiveC => Some(tree_sitter_objc::LANGUAGE.into()),
        LanguageId::Scala => Some(tree_sitter_scala::LANGUAGE.into()),
        LanguageId::Elixir => Some(tree_sitter_elixir::LANGUAGE.into()),
        LanguageId::Lua => Some(tree_sitter_lua::LANGUAGE.into()),
        LanguageId::Sql => Some(tree_sitter_sequel::LANGUAGE.into()),
        LanguageId::Bash => Some(tree_sitter_bash::LANGUAGE.into()),
        LanguageId::Hcl => Some(tree_sitter_hcl::LANGUAGE.into()),
        LanguageId::Solidity => Some(tree_sitter_solidity::LANGUAGE.into()),
        LanguageId::Haskell => Some(tree_sitter_haskell::LANGUAGE.into()),
        LanguageId::OCaml => {
            if lower.ends_with(".mli") {
                Some(tree_sitter_ocaml::LANGUAGE_OCAML_INTERFACE.into())
            } else {
                Some(tree_sitter_ocaml::LANGUAGE_OCAML.into())
            }
        }
        LanguageId::R => Some(tree_sitter_r::LANGUAGE.into()),
        LanguageId::Julia => Some(tree_sitter_julia::LANGUAGE.into()),
        LanguageId::Groovy => Some(tree_sitter_groovy::LANGUAGE.into()),
        LanguageId::Yaml => Some(tree_sitter_yaml::LANGUAGE.into()),
        LanguageId::Toml => Some(tree_sitter_toml_ng::LANGUAGE.into()),
        LanguageId::Json => Some(tree_sitter_json::LANGUAGE.into()),
        LanguageId::Html => Some(tree_sitter_html::LANGUAGE.into()),
        LanguageId::Css => Some(tree_sitter_css::LANGUAGE.into()),
        LanguageId::Fortran => Some(tree_sitter_fortran::LANGUAGE.into()),
        LanguageId::Erlang => Some(tree_sitter_erlang::LANGUAGE.into()),
        LanguageId::Pascal => Some(tree_sitter_pascal::LANGUAGE.into()),
        LanguageId::PowerShell => Some(tree_sitter_powershell::LANGUAGE.into()),
        LanguageId::Verilog => Some(tree_sitter_verilog::LANGUAGE.into()),
        LanguageId::Bsl => Some(tree_sitter_bsl::LANGUAGE.into()),
        LanguageId::CommonLisp => Some(tree_sitter_commonlisp::LANGUAGE_COMMONLISP.into()),
        LanguageId::Svelte => Some(tree_sitter_svelte_ng::LANGUAGE.into()),
        LanguageId::Nix => Some(tree_sitter_nix::LANGUAGE.into()),
        LanguageId::Make => Some(tree_sitter_make::LANGUAGE.into()),
        LanguageId::CMake => Some(tree_sitter_cmake::LANGUAGE.into()),
        LanguageId::Cobol
        | LanguageId::Markdown
        | LanguageId::Dockerfile
        | LanguageId::Perl
        | LanguageId::VbNet
        | LanguageId::Apex
        | LanguageId::Razor
        | LanguageId::Blade
        | LanguageId::Sln
        | LanguageId::Robot
        | LanguageId::Dm
        | LanguageId::Unknown => None,
    }
}

/// Return the built-in `.scm` query pack source for a `LanguageId`.
pub const fn builtin_query_scm(lang: LanguageId) -> &'static str {
    match lang {
        LanguageId::Java => JAVA_SCM,
        LanguageId::TypeScript => TYPESCRIPT_SCM,
        LanguageId::JavaScript => JAVASCRIPT_SCM,
        LanguageId::Python | LanguageId::Jupyter => PYTHON_SCM,
        LanguageId::Rust => RUST_SCM,
        LanguageId::Go => GO_SCM,
        LanguageId::C => C_SCM,
        LanguageId::Cpp => CPP_SCM,
        LanguageId::CSharp => CSHARP_SCM,
        LanguageId::Php => PHP_SCM,
        LanguageId::Ruby => RUBY_SCM,
        LanguageId::Kotlin => KOTLIN_SCM,
        LanguageId::Swift => SWIFT_SCM,
        LanguageId::Dart => DART_SCM,
        LanguageId::Zig => ZIG_SCM,
        LanguageId::ObjectiveC => OBJC_SCM,
        LanguageId::Scala => SCALA_SCM,
        LanguageId::Elixir => ELIXIR_SCM,
        LanguageId::Lua => LUA_SCM,
        LanguageId::Sql => SQL_SCM,
        LanguageId::Bash => BASH_SCM,
        LanguageId::Hcl => HCL_SCM,
        LanguageId::Solidity => SOLIDITY_SCM,
        LanguageId::Haskell => HASKELL_SCM,
        LanguageId::OCaml => OCAML_SCM,
        LanguageId::R => R_SCM,
        LanguageId::Julia => JULIA_SCM,
        LanguageId::Groovy => GROOVY_SCM,
        LanguageId::Yaml => YAML_SCM,
        LanguageId::Toml => TOML_SCM,
        LanguageId::Json => JSON_SCM,
        LanguageId::Html => HTML_SCM,
        LanguageId::Css => CSS_SCM,
        LanguageId::Fortran => FORTRAN_SCM,
        LanguageId::Erlang => ERLANG_SCM,
        LanguageId::Pascal => PASCAL_SCM,
        LanguageId::PowerShell => POWERSHELL_SCM,
        LanguageId::Verilog => VERILOG_SCM,
        LanguageId::Bsl => BSL_SCM,
        LanguageId::CommonLisp => COMMONLISP_SCM,
        LanguageId::Svelte => SVELTE_SCM,
        LanguageId::Nix => NIX_SCM,
        LanguageId::Make => MAKE_SCM,
        LanguageId::CMake => CMAKE_SCM,
        LanguageId::Vue => TYPESCRIPT_SCM,
        _ => "",
    }
}

/// Retrieve (or lazily compile once per process) the `CompiledLanguageSpec` for `lang` and `rel_path`.
pub fn compiled_spec(
    lang: LanguageId,
    rel_path: &str,
) -> Result<&'static CompiledLanguageSpec, VgError> {
    let lower = rel_path.to_ascii_lowercase();
    let is_tsx = lang == LanguageId::TypeScript && lower.ends_with(".tsx");
    let is_mli = lang == LanguageId::OCaml && lower.ends_with(".mli");

    macro_rules! cached_spec {
        ($cell:ident, $lid:expr, $ts_lang:expr, $scm:expr) => {{
            static $cell: OnceLock<Result<CompiledLanguageSpec, String>> = OnceLock::new();
            let res = $cell.get_or_init(|| {
                let ts_language: Language = $ts_lang;
                Query::new(&ts_language, $scm)
                    .map(|query| CompiledLanguageSpec {
                        language_id: $lid,
                        ts_language,
                        query_source: $scm,
                        query,
                    })
                    .map_err(|e| e.to_string())
            });
            match res {
                Ok(spec) => Ok(spec),
                Err(reason) => Err(VgError::QueryCompile {
                    language: $lid,
                    reason: reason.clone(),
                }),
            }
        }};
    }

    match lang {
        LanguageId::Java => cached_spec!(JAVA_SPEC, LanguageId::Java, tree_sitter_java::LANGUAGE.into(), JAVA_SCM),
        LanguageId::TypeScript if is_tsx => cached_spec!(TSX_SPEC, LanguageId::TypeScript, tree_sitter_typescript::LANGUAGE_TSX.into(), TYPESCRIPT_SCM),
        LanguageId::TypeScript | LanguageId::Vue => cached_spec!(TS_SPEC, LanguageId::TypeScript, tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(), TYPESCRIPT_SCM),
        LanguageId::JavaScript => cached_spec!(JS_SPEC, LanguageId::JavaScript, tree_sitter_javascript::LANGUAGE.into(), JAVASCRIPT_SCM),
        LanguageId::Python | LanguageId::Jupyter => cached_spec!(PY_SPEC, LanguageId::Python, tree_sitter_python::LANGUAGE.into(), PYTHON_SCM),
        LanguageId::Rust => cached_spec!(RS_SPEC, LanguageId::Rust, tree_sitter_rust::LANGUAGE.into(), RUST_SCM),
        LanguageId::Go => cached_spec!(GO_SPEC, LanguageId::Go, tree_sitter_go::LANGUAGE.into(), GO_SCM),
        LanguageId::C => cached_spec!(C_SPEC, LanguageId::C, tree_sitter_c::LANGUAGE.into(), C_SCM),
        LanguageId::Cpp => cached_spec!(CPP_SPEC, LanguageId::Cpp, tree_sitter_cpp::LANGUAGE.into(), CPP_SCM),
        LanguageId::CSharp => cached_spec!(CS_SPEC, LanguageId::CSharp, tree_sitter_c_sharp::LANGUAGE.into(), CSHARP_SCM),
        LanguageId::Php => cached_spec!(PHP_SPEC, LanguageId::Php, tree_sitter_php::LANGUAGE_PHP.into(), PHP_SCM),
        LanguageId::Ruby => cached_spec!(RB_SPEC, LanguageId::Ruby, tree_sitter_ruby::LANGUAGE.into(), RUBY_SCM),
        LanguageId::Kotlin => cached_spec!(KT_SPEC, LanguageId::Kotlin, tree_sitter_kotlin_ng::LANGUAGE.into(), KOTLIN_SCM),
        LanguageId::Swift => cached_spec!(SWIFT_SPEC, LanguageId::Swift, tree_sitter_swift::LANGUAGE.into(), SWIFT_SCM),
        LanguageId::Dart => cached_spec!(DART_SPEC, LanguageId::Dart, tree_sitter_dart::LANGUAGE.into(), DART_SCM),
        LanguageId::Zig => cached_spec!(ZIG_SPEC, LanguageId::Zig, tree_sitter_zig::LANGUAGE.into(), ZIG_SCM),
        LanguageId::ObjectiveC => cached_spec!(OBJC_SPEC, LanguageId::ObjectiveC, tree_sitter_objc::LANGUAGE.into(), OBJC_SCM),
        LanguageId::Scala => cached_spec!(SCALA_SPEC, LanguageId::Scala, tree_sitter_scala::LANGUAGE.into(), SCALA_SCM),
        LanguageId::Elixir => cached_spec!(ELIXIR_SPEC, LanguageId::Elixir, tree_sitter_elixir::LANGUAGE.into(), ELIXIR_SCM),
        LanguageId::Lua => cached_spec!(LUA_SPEC, LanguageId::Lua, tree_sitter_lua::LANGUAGE.into(), LUA_SCM),
        LanguageId::Sql => cached_spec!(SQL_SPEC, LanguageId::Sql, tree_sitter_sequel::LANGUAGE.into(), SQL_SCM),
        LanguageId::Bash => cached_spec!(BASH_SPEC, LanguageId::Bash, tree_sitter_bash::LANGUAGE.into(), BASH_SCM),
        LanguageId::Hcl => cached_spec!(HCL_SPEC, LanguageId::Hcl, tree_sitter_hcl::LANGUAGE.into(), HCL_SCM),
        LanguageId::Solidity => cached_spec!(SOL_SPEC, LanguageId::Solidity, tree_sitter_solidity::LANGUAGE.into(), SOLIDITY_SCM),
        LanguageId::Haskell => cached_spec!(HS_SPEC, LanguageId::Haskell, tree_sitter_haskell::LANGUAGE.into(), HASKELL_SCM),
        LanguageId::OCaml if is_mli => cached_spec!(MLI_SPEC, LanguageId::OCaml, tree_sitter_ocaml::LANGUAGE_OCAML_INTERFACE.into(), OCAML_INTERFACE_SCM),
        LanguageId::OCaml => cached_spec!(ML_SPEC, LanguageId::OCaml, tree_sitter_ocaml::LANGUAGE_OCAML.into(), OCAML_SCM),
        LanguageId::R => cached_spec!(R_SPEC, LanguageId::R, tree_sitter_r::LANGUAGE.into(), R_SCM),
        LanguageId::Julia => cached_spec!(JL_SPEC, LanguageId::Julia, tree_sitter_julia::LANGUAGE.into(), JULIA_SCM),
        LanguageId::Groovy => cached_spec!(GRV_SPEC, LanguageId::Groovy, tree_sitter_groovy::LANGUAGE.into(), GROOVY_SCM),
        LanguageId::Yaml => cached_spec!(YML_SPEC, LanguageId::Yaml, tree_sitter_yaml::LANGUAGE.into(), YAML_SCM),
        LanguageId::Toml => cached_spec!(TOML_SPEC, LanguageId::Toml, tree_sitter_toml_ng::LANGUAGE.into(), TOML_SCM),
        LanguageId::Json => cached_spec!(JSON_SPEC, LanguageId::Json, tree_sitter_json::LANGUAGE.into(), JSON_SCM),
        LanguageId::Html => cached_spec!(HTML_SPEC, LanguageId::Html, tree_sitter_html::LANGUAGE.into(), HTML_SCM),
        LanguageId::Css => cached_spec!(CSS_SPEC, LanguageId::Css, tree_sitter_css::LANGUAGE.into(), CSS_SCM),
        LanguageId::Fortran => cached_spec!(F90_SPEC, LanguageId::Fortran, tree_sitter_fortran::LANGUAGE.into(), FORTRAN_SCM),
        LanguageId::Erlang => cached_spec!(ERL_SPEC, LanguageId::Erlang, tree_sitter_erlang::LANGUAGE.into(), ERLANG_SCM),
        LanguageId::Pascal => cached_spec!(PAS_SPEC, LanguageId::Pascal, tree_sitter_pascal::LANGUAGE.into(), PASCAL_SCM),
        LanguageId::PowerShell => cached_spec!(PS1_SPEC, LanguageId::PowerShell, tree_sitter_powershell::LANGUAGE.into(), POWERSHELL_SCM),
        LanguageId::Verilog => cached_spec!(VLG_SPEC, LanguageId::Verilog, tree_sitter_verilog::LANGUAGE.into(), VERILOG_SCM),
        LanguageId::Bsl => cached_spec!(BSL_SPEC, LanguageId::Bsl, tree_sitter_bsl::LANGUAGE.into(), BSL_SCM),
        LanguageId::CommonLisp => cached_spec!(CL_SPEC, LanguageId::CommonLisp, tree_sitter_commonlisp::LANGUAGE_COMMONLISP.into(), COMMONLISP_SCM),
        LanguageId::Svelte => cached_spec!(SVELTE_SPEC, LanguageId::Svelte, tree_sitter_svelte_ng::LANGUAGE.into(), SVELTE_SCM),
        LanguageId::Nix => cached_spec!(NIX_SPEC, LanguageId::Nix, tree_sitter_nix::LANGUAGE.into(), NIX_SCM),
        LanguageId::Make => cached_spec!(MAKE_SPEC, LanguageId::Make, tree_sitter_make::LANGUAGE.into(), MAKE_SCM),
        LanguageId::CMake => cached_spec!(CMAKE_SPEC, LanguageId::CMake, tree_sitter_cmake::LANGUAGE.into(), CMAKE_SCM),
        other => Err(VgError::LanguageSetup {
            language: other,
            reason: format!("{} uses hybrid/structured extraction rather than direct tree-sitter", other.as_str()),
        }),
    }
}

/// Compile a user-provided custom `.scm` query string against a built-in `LanguageId`
/// (pluggable query pack extension API).
pub fn compile_custom_query(lang: LanguageId, scm: &str) -> Result<Query, VgError> {
    let ts_lang = tree_sitter_language(lang, "").ok_or_else(|| VgError::LanguageSetup {
        language: lang,
        reason: "no grammar registered".to_string(),
    })?;
    Query::new(&ts_lang, scm).map_err(|e| VgError::QueryCompile {
        language: lang,
        reason: e.to_string(),
    })
}

pub const JAVA_SCM: &str = r#"
(package_declaration (_) @name) @definition.package
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(enum_declaration name: (identifier) @name) @definition.enum
(record_declaration name: (identifier) @name) @definition.struct
(annotation_type_declaration name: (identifier) @name) @definition.annotation
(method_declaration name: (identifier) @name) @definition.method
(constructor_declaration name: (identifier) @name) @definition.constructor
(field_declaration declarator: (variable_declarator name: (identifier) @name)) @definition.field
(field_declaration declarator: (variable_declarator name: (identifier) @name value: (lambda_expression))) @definition.function
(import_declaration (_) @import.source) @import
(method_invocation name: (identifier) @call.name) @call
(object_creation_expression type: (type_identifier) @new.name) @new
(assignment_expression left: (field_access field: (identifier) @write.name)) @write
(field_access field: (identifier) @read.name) @read
"#;

pub const TYPESCRIPT_SCM: &str = r#"
(class_declaration name: (type_identifier) @name) @definition.class
(abstract_class_declaration name: (type_identifier) @name) @definition.class
(interface_declaration name: (type_identifier) @name) @definition.interface
(enum_declaration name: (identifier) @name) @definition.enum
(type_alias_declaration name: (type_identifier) @name) @definition.interface
(internal_module name: (identifier) @name) @definition.namespace
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(method_definition name: (property_identifier) @name) @definition.method
(method_signature name: (property_identifier) @name) @definition.method
(abstract_method_signature name: (property_identifier) @name) @definition.method
(public_field_definition name: (property_identifier) @name) @definition.property
(public_field_definition name: (property_identifier) @name value: (arrow_function)) @definition.method
(lexical_declaration (variable_declarator name: (identifier) @name value: (arrow_function))) @definition.function
(lexical_declaration (variable_declarator name: (identifier) @name value: (function_expression))) @definition.function
(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name value: (arrow_function)))) @definition.function
(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name value: (function_expression)))) @definition.function
(variable_declaration (variable_declarator name: (identifier) @name value: (arrow_function))) @definition.function
(pair key: (property_identifier) @name value: (arrow_function)) @definition.function
(pair key: (property_identifier) @name value: (function_expression)) @definition.function
(import_statement source: (string) @import.source) @import
(export_statement source: (string) @import.source) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (member_expression property: (property_identifier) @call.name)) @call
(new_expression constructor: (identifier) @new.name) @new
(assignment_expression left: (member_expression property: (property_identifier) @write.name)) @write
(member_expression property: (property_identifier) @read.name) @read
"#;

pub const JAVASCRIPT_SCM: &str = r#"
(class_declaration name: (identifier) @name) @definition.class
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(method_definition name: (property_identifier) @name) @definition.method
(field_definition property: (property_identifier) @name) @definition.property
(field_definition property: (property_identifier) @name value: (arrow_function)) @definition.method
(lexical_declaration (variable_declarator name: (identifier) @name value: (arrow_function))) @definition.function
(lexical_declaration (variable_declarator name: (identifier) @name value: (function_expression))) @definition.function
(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name value: (arrow_function)))) @definition.function
(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name value: (function_expression)))) @definition.function
(variable_declaration (variable_declarator name: (identifier) @name value: (arrow_function))) @definition.function
(variable_declaration (variable_declarator name: (identifier) @name value: (function_expression))) @definition.function
(pair key: (property_identifier) @name value: (arrow_function)) @definition.function
(pair key: (property_identifier) @name value: (function_expression)) @definition.function
(import_statement source: (string) @import.source) @import
(export_statement source: (string) @import.source) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (member_expression property: (property_identifier) @call.name)) @call
(new_expression constructor: (identifier) @new.name) @new
(assignment_expression left: (member_expression property: (property_identifier) @write.name)) @write
(member_expression property: (property_identifier) @read.name) @read
"#;

pub const PYTHON_SCM: &str = r#"
(class_definition name: (identifier) @name) @definition.class
(function_definition name: (identifier) @name) @definition.function
(expression_statement (assignment left: (identifier) @name right: (lambda))) @definition.function
(expression_statement (assignment left: (identifier) @name type: (type))) @definition.property
(import_statement name: (dotted_name) @import.source) @import
(import_statement name: (aliased_import name: (dotted_name) @import.source)) @import
(import_from_statement module_name: (dotted_name) @import.source) @import
(import_from_statement module_name: (relative_import) @import.source) @import
(call function: (identifier) @call.name) @call
(call function: (attribute attribute: (identifier) @call.name)) @call
(assignment left: (attribute attribute: (identifier) @write.name)) @write
(attribute attribute: (identifier) @read.name) @read
"#;

pub const RUST_SCM: &str = r#"
(mod_item name: (identifier) @name) @definition.module
(struct_item name: (type_identifier) @name) @definition.struct
(union_item name: (type_identifier) @name) @definition.struct
(enum_item name: (type_identifier) @name) @definition.enum
(trait_item name: (type_identifier) @name) @definition.trait
(type_item name: (type_identifier) @name) @definition.interface
(function_item name: (identifier) @name) @definition.function
(function_signature_item name: (identifier) @name) @definition.method
(field_declaration_list (field_declaration name: (field_identifier) @name) @definition.field)
(const_item name: (identifier) @name) @definition.constant
(static_item name: (identifier) @name) @definition.constant
(use_declaration argument: (_) @import.source) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (field_expression field: (field_identifier) @call.name)) @call
(call_expression function: (scoped_identifier name: (identifier) @call.name)) @call
(call_expression function: (generic_function function: (identifier) @call.name)) @call
(struct_expression name: (type_identifier) @new.name) @new
(assignment_expression left: (field_expression field: (field_identifier) @write.name)) @write
(field_expression field: (field_identifier) @read.name) @read
"#;

pub const GO_SCM: &str = r#"
(package_clause (package_identifier) @name) @definition.package
(type_declaration (type_spec name: (type_identifier) @name type: (struct_type)) @definition.struct)
(type_declaration (type_spec name: (type_identifier) @name type: (interface_type)) @definition.interface)
(function_declaration name: (identifier) @name) @definition.function
(method_declaration name: (field_identifier) @name) @definition.method
(method_elem name: (field_identifier) @name) @definition.method
(field_declaration_list (field_declaration name: (field_identifier) @name) @definition.field)
(const_declaration (const_spec name: (identifier) @name)) @definition.constant
(import_declaration (import_spec path: (interpreted_string_literal) @import.source)) @import
(import_declaration (import_spec_list (import_spec path: (interpreted_string_literal) @import.source))) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (selector_expression field: (field_identifier) @call.name)) @call
(composite_literal type: (type_identifier) @new.name) @new
(assignment_statement left: (expression_list (selector_expression field: (field_identifier) @write.name))) @write
(selector_expression field: (field_identifier) @read.name) @read
"#;

pub const C_SCM: &str = r#"
(struct_specifier name: (type_identifier) @name) @definition.struct
(type_definition type: (struct_specifier body: (field_declaration_list)) declarator: (type_identifier) @name) @definition.struct
(enum_specifier name: (type_identifier) @name) @definition.enum
(type_definition type: (enum_specifier body: (enumerator_list)) declarator: (type_identifier) @name) @definition.enum
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function
(declaration declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(field_declaration declarator: (field_identifier) @name) @definition.field
(preproc_function_def name: (identifier) @name) @definition.function
(preproc_include path: (_) @import.source) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (field_expression field: (field_identifier) @call.name)) @call
"#;

pub const CPP_SCM: &str = r#"
(namespace_definition name: (namespace_identifier) @name) @definition.namespace
(class_specifier name: (type_identifier) @name) @definition.class
(class_specifier name: (qualified_identifier) @name) @definition.class
(struct_specifier name: (type_identifier) @name) @definition.struct
(enum_specifier name: (type_identifier) @name) @definition.enum
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (function_declarator declarator: (qualified_identifier name: (identifier) @name))) @definition.method
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function
(field_declaration_list (function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @definition.method)
(field_declaration declarator: (function_declarator declarator: (field_identifier) @name)) @definition.method
(field_declaration declarator: (field_identifier) @name) @definition.field
(declaration declarator: (init_declarator declarator: (identifier) @name value: (lambda_expression))) @definition.function
(preproc_include path: (_) @import.source) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (field_expression field: (field_identifier) @call.name)) @call
(call_expression function: (qualified_identifier name: (identifier) @call.name)) @call
(new_expression type: (type_identifier) @new.name) @new
(assignment_expression left: (field_expression field: (field_identifier) @write.name)) @write
"#;

pub const CSHARP_SCM: &str = r#"
(namespace_declaration name: (identifier) @name) @definition.namespace
(namespace_declaration name: (qualified_name) @name) @definition.namespace
(file_scoped_namespace_declaration name: (identifier) @name) @definition.namespace
(file_scoped_namespace_declaration name: (qualified_name) @name) @definition.namespace
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(struct_declaration name: (identifier) @name) @definition.struct
(enum_declaration name: (identifier) @name) @definition.enum
(record_declaration name: (identifier) @name) @definition.class
(method_declaration name: (identifier) @name) @definition.method
(local_function_statement name: (identifier) @name) @definition.function
(constructor_declaration name: (identifier) @name) @definition.constructor
(property_declaration name: (identifier) @name) @definition.property
(variable_declarator (identifier) @name (lambda_expression)) @definition.function
(using_directive (qualified_name) @import.source) @import
(using_directive (identifier) @import.source) @import
(invocation_expression function: (identifier) @call.name) @call
(invocation_expression function: (member_access_expression name: (identifier) @call.name)) @call
(object_creation_expression type: (identifier) @new.name) @new
(assignment_expression left: (member_access_expression name: (identifier) @write.name)) @write
(member_access_expression name: (identifier) @read.name) @read
"#;

pub const PHP_SCM: &str = r#"
(namespace_definition name: (namespace_name) @name) @definition.namespace
(class_declaration name: (name) @name) @definition.class
(interface_declaration name: (name) @name) @definition.interface
(trait_declaration name: (name) @name) @definition.trait
(enum_declaration name: (name) @name) @definition.enum
(function_definition name: (name) @name) @definition.function
(method_declaration name: (name) @name) @definition.method
(property_declaration (property_element (variable_name (name) @name))) @definition.property
(assignment_expression left: (variable_name) @name right: (arrow_function)) @definition.function
(assignment_expression left: (variable_name) @name right: (anonymous_function)) @definition.function
(namespace_use_declaration (namespace_use_clause (qualified_name) @import.source)) @import
(function_call_expression function: (name) @call.name) @call
(member_call_expression name: (name) @call.name) @call
(nullsafe_member_call_expression name: (name) @call.name) @call
(scoped_call_expression name: (name) @call.name) @call
(object_creation_expression (name) @new.name) @new
(assignment_expression left: (member_access_expression name: (name) @write.name)) @write
(member_access_expression name: (name) @read.name) @read
"#;

pub const RUBY_SCM: &str = r#"
(module name: (constant) @name) @definition.module
(module name: (scope_resolution) @name) @definition.module
(class name: (constant) @name) @definition.class
(class name: (scope_resolution) @name) @definition.class
(method name: (identifier) @name) @definition.method
(singleton_method name: (identifier) @name) @definition.method
(assignment left: (constant) @name) @definition.constant
(assignment left: (identifier) @name right: (lambda)) @definition.function
(call method: (identifier) @call.name) @call
"#;

pub const KOTLIN_SCM: &str = r#"
(package_header (qualified_identifier) @name) @definition.package
(class_declaration "interface" (identifier) @name) @definition.interface
(class_declaration "class" (identifier) @name) @definition.class
(object_declaration (identifier) @name) @definition.class
(function_declaration (identifier) @name) @definition.function
(property_declaration (variable_declaration (identifier) @name)) @definition.property
(import (qualified_identifier) @import.source) @import
(call_expression (identifier) @call.name) @call
(call_expression (navigation_expression (identifier) @call.name)) @call
"#;

pub const SWIFT_SCM: &str = r#"
(class_declaration "class" name: (type_identifier) @name) @definition.class
(class_declaration "struct" name: (type_identifier) @name) @definition.struct
(class_declaration "enum" name: (type_identifier) @name) @definition.enum
(class_declaration "actor" name: (type_identifier) @name) @definition.class
(protocol_declaration name: (type_identifier) @name) @definition.interface
(function_declaration name: (simple_identifier) @name) @definition.function
(protocol_function_declaration name: (simple_identifier) @name) @definition.method
(init_declaration) @definition.constructor
(property_declaration (pattern (simple_identifier) @name)) @definition.property
(import_declaration (identifier (simple_identifier) @import.source)) @import
(call_expression (simple_identifier) @call.name) @call
(call_expression (navigation_expression (navigation_suffix (simple_identifier) @call.name))) @call
"#;

pub const DART_SCM: &str = r#"
(class_declaration name: (identifier) @name) @definition.class
(mixin_declaration (identifier) @name) @definition.trait
(extension_declaration name: (identifier) @name) @definition.class
(extension_type_declaration name: (extension_type_name (identifier) @name)) @definition.class
(enum_declaration name: (identifier) @name) @definition.enum
(type_alias (type_identifier) @name) @definition.interface
(function_declaration signature: (function_signature name: (identifier) @name)) @definition.function
(method_signature (function_signature name: (identifier) @name)) @definition.method
(method_signature (getter_signature name: (identifier) @name)) @definition.property
(method_signature (setter_signature name: (identifier) @name)) @definition.property
(constructor_signature name: (identifier) @name) @definition.constructor
(factory_constructor_signature name: (identifier) @name) @definition.constructor
(import_or_export (library_import (import_specification (configurable_uri) @import.source))) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (member_expression property: (identifier) @call.name)) @call
(new_expression type: (type (type_identifier) @new.name)) @new
(constructor_invocation type: (type_identifier) @new.name) @new
"#;

pub const ZIG_SCM: &str = r#"
(function_declaration name: (identifier) @name) @definition.function
(variable_declaration (identifier) @name (struct_declaration)) @definition.struct
(variable_declaration (identifier) @name (enum_declaration)) @definition.enum
(variable_declaration (identifier) @name (union_declaration)) @definition.struct
(variable_declaration (identifier) @name (opaque_declaration)) @definition.struct
((container_field name: (identifier) @name) @definition.field (#not-eq? @name ""))
(test_declaration (string) @name) @definition.function
(variable_declaration "const" . (identifier) @name) @definition.constant
((builtin_function (builtin_identifier) @builtin (arguments (string) @import.source)) (#eq? @builtin "@import")) @import
(call_expression function: (identifier) @call.name) @call
(call_expression function: (field_expression member: (identifier) @call.name)) @call
"#;

pub const OBJC_SCM: &str = r#"
(class_interface . (identifier) @name) @definition.class
(class_implementation . (identifier) @name) @definition.class
(protocol_declaration . (identifier) @name) @definition.interface
(struct_specifier name: (type_identifier) @name body: (field_declaration_list)) @definition.struct
(enum_specifier name: (type_identifier) @name) @definition.enum
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function
(method_declaration (identifier) @name) @definition.method
(method_definition (identifier) @name) @definition.method
(module_import path: (_) @import.source) @import
(preproc_include path: (_) @import.source) @import
(call_expression function: (identifier) @call.name) @call
(message_expression method: (identifier) @call.name) @call
"#;

pub const SCALA_SCM: &str = r#"
(package_clause name: (package_identifier) @name) @definition.package
(class_definition name: (identifier) @name) @definition.class
(trait_definition name: (identifier) @name) @definition.trait
(object_definition name: (identifier) @name) @definition.module
(enum_definition name: (identifier) @name) @definition.enum
(type_definition name: (type_identifier) @name) @definition.interface
(function_definition name: (identifier) @name) @definition.function
(function_declaration name: (identifier) @name) @definition.method
(val_definition pattern: (identifier) @name) @definition.constant
(import_declaration) @import.source
(call_expression function: (identifier) @call.name) @call
(call_expression function: (field_expression field: (identifier) @call.name)) @call
"#;

pub const ELIXIR_SCM: &str = r#"
(call
  target: (identifier) @kw
  (arguments (alias) @name)
  (#any-of? @kw "defmodule" "defprotocol" "defimpl")) @definition.module
(call
  target: (identifier) @kw
  (arguments
    [
      (identifier) @name
      (call target: (identifier) @name)
      (binary_operator left: (call target: (identifier) @name) operator: "when")
    ])
  (#any-of? @kw "def" "defp" "defdelegate" "defguard" "defmacro" "defn")) @definition.function
(call
  target: (identifier) @kw
  (arguments (alias) @import.source)
  (#any-of? @kw "alias" "import" "require" "use")) @import
(call target: (identifier) @call.name) @call
(call target: (dot right: (identifier) @call.name)) @call
"#;

pub const LUA_SCM: &str = r#"
(function_declaration name: (identifier) @name) @definition.function
(function_declaration name: (dot_index_expression field: (identifier) @name)) @definition.function
(function_declaration name: (method_index_expression method: (identifier) @name)) @definition.method
(assignment_statement
  (variable_list . name: (identifier) @name)
  (expression_list . value: (function_definition))) @definition.function
(table_constructor (field name: (identifier) @name value: (function_definition))) @definition.method
(function_call name: (identifier) @call.name) @call
(function_call name: (dot_index_expression field: (identifier) @call.name)) @call
(function_call name: (method_index_expression method: (identifier) @call.name)) @call
"#;

pub const SQL_SCM: &str = r#"
(create_table (object_reference name: (identifier) @name)) @definition.struct
(create_view (object_reference name: (identifier) @name)) @definition.interface
(create_function (object_reference name: (identifier) @name)) @definition.function
(create_procedure (object_reference name: (identifier) @name)) @definition.function
(invocation (object_reference name: (identifier) @call.name)) @call
"#;

pub const BASH_SCM: &str = r#"
(function_definition name: (word) @name) @definition.function
(variable_assignment name: (variable_name) @name) @definition.variable
(command name: (command_name (word) @call.name)) @call
"#;

pub const HCL_SCM: &str = r#"
(block . (identifier) @name) @definition.module
(attribute (identifier) @name) @definition.property
(function_call (identifier) @call.name) @call
"#;

pub const SOLIDITY_SCM: &str = r#"
(contract_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(library_declaration name: (identifier) @name) @definition.module
(struct_declaration name: (identifier) @name) @definition.struct
(enum_declaration name: (identifier) @name) @definition.enum
(event_definition name: (identifier) @name) @definition.annotation
(function_definition name: (identifier) @name) @definition.method
(modifier_definition name: (identifier) @name) @definition.function
(import_directive import_name: (_) @import.source) @import
(call_expression (expression (identifier) @call.name)) @call
(call_expression (expression (member_expression property: (identifier) @call.name))) @call
"#;

pub const HASKELL_SCM: &str = r#"
(header module: (module) @name) @definition.module
(class name: (_) @name) @definition.interface
(data_type name: (_) @name) @definition.struct
(newtype name: (_) @name) @definition.struct
(function name: (_) @name) @definition.function
(import module: (_) @import.source) @import
(apply function: (variable) @call.name) @call
"#;

pub const OCAML_SCM: &str = r#"
(module_definition (module_binding (module_name) @name)) @definition.module
(module_type_definition (module_type_name) @name) @definition.interface
(class_definition (class_binding (class_name) @name)) @definition.class
(method_definition (method_name) @name) @definition.method
(value_definition (let_binding pattern: (value_name) @name)) @definition.function
(type_definition (type_binding name: (type_constructor) @name)) @definition.struct
(open_module module: (_) @import.source) @import
(application_expression function: (value_path (value_name) @call.name)) @call
"#;

pub const OCAML_INTERFACE_SCM: &str = r#"
(module_type_definition (module_type_name) @name) @definition.interface
(value_specification (value_name) @name) @definition.function
(type_definition (type_binding name: (type_constructor) @name)) @definition.struct
(open_module module: (_) @import.source) @import
"#;

pub const R_SCM: &str = r#"
(binary_operator lhs: (identifier) @name operator: "<-" rhs: (function_definition)) @definition.function
(binary_operator lhs: (identifier) @name operator: "=" rhs: (function_definition)) @definition.function
(call function: (identifier) @call.name) @call
(call function: (namespace_operator rhs: (identifier) @call.name)) @call
"#;

pub const JULIA_SCM: &str = r#"
(module_definition name: (identifier) @name) @definition.module
(struct_definition (type_head (identifier) @name)) @definition.struct
(function_definition (signature (call_expression (identifier) @name))) @definition.function
(assignment (call_expression (identifier) @name)) @definition.function
(import_statement) @import.source
(call_expression (identifier) @call.name) @call
(call_expression (field_expression (identifier) @call.name)) @call
"#;

pub const GROOVY_SCM: &str = r#"
(package_declaration (scoped_identifier) @name) @definition.package
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(enum_declaration name: (identifier) @name) @definition.enum
(method_declaration name: (identifier) @name) @definition.method
(function_definition name: (identifier) @name) @definition.function
(import_declaration (scoped_identifier) @import.source) @import
(method_invocation name: (identifier) @call.name) @call
(object_creation_expression type: (type_identifier) @new.name) @new
"#;

pub const YAML_SCM: &str = r#"
(block_mapping_pair key: (_) @name) @definition.property
"#;

pub const TOML_SCM: &str = r#"
(table (_) @name) @definition.module
(pair (_) @name) @definition.property
"#;

pub const JSON_SCM: &str = r#"
(pair key: (string) @name) @definition.property
"#;

pub const HTML_SCM: &str = r#"
(element (start_tag (tag_name) @name)) @definition.module
(element (self_closing_tag (tag_name) @name)) @definition.module
"#;

pub const CSS_SCM: &str = r#"
(rule_set (selectors) @name) @definition.class
(import_statement (_) @import.source) @import
(call_expression (function_name) @call.name) @call
"#;

pub const FORTRAN_SCM: &str = r#"
(program_statement (name) @name) @definition.module
(module_statement (name) @name) @definition.module
(derived_type_statement (type_name) @name) @definition.struct
(function_statement (name) @name) @definition.function
(subroutine_statement (name) @name) @definition.function
(use_statement (module_name) @import.source) @import
(include_statement (filename) @import.source) @import
(call_expression (identifier) @call.name) @call
(subroutine_call (identifier) @call.name) @call
"#;

pub const ERLANG_SCM: &str = r#"
(module_attribute name: (atom) @name) @definition.module
(function_clause name: (atom) @name) @definition.function
(import_attribute module: (atom) @import.source) @import
(call expr: (atom) @call.name) @call
(call expr: (remote fun: (atom) @call.name)) @call
"#;

pub const PASCAL_SCM: &str = r#"
(declType name: (identifier) @name type: (declClass)) @definition.class
(declType name: (identifier) @name) @definition.struct
(declProc name: (identifier) @name) @definition.function
(declUses (moduleName) @import.source) @import
(exprCall entity: (identifier) @call.name) @call
(exprCall entity: (exprDot rhs: (identifier) @call.name)) @call
"#;

pub const POWERSHELL_SCM: &str = r#"
(class_statement (simple_name) @name) @definition.class
(enum_statement (simple_name) @name) @definition.enum
(function_statement (function_name) @name) @definition.function
(class_method_definition (simple_name) @name) @definition.method
(command command_name: (command_name) @call.name) @call
"#;

pub const VERILOG_SCM: &str = r#"
(module_declaration (module_header (simple_identifier) @name)) @definition.module
(class_declaration (class_identifier) @name) @definition.class
(function_declaration (function_body_declaration (function_identifier) @name)) @definition.function
(task_declaration (task_body_declaration (task_identifier) @name)) @definition.function
(module_instantiation (simple_identifier) @new.name) @new
"#;

pub const BSL_SCM: &str = r#"
(procedure_definition name: (identifier) @name) @definition.function
(function_definition name: (identifier) @name) @definition.function
(method_call name: (identifier) @call.name) @call
"#;

pub const COMMONLISP_SCM: &str = r#"
(defun_header function_name: (sym_lit) @name) @definition.function
"#;

pub const SVELTE_SCM: &str = r#"
(element (start_tag (tag_name) @name)) @definition.module
(element (self_closing_tag (tag_name) @name)) @definition.module
"#;

pub const NIX_SCM: &str = r#"
(binding attrpath: (attrpath attr: (identifier) @name)) @definition.property
(binding attrpath: (attrpath attr: (identifier) @name) expression: (function_expression)) @definition.function
(apply_expression function: (variable_expression name: (identifier) @call.name)) @call
"#;

pub const MAKE_SCM: &str = r#"
(rule (targets) @name) @definition.function
(variable_assignment name: (_) @name) @definition.constant
(include_directive filenames: (_) @import.source) @import
(function_call function: (_) @call.name) @call
"#;

pub const CMAKE_SCM: &str = r#"
(function_def (function_command (argument_list . (argument) @name))) @definition.function
(macro_def (macro_command (argument_list . (argument) @name))) @definition.function
(normal_command (identifier) @call.name) @call
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_builtin_tree_sitter_queries_compile_cleanly() {
        let mut compiled_count = 0usize;
        let mut failures: Vec<String> = Vec::new();
        for &lang in LanguageId::ALL_SUPPORTED {
            if tree_sitter_language(lang, "test.ts").is_some() {
                if let Err(e) = compiled_spec(
                    lang,
                    match lang {
                        LanguageId::TypeScript => "Component.tsx",
                        LanguageId::OCaml => "sig.mli",
                        _ => "sample.src",
                    },
                ) {
                    failures.push(format!("{lang}: {e}"));
                } else {
                    compiled_count += 1;
                }
                if lang == LanguageId::TypeScript {
                    if let Err(e) = compiled_spec(lang, "app.ts") {
                        failures.push(format!("ts: {e}"));
                    }
                }
                if lang == LanguageId::OCaml {
                    if let Err(e) = compiled_spec(lang, "impl.ml") {
                        failures.push(format!("ocaml.ml: {e}"));
                    }
                }
            }
        }
        assert!(
            failures.is_empty(),
            "Query compilation failures:\n{}",
            failures.join("\n")
        );
        assert!(
            compiled_count >= 42,
            "expected >=42 native tree-sitter specs, got {compiled_count}"
        );
    }

    #[test]
    fn custom_query_registry_handles_tsx_variants_and_records_warnings() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("typescript.extra.scm"),
            "(jsx_opening_element name: (identifier) @name) @definition.class\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("python.extra.scm"), "(invalid_node_xyz @name)\n").unwrap();

        let reg = CustomQueryRegistry::load_from_dir(dir.path());
        assert_eq!(reg.warnings.len(), 1);
        assert!(reg.warnings[0].contains("python.extra.scm"));
        assert!(reg.extra_sources.contains_key(&LanguageId::TypeScript));

        let tsx_spec = compiled_spec(LanguageId::TypeScript, "Component.tsx").unwrap();
        let ran = reg.with_query(
            true,
            LanguageId::TypeScript,
            LanguageId::TypeScript,
            "Component.tsx",
            &tsx_spec.ts_language,
            |q| q.capture_names().contains(&"definition.class"),
        );
        assert_eq!(ran, Some(true));
    }
}
