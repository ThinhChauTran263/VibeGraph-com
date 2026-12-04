# VibeGraph `--pdg` & Taint Tracking Showcase Corpus

Minimal polyglot fixture (`TypeScript`, `Python`, `Java`) used to test and demonstrate:
- Intra-procedural Control-Flow Graph (`BasicBlock`s), Post-Dominators, Control Dependence (`CDG`), and Reaching Definitions
- Inter-procedural Source-to-Sink Taint Tracking (`SQL Injection`, `Command Injection`, `Path Traversal`)
- Kind-specific Sanitizer Kills (`DOMPurify.sanitize` for XSS in `handler.ts`, `html.escape` in `worker.py`)
