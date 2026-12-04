# Grapuco Graph Technology Research

**Date:** 2026-08-28  
**Scope:** Read-only inspection of the Grapuco account supplied by the user, public Grapuco documentation, downloaded frontend bundles, and comparison with the current VibeGraph frontend.

## Executive findings

- Grapuco's repository graph is a 2D HTML Canvas renderer built around `ForceGraph2D`/`force-graph` and D3 force simulation. It is not Sigma.js/WebGL for the main repository graph.
- The graph is made visually readable with device-pixel-ratio-aware Canvas scaling, a 1 CSS-pixel baseline edge, a 1.5 CSS-pixel focused edge, alpha hierarchy, edge-label culling, and delayed label reveal. Thinness alone is not the trick.
- Grapuco does not appear to use a hard 10,000-node renderer cap. It paginates architecture data in groups of 500 and merges the result before running layout. The tested `VibeGraph-com` graph rendered 6,668 nodes and 20,962 edges; `fatc-Grocery-Store` rendered 2,020 nodes and 5,402 edges.
- The apparent initial loading delay is material: the repository page must fetch schema, then many paginated group requests, then compute a synchronous 300-tick layout before calling `zoomToFit`.
- The current VibeGraph WebGL edge floor is not numerically comparable to Grapuco's Canvas width. A `2.2px` Sigma floor can look cleaner than a `1.1px` subpixel line because WebGL anti-aliasing and coverage differ from DPR-scaled Canvas rasterization.

## 1. Evidence collected

### Directly observed in Grapuco

The authenticated dashboard exposed these repository records:

| Repository | UI result | Nodes | Edges | Language |
|---|---:|---:|---:|---|
| `VibeGraph-com` | Ready | 6,668 | 20,962 | Java |
| `fatc-Grocery-Store` | Ready | 2,020 | 5,402 | JavaScript |

The graph canvas on both pages measured approximately `1120 x 801` CSS pixels and `1511 x 1081` physical pixels at `devicePixelRatio = 1.35`.

The VibeGraph-com schema returned:

- 12,850 total nodes in the schema (`CodeElement 6,271`, `Method 3,764`, `File 828`, `Class 663`, `Function 547`, `Interface 206`, `DataFlow 154`, `Constructor 147`, `APIEndpoint 122`, `DBModel 73`, `Process 44`, `Enum 26`, `EventChannel 4`, `Project 1).
- 20,964 schema edges: `CALLS 8,403`, `DEFINES 5,432`, `HAS_METHOD 3,830`, `IMPORTS 2,209`, `STEP_IN_FLOW 641`, `STEP_IN_PROCESS 155`, `HANDLES_ROUTE 126`, `IMPLEMENTS 55`, `WRITES_TO_DB 44`, `EXTENDS 42`, `READS_FROM_DB 23`, `PUBLISHES_EVENT 4`.
- The rendered view intentionally excludes some schema categories such as `Project`, `Process`, and `Community`, and the final UI count was 6,668 nodes / 20,962 edges.

### Network/API behavior

Observed read-only endpoints:

```text
GET /repository/status/{repositoryId}
GET /graph/schema/{repositoryId}
GET /graph/architecture/{repositoryId}?group={type}&skip={offset}&limit=500
GET /repository/{repositoryId}/embedding-status
GET /repository/{repositoryId}/data-flows?skip={offset}&limit=30
GET /graph/search?q={query}&repoId={repositoryId}
GET /graph/{nodeId}/dependencies
GET /repository/{repositoryId}/data-flows/{flowId}
```

Architecture requests are grouped by node type and paged in batches of 500. For `VibeGraph-com`, examples of group totals were:

| Group | Total in group | Pages requested |
|---|---:|---:|
| `CodeElement` | 6,271 | 0, 500, then more pages during the full load |
| `Method` | 3,764 | 0, 500, then more pages during the full load |
| `File` | 828 | 0, 500 |
| `Class` | 663 | 0, 500 |
| `Function` | 547 | 0, 500 |
| `Interface` | 206 | 0 |
| `DataFlow` | 154 | 0 |
| `Constructor` | 147 | 0 |

The page merges nodes by ID and edges by a source/type/target key before layout. This prevents duplicate rows returned across type pages from becoming duplicate visual nodes.

## 2. Repository graph renderer

### Renderer identity

The downloaded Grapuco bundles contain the `ForceGraph2D` implementation and the following properties:

- HTML Canvas 2D rendering.
- D3 force simulation.
- Custom `nodeCanvasObject` and `linkCanvasObject` callbacks.
- `linkCanvasObjectMode: "after"` so labels/custom decorations are drawn after the base line.
- `linkDirectionalArrowRelPos: 0.9` for directed-edge arrows.
- A shadow canvas with encoded colors for pointer hit-testing.

The bundle's Canvas setup explicitly multiplies `canvas.width`/`canvas.height` by `window.devicePixelRatio`, sets CSS dimensions separately, and scales the 2D context. This is the main reason a nominal 1px CSS edge remains continuous on a DPR 1.35 display.

### Node sizing

Observed node value mapping in the repository graph:

```text
Directory / Folder: 25
Module / File:      20
Class / Interface / Enum: 16
Function / Method:  12
Variable / Property: 5
Other:              8
```

The renderer uses a radius-like value based on `max(3 * val, 10)`. The hit-test canvas uses the same enlarged radius, making small nodes easier to select than their visible fill alone suggests.

### Edge drawing

The observed repository configuration is:

```text
normal edge width:  1 CSS px
focused edge width: 1.5 CSS px
normal edge alpha:  roughly 0x80 when no focus, lower when dimmed
focused edge alpha: roughly 0xCC
unrelated alpha:    roughly 0x15 (or rgba(..., 0.05))
arrow position:     0.9 along the edge
```

Parallel edges receive alternating curvature around `+/-0.2`, preventing several relationships between the same endpoints from becoming one indistinguishable line.

Edge labels are separate Canvas text draws. They are only drawn when `globalScale > 0.25` and the edge is relevant to the active focus set. The labels use JetBrains Mono and a minimum visual font size near 6px after zoom compensation. This is an important density control: Grapuco keeps the line layer cheap and uses labels only when the graph has enough screen space.

### Layout algorithm

The repository graph bundle and the VibeGraph layout notes match this measured recipe:

```text
forceManyBody().strength(-3000).distanceMax(5000)
forceCollide(n => max(3 * (n.val || 8), 10) + 100)
forceLink(links).id(d => d.id).distance(150)
forceCenter(0, 0).strength(0.02)
alphaDecay(0.02)
velocityDecay(0.3)
stop()
tick() 300 times synchronously
pin node coordinates with fx/fy
zoomToFit(400, 80)
```

For repository graphs, Grapuco uses `warmupTicks: 0` and `cooldownTicks: 0` because the 300 ticks are computed before the interactive engine is exposed. After the nodes are pinned, the graph is effectively static until a rebuild or interaction changes it.

The base `force-graph` library also sets an initial zoom approximately as `4 / cbrt(nodeCount)` and supports `zoomToFit` after layout. That explains why a larger graph opens farther out and why the first fit view can show a very dense center.

## 3. Why Grapuco edges look sharper than VibeGraph at 1.1px

The two values are not equivalent:

| Property | Grapuco | VibeGraph |
|---|---|---|
| Main renderer | Canvas 2D | Sigma WebGL |
| Width strategy | 1 / 1.5 CSS px | tiny edge attribute plus a minimum screen-pixel floor |
| DPR handling | Canvas physical backing store is multiplied by DPR | WebGL rasterization / anti-aliasing rules |
| Density strategy | alpha dimming, focus neighborhood, label culling | reducer visibility, edge floor, focus reducers |
| Current observed floor | ~1px normal, ~1.5px focused | configured around 2.2px in the tested build; runtime default is 1.8px |

At DPR 1.35, a 1 CSS-pixel Canvas stroke covers about 1.35 physical pixels and is rasterized directly by the 2D context. A 1.1px WebGL line can land on a fractional coverage pattern and look grey, broken, or dotted. Raising it to 2.2px gives the fragment shader enough coverage to look continuous, but it is visually heavier. Therefore, lowering VibeGraph's floor alone cannot reproduce Grapuco's appearance.

## 4. Graph-size behavior and the 10,000-node question

### Grapuco

No hard 10,000-node renderer cap was found in the public bundle or in the tested repository page. The frontend retrieves each group in pages of 500, merges the graph, then computes the layout. That means the practical limit is determined by:

- response size and browser memory;
- JavaScript object/Map overhead;
- the synchronous 300-tick force computation;
- Canvas redraw cost for all visible links;
- hit-testing shadow-canvas work;
- label and interaction work.

The tested 6,668-node / 20,962-edge graph did render, but it required waiting for all group pages and layout. “No hard cap” must not be interpreted as “unbounded and always fast.”

### VibeGraph

The current frontend has `VITE_GRAPH_SAFE_NODE_LIMIT=10000`. The cap is applied after baseline and deep data are merged. If the graph exceeds the limit, the adapter retains nodes using type priority, degree, and stable ID ordering. Exactly 10,000 nodes therefore render; above 10,000 the view is intentionally reduced rather than allowing an uncontrolled browser freeze.

The current `GraphCanvas.vue` also forces edges visible for graphs over 5,000 nodes. This is the opposite of the most useful density behavior for a large fit view: it preserves relationship completeness, but produces the initial hairball the user has been seeing.

## 5. Grapuco interaction and information architecture

The repository page is organized around four modes:

- **Filters:** toggle node and edge categories; noisy utility areas can be hidden.
- **Explorer:** select a node and inspect its properties, outgoing calls, and dependencies.
- **Flows:** choose a detected execution flow and highlight the route-to-database chain.
- **Search:** exact graph search by symbol name across the repository.

The focus model is more important than the raw graph count. Once a node/flow is selected, active relationships become opaque and bright while unrelated content is strongly dimmed. That permits a 1px background edge without losing readability for the selected neighborhood.

The graph also uses a “Rendering graph...” overlay until the layout/render pipeline has completed. This is preferable to showing a half-laid-out graph that appears broken.

## 6. Ingestion and code-intelligence pipeline

Public Grapuco material describes a six-phase pipeline:

1. **Structure:** walk the file tree and build folder/file relationships.
2. **Parsing:** Tree-sitter AST extraction for functions, classes, methods, interfaces, and language-specific structures.
3. **Resolution:** resolve imports, calls, inheritance, and constructor inference across files.
4. **Clustering:** group related symbols into functional communities.
5. **Processes:** trace execution flows from entry points through call chains.
6. **Search:** build hybrid indexes for exact and semantic retrieval.

Additional public claims:

- local CLI parsing can keep source files off the cloud; only structural metadata is uploaded;
- cloud ingestion handles AST parsing, cross-file resolution, and optional semantic vector embedding;
- semantic search uses pgvector and documents a 3072-dimensional embedding;
- data-flow support maps API endpoints/controllers/models and ORM paths across NestJS, Laravel, Express/Fastify, Spring Boot, FastAPI/Django, .NET, Go, and Rails, with varying completeness;
- the MCP server exposes tools for architecture, dependencies, search, semantic search, data flows, impact analysis, symbol context, staleness, change detection, and safe rename.

These are product/documentation claims, not independent verification of every backend implementation detail.

## 7. Spec Designer and Knowledge Base

The inspected `VibeGraph-com Spec` project contains:

- 6 modules;
- 21 use cases;
- Workspace, UC Diagram, Knowledge Base, ERD, and Export tabs;
- a Spec Agent chat panel;
- fields for actors, preconditions, postconditions, entities, dependencies, main/exception/alternative flows, and business rules.

The Knowledge Base graph rendered 100 nodes and 113 edges. It uses the same Canvas/D3 style, but a radial semantic layout:

```text
project:       radius 0
module:        radius 900
use case:      radius 1900
flow/actor/entity/rule: radius 2800
charge:        -2000
distanceMax:   4000
collision:     max(3 * val, 10) + 80
link strength: 0.3
center:        0.01
alphaDecay:    0.03
ticks:         300
project pinned at 0,0
```

UC Diagram is SVG/Mermaid rather than the Canvas graph. ERD uses React Flow and DBML/ERD parsing. Grapuco therefore uses different renderers for different semantic jobs instead of forcing one graph engine to do everything.

## 8. Public benchmark and product claims

Grapuco's public benchmark reports 100 runs per configuration on a BabyShop e-commerce project using Claude Sonnet 4.6, with build validation and a 15-minute task timeout. The reported averages are:

| Scenario | Total time | Tokens | Pass rate |
|---|---:|---:|---:|
| Markdown | 52m37s | 130.7K | not shown in the inspected summary |
| Spec Agent only | 40m24s | 144.6K | not shown in the inspected summary |
| Graph only | 41m41s | 159.8K | not shown in the inspected summary |
| Full Grapuco (Spec + Graph) | 33m09s | 121.9K | 100% shown |
| GitNexus local | 34m55s | 132.8K | not shown in the inspected summary |

The strongest defensible takeaway is architectural: business context plus code-structure context can reduce agent exploration compared with either context alone. The benchmark itself lists limitations: one model family, one e-commerce project, binary build validation, and no deep qualitative security/maintainability scoring.

## 9. What to copy into VibeGraph

### High-value changes

1. Keep the current worker layout and collision model; it already mirrors Grapuco's measured force recipe.
2. Keep a readable focused edge around 2.0–2.2px in Sigma/WebGL, but reduce background edge alpha and color contrast rather than pushing the floor into subpixel territory.
3. For graphs above 5,000 nodes, hide or heavily dim background edges at fit view. Reveal the complete edge layer at a camera-ratio threshold or after selecting a node/flow.
4. Make focused neighborhood edges bright/opaque and non-neighborhood edges around 0.05–0.12 alpha. This is the most transferable part of Grapuco's visual strategy.
5. Keep edge labels separate from line rendering, cull off-screen labels, cap labels per frame, and reveal them only after enough zoom.
6. Preserve parallel-edge curvature. It is cheap and materially improves relationship legibility.
7. Keep a clear “rendering graph” state while paginated data and layout complete.
8. Treat repository graph, use-case diagram, and ERD as different visualization products. A 3D graph should be an optional exploration mode, not the default replacement for structured diagrams.

### 3D recommendation

Use a hybrid mode:

- 2D remains the default for code architecture, exact edge reading, search, and impact analysis.
- 3D is useful for community/module topology, deep dependency exploration, and visual discovery.
- Do not render all edges in 3D at once. Use level-of-detail: clusters/aggregates at distance, neighborhood edges near the camera, and a single selected path fully lit.
- Use instanced GPU geometry for nodes and batched line/quad geometry for edges. Avoid one heavyweight Three.js object per edge.
- Keep labels in a 2D overlay or only show labels for selected/hovered nodes.
- Provide a “flatten selection to 2D” action so users can inspect a 3D-discovered neighborhood precisely.

## 10. Gaps and confidence

The following cannot be claimed from the available evidence:

- Grapuco's proprietary backend parser implementation beyond its public Tree-sitter/product claims.
- Exact server-side database schema, clustering algorithm, or embedding model name.
- A universal maximum graph size; only the tested counts and observed pagination behavior are known.
- A pixel-perfect physical edge profile from an isolated Grapuco edge; the screenshot and bundle establish the renderer/configuration, while overlap in the dense graph makes single-edge sampling ambiguous.

**Confidence:** High for the observed frontend renderer, API pagination, counts, DPR behavior, and public UI structure; medium for undocumented backend internals; low for any claim of an absolute scalability ceiling.

## Sources

1. [Grapuco Documentation](https://grapuco.com/docs) — CLI, Architecture Graph, MCP tools, and ingestion behavior.
2. [Grapuco Features](https://grapuco.com/features) — six-phase indexing pipeline, semantic search, data-flow support, and product positioning.
3. [Grapuco CLI & Enterprise](https://grapuco.com/solutions/cli) — local Tree-sitter parsing and structural-metadata privacy model.
4. [Grapuco Cloud Service](https://grapuco.com/solutions/cloud) — cloud ingestion and VS Code sync claims.
5. [Grapuco Spec Agent](https://grapuco.com/solutions/spec-agent) — Spec Designer, Knowledge Base, and UC capabilities.
6. [Grapuco Benchmark](https://grapuco.com/benchmark) — reported context-strategy benchmark and limitations.
7. Grapuco frontend bundles observed during the authenticated session: `0qy4-68qybnav.js` and `0yqh6xsxkbt5u.js` from `grapuco.com/_next/static/chunks/`.
8. Authenticated, read-only repository graph observations for `VibeGraph-com` and `fatc-Grocery-Store` on 2026-08-28.

