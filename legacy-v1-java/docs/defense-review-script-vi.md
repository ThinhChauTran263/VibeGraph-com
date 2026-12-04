# Kịch bản review và bảo vệ dự án VibeGraph

> Mục tiêu: trình bày trong 8-10 phút, sau đó sẵn sàng show code và trả lời phản biện.
> Không cần đọc nguyên văn. Hãy nhớ các ý in đậm và nói lại bằng lời của bạn.

## 0. Chuẩn bị trước khi bắt đầu

- Mở sẵn frontend, project demo đã ở trạng thái `ANALYZED`.
- Mở sẵn các tab IDE theo thứ tự: `ImportController`, `ParserServiceImpl`, `AnalyzeServiceImpl`, `GraphRepository`, `GraphController`, `UseCaseDiagramServiceImpl`, `FileChangeBroadcaster`, `McpServerConfig`, `vibegraph-cli/lib/push.js`.
- Chuẩn bị một file Java nhỏ để demo sửa/add/delete.
- Chạy trước backend test, frontend test cần thiết và `vibegraph mcp doctor`.
- Có ảnh/video dự phòng nếu Docker, GitHub hoặc WebSocket gặp sự cố.

## 1. Mở đầu — 45 giây

### Lời nói

“Trong các dự án Java lớn, developer mới và AI coding tool thường thiếu context về kiến trúc. Họ khó biết class nào phụ thuộc class nào, sửa một method sẽ ảnh hưởng đến đâu, và tài liệu kiến trúc thường nhanh lỗi thời.

VibeGraph giải quyết vấn đề này bằng cách phân tích tĩnh source code Java, chuyển source thành knowledge graph, trực quan hóa graph và cung cấp context có cấu trúc cho AI qua MCP. Hệ thống cũng hỗ trợ Impact Analysis, Source Viewer, Use Case Diagram và cập nhật incremental khi source thay đổi.”

### Keyword

`static analysis`, `knowledge graph`, `impact analysis`, `realtime incremental`, `MCP`

## 2. Kiến trúc tổng quan — 45 giây

### Lời nói

“Backend hiện là một Spring Boot single-module về mặt Maven, nhưng được chia thành các module logic theo domain như `parser`, `graph`, `diagram`, `watcher`, `mcp` và `auth`.

Frontend Vue gọi REST API và WebSocket. Parser dùng JavaParser tạo node/edge. Service điều phối nghiệp vụ. GraphRepository cô lập phần lưu trữ Neo4j. MCP và CLI là các client/integration surface sử dụng cùng backend core.”

### Luồng cần nhớ

```text
Vue/Sigma.js
    ↓ REST / WebSocket
Spring Boot Controller
    ↓
Service / Parser / Diagram / MCP
    ↓
GraphRepository
    ↓
Neo4j
```

### Nếu hỏi “mỗi tính năng nằm trong một module đúng không?”

“Mỗi module chịu một trách nhiệm, nhưng một tính năng hoàn chỉnh thường đi qua nhiều module. Ví dụ realtime đi qua watcher, parser, graph repository, WebSocket và frontend composable.”

## 3. Import và Analyze — 60 giây

### Thao tác demo

Import một archive nhỏ hoặc mở project đã import.

### Lời nói

“Điểm vào import nằm ở `ImportController`. Controller nhận request, validate và giao cho import service. Sau khi workspace sẵn sàng, `AnalyzeServiceImpl` gọi `ParserService.parseProject`, gom node/edge, chạy các bước suy luận và gọi `GraphRepository.upsertAnalysis` để ghi graph.

Phân tích nặng được tách khỏi controller để có progress, limit và transaction. Full graph được ghi atomic, vì vậy nếu Neo4j lỗi giữa chừng thì transaction rollback thay vì để graph nửa hoàn chỉnh.”

### Show code

1. `ImportController.importArchive` hoặc `importGithub` — entry point.
2. `AnalyzeServiceImpl.analyzeProjectInternal` — orchestration.
3. `GraphRepository.upsertAnalysis` — storage contract.

### Nếu hỏi “tại sao không xử lý trong controller?”

“Controller là HTTP boundary. Logic parse và persistence nằm ở service/repository để dễ test, tái sử dụng và tránh controller quá lớn.”

## 4. Java Parser — 75 giây

### Lời nói

“Parser sử dụng JavaParser để biến file Java thành AST. Sau đó các visitor phụ trách từng concern: ClassVisitor lấy class/interface/enum, MethodVisitor lấy method/call/data-flow, FieldVisitor lấy field và SpringAnnotationVisitor lấy route/annotation.

Kết quả parser là `NodeData`, `EdgeData` và `ParseResult`. Parser không phụ thuộc Neo4j; điều này giúp phần phân tích source có thể kiểm thử độc lập với database.”

### Show code

1. `ParserServiceImpl.parseFileInternal` — tạo AST và chạy visitor.
2. `MethodVisitor.visit` — method/call/deep CPG.
3. `ParseResult` — output trung gian.

### Nếu hỏi “AI có parse source không?”

“Không. Phần lõi dùng AST và Symbol Solver, nên deterministic và test được. AI chỉ được dùng tùy chọn ở bước refine label Use Case.”

### Nếu hỏi project không compile

“AST vẫn parse được nhiều file. Symbol resolution có thể giảm độ chính xác nếu thiếu dependency; hệ thống thu warning thay vì khẳng định tuyệt đối.”

## 5. Knowledge Graph và Graph UI — 75 giây

### Thao tác demo

Mở graph, search một service/controller, bật filter và click node detail.

### Lời nói

“Các thành phần source trở thành node như Class, Method, Field, Route. Các quan hệ trở thành edge như CALLS, EXTENDS, IMPLEMENTS và INJECTS.

Service chỉ phụ thuộc `GraphRepository` interface; implementation Neo4j nằm trong `Neo4jGraphRepository`. Frontend lấy `GraphDataResponse`, chuyển thành graph Sigma.js và xử lý search, filter, focus và node detail.”

### Nếu hỏi “tại sao Neo4j?”

“Các câu hỏi chính của VibeGraph là traversal: ai gọi method này, class nào phụ thuộc node này và impact ở depth 1-3. SQL vẫn làm được nhưng thường cần recursive CTE và nhiều join. Neo4j biểu diễn trực tiếp node-edge nên phù hợp hơn với domain này. Trade-off là phải vận hành thêm database và quản lý Cypher.”

### Nếu hỏi graph lớn

“Backend cap node/edge tại HTTP và WebSocket boundary. Frontend có baseline/deep mode và các cơ chế filter/lazy expansion để giảm độ rối.”

## 6. Impact Analysis — 60 giây

### Thao tác demo

Chọn một node, mở Impact Analysis, đổi profile và depth.

### Lời nói

“Impact Analysis duyệt graph từ node mục tiêu theo depth. Ba profile sử dụng các nhóm relationship khác nhau: dependency cho CALLS/IMPORTS/EXTENDS, structural cho CONTAINS/DEFINES/HAS_METHOD và type-data-flow cho TYPE_OF/RETURNS/READS/WRITES/STEP_IN_FLOW.

Kết quả được nhóm theo khoảng cách để người dùng ưu tiên phần có nguy cơ cao hơn.”

### Nếu hỏi “chính xác 100% không?”

“Không. Reflection, dynamic proxy và runtime behavior có thể nằm ngoài static graph. Vì vậy đây là blast-radius recommendation, không phải chứng minh tuyệt đối.”

## 7. Source Viewer — 40 giây

### Thao tác demo

Từ Node Detail bấm xem source.

### Lời nói

“SourceController không tự đọc filesystem mà gọi SourceFileService dùng chung với MCP. Service kiểm tra ownership, source root, path traversal, extension, kích thước và redaction. Client chỉ nhận project-relative path và một đoạn source bounded.”

### Nếu hỏi “đọc được .env không?”

“Không. Sensitive files và đường dẫn ngoài registered source root bị từ chối.”

## 8. Gen Use Case — 75 giây

### Thao tác demo

Chuyển sang tab Diagrams, chọn full view hoặc actor/domain view.

### Lời nói

“Request bắt đầu tại `DiagramController`. `UseCaseDiagramServiceImpl` lấy full graph rồi giao cho `UseCaseInferenceEngine` suy luận actor, domain và business goal.

Các endpoint cùng domain được gom thành mục tiêu như View Products hoặc Manage Products, thay vì tạo một oval cho mỗi URL. Sau đó label được làm đẹp, relation dùng chung có thể được enrich và LLM chỉ refine label tùy chọn. `UmlUseCaseRenderer` chuyển cùng canonical model thành PlantUML và Mermaid.”

### Nếu hỏi “tại sao không cho AI sinh toàn bộ?”

“AI sinh trực tiếp sẽ khó ổn định và khó test, có thể bịa actor/relation. VibeGraph dùng deterministic inference làm tầng chính; AI chỉ refine label và có fallback.”

### Nếu hỏi “tại sao không sinh extend?”

“Extend cần optional condition và extension point ở mức nghiệp vụ. Static graph không đủ bằng chứng nên hệ thống không tự đoán.”

## 9. Realtime — 60 giây

### Thao tác demo

Sửa hoặc thêm một file Java nhỏ, save và quan sát graph cập nhật.

### Lời nói

“Server File Watcher dùng Java WatchService phát hiện CREATE, MODIFY và DELETE. Sự kiện được debounce. FileChangeBroadcaster lấy graph slice trước thay đổi, xóa dữ liệu cũ của đúng file, parse lại file nếu cần, upsert kết quả và tính delta. GraphUpdateController gửi INCREMENTAL qua STOMP; frontend patch graph đang sống nên giữ nguyên camera và zoom.”

### Nếu hỏi “tại sao không full analyze?”

“Incremental reparse giảm CPU, latency và payload. Tuy nhiên một số thay đổi ảnh hưởng global symbol resolution vẫn có thể cần full analysis.”

### Nếu hỏi CLI watch và server watcher

“CLI watch theo dõi thư mục trên máy developer rồi gửi HTTP patch. Server watcher theo dõi source root mà backend truy cập trực tiếp. Hai flow phục vụ hai mô hình triển khai khác nhau.”

## 10. MCP — 60 giây

### Lời nói

“MCP cho phép Cursor, Claude Code hoặc Kiro gọi các tool có schema như architecture, class context, impact analysis, source, related tests và change plan.

`McpServerConfig` đăng ký tool bằng Spring AI. Callback được bọc bởi `MeteredToolCallback` để áp dụng authentication, project ownership, feature gate, credit và telemetry trước khi tool chạy. MCP production sử dụng project-bound API key để giới hạn client vào đúng project.”

### Nếu hỏi “MCP khác REST?”

“REST cung cấp endpoint cho client. MCP công bố tool có tên, mô tả và schema để AI tự chọn trong reasoning. MCP vẫn tái sử dụng service lõi của backend.”

### Nếu hỏi số tool

“Em sẽ lấy runtime `tools/list` hoặc `mcp doctor` làm nguồn sự thật. Module guide hiện mô tả 18 tool; em không dựa vào số liệu cũ trong slide nếu runtime khác.”

## 11. CLI — 60 giây

### Lời nói

“CLI là client Node.js chạy trên máy developer. `vibegraph.js` dispatch command. Với push, CLI scan thư mục, áp dụng ignore rule, load snapshot cũ, tính changed/deleted, kiểm tra safety rồi gửi patch lên backend. Snapshot chỉ được cập nhật sau khi push thành công.

Lệnh watch thực hiện push baseline, dùng `fs.watch`, debounce 800ms và serialize các lần push để tránh race condition.”

### Nếu hỏi “tại sao snapshot?”

“Snapshot giúp phát hiện file thay đổi và file bị xóa mà không gửi toàn bộ project.”

### Nếu hỏi “scan lỗi thì sao?”

“CLI không gửi patch nếu scan thiếu hoặc không chắc chắn, vì một scan một phần có thể bị hiểu nhầm thành xóa hàng loạt.”

## 12. Auth và Security — 45 giây

### Lời nói

“Browser sử dụng JWT access token và refresh session. CLI/MCP sử dụng project-bound API key. Hai cơ chế được tách vì browser user session và machine-to-machine credential có lifecycle khác nhau.

Các request project đi qua ownership guard. Source access có root confinement và redaction. Login có throttle guard; API key có thể rotate hoặc revoke.”

## 13. Kết luận — 30 giây

“Giá trị chính của VibeGraph không chỉ là vẽ graph. Hệ thống tạo một knowledge layer từ source code để phục vụ visualization, impact analysis, source navigation, UML inference và AI coding context.

Giới hạn hiện tại là tập trung Java/Spring và static analysis không thấy đầy đủ runtime reflection/proxy. Hướng phát triển tiếp theo là nâng độ chính xác cross-project, tối ưu graph lớn và mở rộng thêm diagram/language khi có đủ dữ liệu đánh giá.”

## 14. Công thức trả lời mọi câu phản biện

```text
1. Trả lời trực tiếp một câu.
2. Chỉ bằng chứng trong code.
3. Nói lý do thiết kế.
4. Nêu trade-off hoặc giới hạn.
```

Ví dụ:

“Nhóm dùng Neo4j vì chức năng chính cần traversal relationship theo depth. Bằng chứng là `GraphRepository.getImpact` được implementation trong `Neo4jGraphRepository`. Cách này làm dependency query gần với domain hơn. Trade-off là hệ thống phải vận hành Neo4j và quản lý Cypher.”

## 15. Câu cứu nguy

- “Em xin giải thích theo contract: input là…, xử lý chính là…, output là…”
- “Em chưa nhớ chính xác helper này, nhưng trong pipeline trách nhiệm của nó là…”
- “Em không muốn đoán sai implementation detail; em xin mở trực tiếp method để đối chiếu.”
- “Đây là giới hạn của static analysis, nên hệ thống dùng warning/confidence/fallback.”
- “Tài liệu này phản ánh scope cũ; code và runtime hiện tại là nguồn sự thật.”
- “Phần này thành viên khác phụ trách sâu hơn, nhưng em hiểu luồng tích hợp và contract của nó.”

## 16. Những điều không nên nói sai

- Không nói AI sinh toàn bộ Use Case.
- Không nói Impact Analysis chính xác 100%.
- Không nói Neo4j luôn nhanh hơn SQL.
- Không nói CLI tự parse và lưu trực tiếp Neo4j.
- Không nói MCP scan tùy ý toàn bộ máy chủ.
- Không khẳng định Class/Sequence Diagram đã ship nếu code hiện tại không có.
- Không thuộc lòng số MCP tool từ tài liệu cũ; kiểm tra runtime.

