/**
 * Lightweight, zero-dependency, XSS-safe syntax highlighter for CodeViewerModal.
 *
 * Escapes all HTML first, then tokenizes comments, strings, annotations, numbers,
 * language keywords, and PascalCase type identifiers into `.vg-tok-*` spans.
 */

const KEYWORDS = new Set([
  // Java / Kotlin / C# / TS / JS / Rust / Python / Go
  'abstract', 'as', 'async', 'await', 'bool', 'boolean', 'break', 'byte', 'case', 'catch',
  'char', 'class', 'const', 'continue', 'crate', 'def', 'default', 'defer', 'delete', 'do',
  'double', 'dyn', 'elif', 'else', 'enum', 'export', 'extends', 'extern', 'false', 'final',
  'finally', 'float', 'fn', 'for', 'from', 'fun', 'func', 'function', 'go', 'if', 'impl',
  'implements', 'import', 'in', 'instanceof', 'int', 'interface', 'is', 'let', 'long', 'loop',
  'match', 'mod', 'mut', 'new', 'nil', 'None', 'null', 'object', 'override', 'package', 'pass',
  'private', 'protected', 'pub', 'public', 'raise', 'readonly', 'record', 'ref', 'return',
  'sealed', 'select', 'self', 'Self', 'short', 'static', 'struct', 'super', 'switch',
  'synchronized', 'this', 'throw', 'throws', 'trait', 'true', 'True', 'False', 'try', 'type',
  'typeof', 'undefined', 'unsafe', 'use', 'val', 'var', 'void', 'volatile', 'where', 'while',
  'with', 'yield', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'JOIN',
  'ORDER', 'GROUP', 'BY', 'CREATE', 'TABLE', 'ALTER', 'INDEX',
])

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(@[A-Za-z_][A-Za-z0-9_]*|#\[[^\]]+\])|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[fFlLuU]?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g

export function highlightCodeLine(line: string, language?: string | null): string {
  if (!line) return ' '
  const lang = (language || '').toLowerCase()
  const hashComments = ['python', 'py', 'yaml', 'yml', 'toml', 'bash', 'sh', 'ruby', 'rb', 'dockerfile', 'properties'].includes(lang)

  let out = ''
  let lastIndex = 0
  TOKEN_RE.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(line.slice(lastIndex, match.index))
    }

    const [full, comment, str, anno, num, ident] = match
    if (comment) {
      if (comment.startsWith('#') && !hashComments) {
        out += escapeHtml(comment)
      } else {
        out += `<span class="vg-tok-comment">${escapeHtml(comment)}</span>`
      }
    } else if (str) {
      out += `<span class="vg-tok-str">${escapeHtml(str)}</span>`
    } else if (anno) {
      out += `<span class="vg-tok-anno">${escapeHtml(anno)}</span>`
    } else if (num) {
      out += `<span class="vg-tok-num">${escapeHtml(num)}</span>`
    } else if (ident) {
      if (KEYWORDS.has(ident)) {
        out += `<span class="vg-tok-kw">${escapeHtml(ident)}</span>`
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(ident) && ident.length > 1) {
        out += `<span class="vg-tok-type">${escapeHtml(ident)}</span>`
      } else if (line[TOKEN_RE.lastIndex] === '(') {
        out += `<span class="vg-tok-fn">${escapeHtml(ident)}</span>`
      } else {
        out += escapeHtml(ident)
      }
    } else {
      out += escapeHtml(full)
    }
    lastIndex = TOKEN_RE.lastIndex
  }

  if (lastIndex < line.length) {
    out += escapeHtml(line.slice(lastIndex))
  }
  return out || ' '
}
