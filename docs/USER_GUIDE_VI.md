# Cẩm Nang Vận Hành Toàn Diện `VibeGraph` (Local-First · `<40 MB RAM` · 57 Ngôn Ngữ · `--pdg` Taint · MCP & `n8n`)

> **Triết lý thiết kế cốt lõi:** Chạy **100% Local-First ngay trên mọi laptop/PC cá nhân** chỉ với **1 file thực thi Rust duy nhất (`vibegraph`)** — **KHÔNG** cần cài Neo4j, **KHÔNG** cần PostgreSQL, **KHÔNG** cần máy ảo JVM, và **KHÔNG** bắt buộc bật Docker Desktop. Toàn bộ Backend API (`/api/v1/*`, mặc định cổng `8585`), máy chủ MCP (`/mcp`), bộ máy đồ thị **57 ngôn ngữ** + tùy chọn `--pdg` (CFG/CDG/Reaching-Def/Taint), và giao diện Web Studio chuẩn **Obsidian Graph View** (dev mode cổng `5177`) cùng chạy mượt mà với mức tiêu thụ bộ nhớ thực tế **`< 40 MB RAM`**.

---

## Mục Lục

1. [So Sánh Hiệu Năng & Bộ Nhớ: Thế Hệ Cũ vs `VibeGraph` v2](#1-so-sánh-hiệu-năng--bộ-nhớ-thế-hệ-cũ-vs-vibegraph-v2)
2. [Khởi Chạy Nhanh Trong 30 Giây (Zero-Docker)](#2-khởi-chạy-nhanh-trong-30-giây-zero-docker)
3. [Tinh Chỉnh Chế Độ Siêu Tiết Kiệm RAM (`--low-memory` & `--threads`)](#3-tinh-chỉnh-chế-độ-siêu-tiết-kiệm-ram---low-memory----threads)
4. [Làm Chủ Giao Diện Đồ Thị Chuẩn Obsidian (Web Studio & Ứng Dụng Obsidian Desktop)](#4-làm-chủ-giao-diện-đồ-thị-chuẩn-obsidian-web-studio--ứng-dụng-obsidian-desktop)
5. [Kết Nối Trợ Lý Lập Trình AI Qua Giao Thức MCP (`/mcp` & `stdio`)](#5-kết-nối-trợ-lý-lập-trình-ai-qua-giao-thức-mcp-mcp--stdio)
6. [Tự Động Hóa Quy Trình Kỹ Thuật Với `n8n` (Zero-Docker SQLite Mode)](#6-tự-động-hóa-quy-trình-kỹ-thuật-với-n8n-zero-docker-sqlite-mode)
7. [Bảng Tham Chiếu Nhanh CLI, REST API & Xử Lý Sự Cố](#7-bảng-tham-chiếu-nhanh-cli-rest-api--xử-lý-sự-cố)

---

## 1. So Sánh Hiệu Năng & Bộ Nhớ: Thế Hệ Cũ vs `VibeGraph` v2

| Tiêu chí | VibeGraph v1 (Java + Neo4j + Postgres) | `VibeGraph` v2 (Pure Rust + `mmap` CSR) |
|---|---|---|
| **Quy trình cài đặt local** | Docker Desktop + Neo4j 5 + PostgreSQL 16 + JVM 21 (`docker compose up`) | **1 binary duy nhất (`vibegraph`)** — chạy trực tiếp không cần dịch vụ nền |
| **Mức ngốn RAM khi chạy nền** | **3.0 GB – 6.0 GB RAM** | **~18 MB – 40 MB RAM** (tiết kiệm **~99% bộ nhớ**) |
| **Bộ nhớ đỉnh khi phân tích AST** | Giữ toàn bộ cây cú pháp `CompilationUnit` trong JVM Heap (`O(repo)`) | **Streaming `O(1)` theo từng file** — hủy `tree_sitter::Tree` & chuỗi nguồn ngay sau khi trích xuất |
| **Độ trễ mở lại dự án đã index** | Chờ Neo4j khởi động 15–40 giây + truy vấn mạng Bolt | **`< 5 ms`** nhờ ánh xạ bộ nhớ trực tiếp (`memmap2` CSR `.vibegraph/*.vgsnap`) |
| **Ngôn ngữ lập trình hỗ trợ** | Chỉ Java (`JavaParser`) | **57 ngôn ngữ** (44 ngữ pháp Tree-sitter + 13 bộ trích xuất SFC/Domain/Config + `.scm` tùy chỉnh + tùy chọn `--pdg` Taint/CFG/CDG) |
| **CPU/GPU khi mở đồ thị đứng yên** | Vòng lặp render liên tục gây nóng máy | **Auto-Sleep Physics (`0% CPU / 0% GPU`)** khi đồ thị ổn định hoặc chuyển tab |

---

## 2. Khởi Chạy Nhanh Trong 30 Giây (Zero-Docker)

### Cách 1: Dùng kịch bản tự động 1-lệnh (Khuyên dùng)

Trên **Windows PowerShell** (tại thư mục gốc repo):
```powershell
.\scripts\run-local.ps1 -Pdg
```

Trên **macOS / Linux**:
```bash
chmod +x ./scripts/run-local.sh
./scripts/run-local.sh
```

Kịch bản sẽ tự động kiểm tra bản build `vibegraph` + `web/dist`, khởi chạy máy chủ tại **`http://127.0.0.1:8585`** (hoặc dùng `.\start-all.ps1 -Pdg` để bật đồng thời BE `:8585` + Web Studio dev `:5177`) ở chế độ tiết kiệm RAM và in trực tiếp dung lượng bộ nhớ thực tế (`WorkingSet64` MB).

### Cách 2: Chạy trực tiếp bằng CLI `vibegraph`

```bash
# 1. Phân tích đa ngôn ngữ một kho mã nguồn (lưu cache tại .vibegraph/, bật --pdg nếu cần taint/CFG/CDG)
vibegraph --pdg analyze D:/Projects/my-polyglot-app --repo-id my-app

# 2. Khởi chạy đồng thời Web Studio + REST API (/api/v1/*) + MCP Server (/mcp)
vibegraph --pdg serve --host 127.0.0.1 --port 8585 --low-memory

# 3. Tự động theo dõi thay đổi file theo thời gian thực (Incremental SHA-256 diff)
vibegraph watch D:/Projects/my-polyglot-app --repo-id my-app --port 8585
```

Sau khi chạy `vibegraph serve`, mở trình duyệt tại **`http://127.0.0.1:8585`** (hoặc **`http://127.0.0.1:5177`** khi chạy Vite dev mode) để sử dụng ngay **Obsidian Graph Studio**!

> [!TIP]
> **Mẹo biên dịch từ mã nguồn trên Windows không cần cài Visual Studio nặng nề:**
> Nếu máy Windows của bạn chưa cài MSVC `link.exe`, bạn có thể dùng ngay bộ biên dịch GNU (`1.97.1-x86_64-pc-windows-gnu` + MinGW `gcc.exe`):
> ```powershell
> $env:PATH = "C:\Users\User\.rustup\toolchains\1.97.1-x86_64-pc-windows-gnu\bin;D:\Program Files\JetBrains\CLion 2024.3.4\bin\mingw\bin;$env:PATH"
> cargo +1.97.1-x86_64-pc-windows-gnu build --release
> ```

---

## 3. Tinh Chỉnh Chế Độ Siêu Tiết Kiệm RAM (`--low-memory` & `--threads`)

Để đảm bảo máy tính có RAM 8 GB (hoặc đang mở đồng thời IDE + trình duyệt + trình giả lập) vẫn mượt tuyệt đối, `VibeGraph` trang bị 4 lớp kiểm soát bộ nhớ:

### 3.1. Cờ `--low-memory` và `--threads`
```bash
# Giới hạn tối đa 2 luồng phân tích song song, bỏ qua các file sinh tự động > 1 MiB
vibegraph analyze ./my-monorepo --low-memory --threads 2

# Chạy server ở chế độ tiết kiệm bộ nhớ tối đa (bật thêm --pdg khi cần phân tích taint)
vibegraph serve --port 8585 --low-memory --threads 2
```

- **Khi bật `--low-memory`:**
  1. Giới hạn số worker `rayon` xuống `2` luồng (thay vì chiếm toàn bộ nhân CPU).
  2. Mỗi worker tái sử dụng `tree_sitter::Parser` và `QueryCursor` trong `thread_local!`, đọc từng file, trích xuất `SymbolNode` + `RelationEdge`, rồi **giải phóng ngay lập tức cây cú pháp `Tree` và chuỗi mã nguồn** trước khi chuyển sang file kế tiếp. Bộ nhớ AST đỉnh luôn cố định `< 8 MB` bất kể dự án có 500 hay 50.000 file!
  3. Tự động bỏ qua các bundle minified / tài sản nhị phân / file sinh tự động vượt ngưỡng `1 MiB`.

### 3.2. Giới hạn ngân sách hiển thị đồ thị (`?max_nodes=`)
Với các monorepo cực lớn (hàng chục nghìn ký hiệu), bạn có thể giới hạn số lượng node ưu tiên cao nhất (theo bậc kết nối `degree` & điểm trung tâm) trả về cho Canvas:
```bash
curl "http://127.0.0.1:8585/api/v1/graph?repo_id=my-app&max_nodes=3000"
```

### 3.3. Giám sát RAM trực tiếp qua `/api/v1/health`
 Kiểm tra tức thì trạng thái bộ nhớ và danh sách kho mã đã nạp:
```bash
curl http://127.0.0.1:8585/api/v1/health
```

---

## 4. Làm Chủ Giao Diện Đồ Thị Chuẩn Obsidian (Web Studio & Ứng Dụng Obsidian Desktop)

`VibeGraph` mang đến **hai cách trải nghiệm đồ thị chuẩn Obsidian** tùy theo thói quen làm việc của bạn:

### 4.1. Giao diện Web Studio Tích Hợp Sẵn (`http://127.0.0.1:8585` / Vite Dev `http://127.0.0.1:5177`)

Được thiết kế theo đúng chuẩn thẩm mỹ và hiệu năng của **Obsidian Graph View** trên nền màu tối sâu `#0d0f14`:

1. **Cơ chế Auto-Sleep Physics (`0% CPU/GPU` khi nghỉ):**
   - Toàn bộ đồ thị vẽ trên một lớp **Canvas / WebGL duy nhất** (tuyệt đối không tạo hàng nghìn thẻ DOM/SVG gây giật lag).
   - Ngay khi lực vật lý hội tụ (`alpha` giảm về ngưỡng nghỉ) hoặc khi bạn chuyển sang cửa sổ khác, vòng lặp `requestAnimationFrame` **tự động ngủ đông hoàn toàn (`0% CPU/GPU`)** và chỉ thức dậy tức thì khi bạn kéo node, cuộn zoom, hoặc đổi bộ lọc.
2. **Hiệu ứng Hover Spotlight (Chiếu sáng lân cận 1-hop):**
   - Rê chuột lên bất kỳ hàm/lớp nào: toàn bộ node và cạnh không liên quan tự động dịu xuống độ mờ `~12%`, trong khi các hàm gọi đến (`callers`), hàm được gọi (`callees`), và chiều mũi tên dòng chảy sáng rực lên.
3. **Bảng Điều Khiển Nổi 4 Ngăn Chuẩn Obsidian:**
   - **Filters (Bộ lọc):** Tìm kiếm tức thì theo tên ký hiệu/đường dẫn file, bật/tắt pill ngôn ngữ (`Rust`, `Java`, `TS`, `Python`...), lọc theo loại node (`Class`, `Function`, `Route`...), ẩn/hiện node cô lập (*Hide orphans*).
   - **Groups (Nhóm màu):** Đổi chế độ tô màu linh hoạt theo **Cụm chức năng (`Cluster`)**, **Ngôn ngữ (`Language`)**, **Loại ký hiệu (`Kind`)**, hoặc **Mức độ rủi ro lan truyền (`Blast-Radius Risk`: `LOW` / `MEDIUM` / `HIGH` / `CRITICAL`)**.
   - **Display (Hiển thị):** Thanh trượt chỉnh cỡ node (*Node size*), độ mảnh cạnh nối (*Link thickness*), **ngưỡng ẩn chữ theo mức phóng đại (*Text fade threshold* LOD)** giúp nhìn toàn cảnh không bị rối chữ, bật/tắt mũi tên có hướng (*Arrows*) và xung nhịp thực thi (*Flow pulse*).
   - **Forces (Lực vật lý trực tiếp):** Tinh chỉnh thời gian thực 4 thanh trượt **Center force** (lực hút tâm), **Repel force** (lực đẩy chống chồng lấn), **Link force** (độ cứng liên kết), **Link distance** (khoảng cách cạnh) kèm nút **Freeze / Reheat**.
4. **Chuyển đổi Global Graph ↔ Local Graph (1–5 Hops & Blast Radius):**
   - Nhấp chọn một ký hiệu và bật **Local Graph** để tập trung vào vùng lân cận từ `1` đến `5` bước nhảy (`hops`), đồng bộ trực tiếp với bảng kiểm tra mã nguồn, bảng **PDG/Taint** và trình mô phỏng **Blast-Radius Impact**.

### 4.2. Xuất Sang Ứng Dụng **Obsidian Desktop** Thật (`obsidian-bridge`)

Nếu bạn muốn mở đồ thị mã nguồn ngay bên trong ứng dụng **Obsidian** trên máy tính và ghi chú kiến trúc cá nhân nối trực tiếp vào từng `[[Symbol]]`:

```bash
cd integrations/obsidian-bridge
npm install && npm run build

# Xuất kho mã nguồn từ vg-server đang chạy thành một Obsidian Vault hoàn chỉnh
node ./dist/export-vault.js \
  --url http://127.0.0.1:8585 \
  --impact "OrderService::checkout" \
  --max-nodes 5000 \
  --out D:/ObsidianVaults/MyProjectGraph
```

Sau khi lệnh hoàn tất (chỉ mất vài trăm mili-giây):
1. Mở **Obsidian Desktop** → chọn **Open folder as vault** → trỏ tới `D:/ObsidianVaults/MyProjectGraph`.
2. Nhấn **`Ctrl + G`** (`Cmd + G` trên macOS): tệp `.obsidian/graph.json` đã được cấu hình sẵn nhóm màu tự động (`#risk/CRITICAL`, `#risk/HIGH`, `flows/`, `clusters/`, `#kind/route`, và các ngôn ngữ `#lang/*`), bật sẵn mũi tên có hướng và tinh chỉnh sẵn lực đẩy!
3. Mở tệp `00-MOC-Overview.md` hoặc bất kỳ file nào trong `flows/`, `clusters/`, `symbols/` để xem sơ đồ `mermaid` và nhấp liên kết hai chiều `[[wikilinks]]`.
4. **Cài như Plugin trực tiếp trong Obsidian:** Sao chép `dist/main.js`, `dist/manifest.json`, và `dist/styles.css` vào `<vault>/.obsidian/plugins/vibegraph-obsidian-bridge/` để đồng bộ 1-nhấp hoặc tự động cập nhật trực tiếp qua luồng SSE `/api/v1/events/stream`!

---

## 5. Kết Nối Trợ Lý Lập Trình AI Qua Giao Thức MCP (`/mcp` & `stdio`)

`VibeGraph` tích hợp sẵn máy chủ **Model Context Protocol (MCP)** chuẩn JSON-RPC 2.0 ở cả hai phương thức: **Streamable HTTP (`http://127.0.0.1:8585/mcp`)** và **Local Stdio (`vibegraph mcp`)**.

### 5.1. Cấu hình cho Antigravity / Cursor / Claude Code / Windsurf

Thêm vào tệp cấu hình MCP của IDE (ví dụ `.cursor/mcp.json` hoặc `mcp_config.json`):

**Phương thức 1 — Streamable HTTP (Khuyên dùng khi đang bật `vibegraph serve`):**
```json
{
  "mcpServers": {
    "vibegraph": {
      "url": "http://127.0.0.1:8585/mcp",
      "transport": "streamable-http"
    }
  }
}
```

**Phương thức 2 — Chế độ `stdio` tự khởi chạy không cần bật server trước:**
```json
{
  "mcpServers": {
    "vibegraph": {
      "command": "vibegraph",
      "args": ["mcp", "--repo", "D:/Projects/my-polyglot-app"]
    }
  }
}
```

### 5.2. Bộ 8 Công Cụ MCP & 4 Tài Nguyên Cốt Lõi

| Tên MCP Tool / Resource | Chức năng dành cho AI Agent |
|---|---|
| `vibegraph_impact` | Tính toán bán kính ảnh hưởng ngược/xuôi (`upstream`/`downstream` hoặc `mode="pdg"` theo `line`), trả về mức rủi ro `LOW`..`CRITICAL`, danh sách file, cluster và luồng thực thi bị tác động trước khi sửa code. |
| `vibegraph_query` | Tìm kiếm lai ghép tốc độ cao (BM25 từ vựng + Vector ngữ nghĩa) trên ký hiệu, docstring, cụm chức năng và luồng nghiệp vụ. |
| `vibegraph_context` | Lấy ngữ cảnh 360° của một ký hiệu: chữ ký hàm, mã nguồn, danh sách `callers`, `callees`, `importers`, kiểu dữ liệu liên quan và luồng thực thi chứa nó. |
| `vibegraph_detect_changes` | Đối chiếu `git diff` / danh sách file vừa sửa với đồ thị CPG để chỉ ra chính xác ký hiệu nào bị chạm tới, mức rủi ro và các bài kiểm thử cần chạy lại. |
| `vibegraph_rename_plan` | Lập kế hoạch đổi tên an toàn theo ngữ nghĩa đồ thị trên nhiều file kèm danh sách vị trí cần rà soát thủ công (`review_required`). |
| `vibegraph_explain_failure_path` | Phân tích `stacktrace` lỗi runtime/CI, ánh xạ từng khung ngăn xếp vào đồ thị gọi hàm để khoanh vùng ứng viên gây lỗi gốc (`root_cause_candidates`). |
| `vibegraph_pdg_query` | Truy vấn đồ thị phụ thuộc chương trình (`CFG` BasicBlock, `CDG` Control Dependence, `Reaching Definitions`) tại file/dòng hoặc toàn repo khi bật `--pdg`. |
| `vibegraph_taint_explain` | Giải thích chi tiết đường truyền dữ liệu ô nhiễm (**Source → Sink**) liên hàm & nội hàm, kèm phát hiện bộ lọc/sanitizer bị bỏ qua hoặc đã vô hiệu hóa taint. |
| `vibegraph://repo/{name}/context` | Tài nguyên tổng quan kiến trúc, phân bổ ngôn ngữ và thống kê đồ thị của kho mã. |
| `vibegraph://repo/{name}/clusters` | Danh sách các cụm kiến trúc chức năng (`FunctionalCluster`) và độ gắn kết (`cohesion_score`). |
| `vibegraph://repo/{name}/processes` | Danh sách các luồng thực thi đầu-cuối (`ExecutionFlow`) từ HTTP Route / CLI Entry xuống tầng dữ liệu. |
| `vibegraph://repo/{name}/pdg` | Tài nguyên tổng hợp đồ thị PDG, danh sách tìm thấy lỗ hổng taint và thống kê khối cơ bản CFG. |

---

## 6. Tự Động Hóa Quy Trình Kỹ Thuật Với `n8n` (Zero-Docker SQLite Mode)

Bạn **không cần cài Docker, PostgreSQL hay Qdrant** để chạy hệ thống tự động hóa `n8n` cùng `VibeGraph` ngay trên máy cá nhân!

### 6.1. Khởi chạy `n8n` siêu nhẹ bằng SQLite cục bộ

Đảm bảo `vibegraph serve` đang chạy ở cổng `8585`, sau đó mở một cửa sổ terminal thứ hai:

```powershell
# Biên dịch bộ node tùy chỉnh n8n-nodes-vibegraph (chỉ cần làm lần đầu)
cd integrations/n8n/n8n-nodes-vibegraph
npm install && npm run build

# Khởi chạy n8n chế độ SQLite nhẹ nhàng (~180 MB RAM, lưu tại ~/.n8n)
$env:N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE = "true"
$env:N8N_CUSTOM_EXTENSIONS = (Resolve-Path .).Path
$env:VIBEGRAPH_URL = "http://127.0.0.1:8585"
npx n8n
```
*(Hoặc chạy thẳng kịch bản `.\scripts\run-n8n-local.ps1`!)*

Mở **`http://localhost:5678`**, tạo Credential **VibeGraph API** với Base URL `http://127.0.0.1:8585` (nhấn *Test* sẽ kiểm tra trực tiếp `GET /api/v1/health`).

### 6.2. Nhập và sử dụng 4 Workflow AI + MCP dựng sẵn

Trong giao diện `n8n`, chọn **Import from File** và nạp các quy trình trong `integrations/n8n/workflows/`:

1. **`01-github-pr-blast-radius-gate.json` — Cổng Kiểm Soát Rủi Ro Pull Request:**
   - Nhận Webhook PR từ GitHub/GitLab → gọi node `VibeGraph` (`Detect Git Changes` + `Impact Analysis`) → nếu `risk_level` đạt `HIGH` hoặc `CRITICAL`, kích hoạt **AI Agent** (kết nối trực tiếp `MCP Client Tool` vào `http://127.0.0.1:8585/mcp`) để thẩm định chi tiết các hàm bị ảnh hưởng và tự động đăng nhận xét cảnh báo lên PR / Slack.
2. **`02-ai-agent-mcp-codebase-copilot.json` — Trợ Lý Kiến Trúc Đa Ngôn Ngữ Qua MCP:**
   - Nối trực tiếp node `@n8n/n8n-nodes-langchain.agent` với `@n8n/n8n-nodes-langchain.mcpClientTool` (`http://127.0.0.1:8585/mcp`) giúp đội ngũ kỹ thuật hỏi đáp luồng nghiệp vụ, truy vết API và kiểm tra phụ thuộc chéo ngay từ khung chat/Slack kèm trích dẫn `file:line`.
3. **`03-sentry-incident-root-cause-triager.json` — Điều Tra Nguyên Nhân Gốc Lỗi Runtime / CI:**
   - Khi có cảnh báo lỗi hoặc thất bại CI/CD kèm `stacktrace` → gọi `POST /api/v1/explain-failure` → AI Agent đối chiếu lịch sử thay đổi (`vibegraph_detect_changes`) và tạo phiếu xử lý sự cố đã khoanh vùng sẵn hàm gây lỗi.
4. **`04-live-git-sync-and-architecture-digest.json` — Đồng Bộ Git Tức Thì & Báo Cáo Trôi Dạt Kiến Trúc:**
   - Nhận sự kiện `git push` qua `POST /api/v1/webhooks/git` + node `VibeGraphTrigger` lắng nghe sự kiện `index_completed` / `architecture_drift` → cập nhật chỉ mục tăng dần (`incremental: true`) và tổng hợp báo cáo sức khỏe kiến trúc định kỳ.

> [!NOTE]
> Khi triển khai cho máy chủ nhóm (Team/Staging Server), bạn vẫn có sẵn tệp `integrations/n8n/docker-compose.n8n-stack.yml` tùy chọn để đóng gói trọn bộ trong container.

---

## 7. Bảng Tham Chiếu Nhanh CLI, REST API & Xử Lý Sự Cố

### 7.1. Các Endpoint REST & SSE chính trên `vg-server` (`127.0.0.1:8585`)

| Phương thức & Đường dẫn | Mục đích |
|---|---|
| `GET /api/v1/health` | Kiểm tra trạng thái máy chủ, phiên bản `2.0.0`, danh sách `repos` và thông số bộ nhớ RSS. |
| `POST /api/v1/analyze` | Phân tích mới hoặc cập nhật tăng dần (`{"path": "...", "repo_id": "...", "incremental": true, "pdg": true}`). |
| `GET /api/v1/graph` | Trả về đồ thị đầy đủ (`nodes`, `edges`, `clusters`, `processes`, hỗ trợ `?repo_id=&max_nodes=`). |
| `POST /api/v1/impact` | Phân tích vùng ảnh hưởng ngược/xuôi (`LOW` / `MEDIUM` / `HIGH` / `CRITICAL`, hỗ trợ `mode="pdg"` & `line`). |
| `POST /api/v1/query` | Tìm kiếm lai ghép từ khóa & luồng thực thi. |
| `POST /api/v1/context` | Truy vấn ngữ cảnh chi tiết của ký hiệu (callers, callees, importers, snippet). |
| `POST /api/v1/changes` | Đánh giá tác động từ `git diff` hoặc danh sách file sửa đổi. |
| `POST /api/v1/explain-failure` | Giải thích đường đi lỗi từ chuỗi `stacktrace` (bí danh: `/api/v1/failure-path`). |
| `POST /api/v1/rename-plan` | Sinh kế hoạch đổi tên ký hiệu an toàn trên toàn kho mã. |
| `GET /api/v1/pdg` & `POST /api/v1/pdg/query` | Tổng quan PDG (`CFG` blocks, `CDG`, Reaching-Def) và truy vấn lát cắt theo file/dòng. |
| `GET /api/v1/pdg/impact` & `GET|POST /api/v1/taint` | Slicing tác động theo PDG/CDG và truy vết dòng dữ liệu ô nhiễm Source → Sink (`taint_paths`). |
| `GET /api/v1/events/stream` | Luồng sự kiện thời gian thực SSE (`index_completed`, `blast_radius_alert`, `architecture_drift`). |
| `POST /mcp` & `GET /mcp` | Cổng giao tiếp chuẩn **MCP Streamable HTTP** cho IDE và `n8n` MCP Client Tool. |

### 7.2. Xử Lý Sự Cố Thường Gặp

| Triệu chứng | Nguyên nhân & Cách khắc phục nhanh |
|---|---|
| **Đồ thị trên Web hoặc Obsidian quá dày chữ khi thu nhỏ** | Mở ngăn **Display** trong bảng điều khiển góc phải và kéo thanh **Text fade threshold** lên cao hơn để chỉ hiện nhãn khi phóng gần (LOD). |
| **Muốn giảm tối đa RAM khi quét monorepo hàng chục GB** | Thêm cờ `--low-memory --threads 2` khi chạy `vibegraph analyze` / `vibegraph serve` và truyền `?max_nodes=3000` khi mở đồ thị toàn cục. |
| **Node cộng đồng `VibeGraph` không hiện trong AI Agent của `n8n`** | Đảm bảo đã đặt biến môi trường `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true` trước khi chạy `npx n8n` và khởi động lại `n8n`. |
| **Mở Vault trong Obsidian chưa thấy màu nhóm tự động** | Đóng và mở lại cửa sổ Obsidian (hoặc đóng/mở lại tab Graph View `Ctrl+G`) để Obsidian nạp lại tệp `.obsidian/graph.json` vừa xuất. |
| **Cổng `8585` đang bận bởi ứng dụng khác** | Đổi cổng qua `--port 8590` (hoặc biến môi trường `VIBEGRAPH_PORT=8590`) và cập nhật URL tương ứng trong cấu hình MCP / `obsidian-bridge` / Vite proxy. |
