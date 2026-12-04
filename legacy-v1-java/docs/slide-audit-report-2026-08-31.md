# VibeGraph Defense Slide Audit

Date: 2026-08-31

## Scope

- Reviewed the 22-page Canva deck shared at `https://canva.link/x6382uje4ccghle`.
- Checked visible slide claims against the current VibeGraph source tree, runtime configuration, migrations, tests, and audit notes.
- Edited the Canva design in place where the claim was demonstrably stale, incorrect, or not backed by a current measurement.

## Changes made in Canva

| Page | Change | Reason and evidence |
|---|---|---|
| 4 | Replaced the generic six-part outline labels with five-speaker ownership: Thịnh, Khoa, Vinh, Danh, Thái; final Q&A is shared by the group. | Makes speaker ownership explicit and distributes the six content blocks across five people. |
| 7 | Kept the existing `18 MCP Tools` wording. | `McpServerConfig.java:51-69` injects 18 tool objects and `McpServerConfig.java:80-100` registers all 18 through `MethodToolCallbackProvider`. |
| 9 | Simplified the title to `Kiến trúc lưu trữ` and the lead sentence to `VibeGraph dùng hai cơ sở dữ liệu cho hai mục đích khác nhau.` The detailed body remains available for technical questioning/appendix discussion. | The architectural distinction is supported by PostgreSQL auth/management migrations (`V1__init_auth_schema.sql:24-107`) and Neo4j graph migrations (`V1__init_schema.cypher:7-18`). Detailed schema and traversal evidence is retained in this report rather than required for the opening explanation. |
| 13 | Changed the CLI watcher text from `Debounce 500ms` to `debounce 800ms`; kept the server incremental pipeline at `500ms`; reframed `<3s` as a design target requiring measurement. | Server default is `WatcherProperties.debounceMs = 500` and CLI documentation/code uses 800ms (`vibegraph-cli/README.md:115`, `vibegraph-cli/lib/watch.js`). The `<3s` requirement is documented in `requirements-trimmed.md:92`, but no current benchmark proves it. |
| 15 | Changed `Hỗ trợ hiển thị mượt mà 5.000 nodes` to `Mục tiêu kiểm thử: 5.000 nodes; chưa có benchmark 60fps mới.` | Worker/WebGL implementation is present in `vibegraph-web/src/lib/layout/layoutClient.ts:40-82` and `d3LayoutWorker.ts`; however, the current audit says the 5000-node/60fps acceptance has no fresh measurement (`task-final/PROJECT_DOCUMENTATION_MASTER.md:117`, `task-final/AUDIT-EVIDENCE-2026-08-14.md:149`). |
| 18 | Replaced `đang sửa` with `Sẵn sàng demo`. | Removes an unfinished-work marker from an audience-facing slide. |
| 22 | Renamed the page to `Live Demo & Trạng thái kiểm chứng`; replaced every unverified performance number with `CHƯA ĐO`. | The repository explicitly records that fresh 500-file, 5000-node, and related performance measurements are not currently evidenced (`task-final/AUDIT-EVIDENCE-2026-08-14.md:149`). |

## Page 9 verdict

### Correct and retained

- PostgreSQL is the control plane for users, ownership, API keys, and refresh sessions (`V1__init_auth_schema.sql:24-107`, `V18__refresh_sessions.sql:1-20`).
- Neo4j is the code-graph data plane and is accessed through the raw Java Driver (`V1__init_schema.cypher:7-18`, `Neo4jGraphRepository.java`).
- Neo4j uniqueness constraints and indexes are real (`V1__init_schema.cypher:33-110`, `V2__symbol_label.cypher:24-30`).
- Project scoping through `projectId` is real (`V1__init_schema.cypher:20-22`).

### Correct but rewritten for precision

- “Multi-tenancy” was narrowed to “project-scoped isolation” because the code proves project ownership guards and projectId scoping, not a claim about a fully deployed multi-tenant production platform.
- “ACID” was narrowed to PostgreSQL/JPA/Flyway control-plane transactions; it does not imply one distributed transaction spanning PostgreSQL and Neo4j.

### Removed as incorrect or stale

- `O(1)` for graph relationship queries: variable-depth traversal is data- and depth-dependent.
- `21 Domain Tables`: current migrations contain 27 distinct `CREATE TABLE` definitions.
- `23 Foreign Keys`: stale and not retained because the current migration set has materially more references and no canonical slide metric.

## Evidence limitations

- No current benchmark was found that proves `25s`, `450ms`, `2.5s`, `800ms`, or `56K+` as measured production/demo results.
- The deck should distinguish implementation evidence, design targets, and measured results. Only measured results should use a numeric “result” badge.
- Canva is the editable source; the report records the exact claims and repository evidence used for the edits.

### Clarification for page 13: why both 500ms and 800ms appear

These are two independent debounce settings at two different boundaries, not two contradictory values for one timer:

- Backend/server watcher: `WatcherProperties.debounceMs` defaults to `500`; it applies when the Spring Boot process watches a
  source root directly and coalesces filesystem events before incremental reparse/broadcast.
- CLI watcher: `vibegraph-cli/lib/watch.js` sets `DEBOUNCE_MS = 800`; it applies on the developer machine before the CLI
  sends one HTTP patch for a burst of local saves.

The values are not automatically added to claim a fixed `1.3s` latency. The active value depends on the path used in the
demo. If both CLI watch and a backend watcher observe the same mounted directory, they are separate observers and should be
described as such; the slide must not imply one single end-to-end debounce timer.

## Page-by-page disposition

This table distinguishes a factual verdict from an editing decision. “Giữ nguyên” means no demonstrably false or stale
claim was changed in this review; it does not turn an unmeasured target into a measured result.

| Trang | Trạng thái | Căn cứ kiểm tra |
|---|---|---|
| 1 | Giữ nguyên | Trang bìa; không có số liệu kỹ thuật cần xác minh. |
| 2 | Giữ nguyên | Trang giới thiệu/bối cảnh; không thay đổi vì không phát hiện số liệu kết quả cần gắn nguồn. |
| 3 | Giữ nguyên | Trang thành viên; thông tin nhận diện nhóm, không phải claim kỹ thuật. |
| 4 | Đã sửa | Phân công 5 thành viên được ghi trực tiếp trên slide; xem bảng thay đổi ở trên. |
| 5 | Giữ nguyên | Nội dung luồng/mục tiêu; không phát hiện số đo mới cần giữ dưới dạng kết quả thực nghiệm. |
| 6 | Giữ nguyên | Nội dung phạm vi/chức năng; các claim triển khai được đối chiếu trong kịch bản bảo vệ và source tree. |
| 7 | Đã kiểm chứng, giữ nguyên claim chính | 18 MCP tools có bằng chứng runtime trong `McpServerConfig.java:51-69` và `:80-100`; độ trễ `<3 giây` được hiểu là mục tiêu, không phải kết quả đo. |
| 8 | Giữ nguyên | Trang chuyển phần; không có claim định lượng độc lập. |
| 9 | Đã sửa gọn phần mở đầu | Tiêu đề và câu dẫn đã rút ngắn để slide tập trung vào quyết định kiến trúc; chi tiết ERD/graph schema vẫn dùng khi giảng viên hỏi sâu. |
| 10 | Giữ nguyên | Sơ đồ/luồng Actor; không thay đổi vì không có số liệu benchmark. |
| 11 | Giữ nguyên | Trang chuyển phần; không có claim định lượng độc lập. |
| 12 | Giữ nguyên | UI/UML/MCP overview; implementation claims được giữ ở mức mô tả chức năng. |
| 13 | Đã sửa | Tách đúng debounce server `500ms` và CLI `800ms`; xem `WatcherProperties.java` và `vibegraph-cli/README.md:115`. |
| 14 | Giữ nguyên | Trang chuyển phần; không có claim định lượng độc lập. |
| 15 | Đã sửa | Giữ implementation evidence, hạ claim 5.000 nodes/60fps thành mục tiêu chưa benchmark. |
| 16 | Giữ nguyên | MCP/AI integration; không thêm số tool hoặc performance claim chưa đo. |
| 17 | Giữ nguyên | Trang chuyển phần; không có claim định lượng độc lập. |
| 18 | Đã sửa | Xóa trạng thái công việc `đang sửa`, thay bằng `Sẵn sàng demo`. |
| 19 | Giữ nguyên | Trang chuyển phần; không có claim định lượng độc lập. |
| 20 | Giữ nguyên | Kịch bản/giới hạn; các giới hạn được giữ theo source và audit notes. |
| 21 | Giữ nguyên | Trang kết/triển khai; không thêm kết quả định lượng chưa có bằng chứng. |
| 22 | Đã sửa | Mọi ô benchmark chưa có dữ liệu hiện hiển thị `CHƯA ĐO`; căn cứ `task-final/AUDIT-EVIDENCE-2026-08-14.md:149`. |

### Cách đọc kết luận “đúng”

- “Đúng và giữ nguyên” chỉ áp dụng cho claim có bằng chứng nêu ngay trong bảng, ví dụ `18 MCP Tools` và các version DB.
- “Giữ nguyên” ở các trang không có claim độc lập không phải là chứng nhận mọi câu chữ trên trang đã được benchmark.
- Các con số chưa có phép đo tái lập được chuyển thành `mục tiêu`, `chưa đo` hoặc bị loại bỏ; đây là lý do trang 9 và trang 22 được sửa mạnh hơn các trang còn lại.
