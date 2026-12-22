# Harness Manager — server HTTP chạy nền trên máy (MCP + API ở `127.0.0.1:4000`)

- **Ngày:** 2026-12-21
- **Trạng thái:** Đã duyệt (người dùng trả lời "ok" cho phương án trong hội thoại)
- **Thay thế một phần:** [2026-12-21-harness-central-mcp-postgres-design.md](2026-12-21-harness-central-mcp-postgres-design.md), các mục §4.2 (bố trí Docker), §5 (sơ đồ: MCP stdio), §13.1 (cấu hình MCP bằng `node <bundle>`) và §14 (`harness-api` trong Docker). Mọi mục khác của spec đó giữ nguyên.

Ký hiệu: **[NGƯỜI DÙNG]** là quyết định của người dùng; **[ĐỀ XUẤT]** là quyết định của người viết, có thể sửa.

## 1. Lý do

Người dùng không muốn mỗi client phải cấu hình `node <đường-dẫn-bundle>`. Họ muốn **một server chạy sẵn trên máy**, đăng ký bằng URL:

```bash
claude mcp add --transport http --scope user harness http://127.0.0.1:4000/mcp
```

Với 10 agent song song, một tiến trình chung cũng tốt hơn 10 tiến trình stdio. Các agent dùng chung một pool kết nối DB, một hàng đợi lệnh kiểm tra và một chỗ ghi log.

## 2. Mục tiêu, ngoài phạm vi

**Mục tiêu**
- [NGƯỜI DÙNG] Một tiến trình Node trên Windows (host) phục vụ cả MCP (`/mcp`, Streamable HTTP) lẫn API chỉ đọc của dashboard, tại `http://127.0.0.1:4000`.
- [NGƯỜI DÙNG] Tự chạy khi đăng nhập Windows, chạy ẩn, không cần bật tay.
- [NGƯỜI DÙNG] Docker chỉ còn `harness-postgres`, `harness-migrate`, `harness-web`.
- [ĐỀ XUẤT] Giữ bundle stdio `harness-mcp.mjs` làm dự phòng. Cả hai cách chạy dùng chung một core và DB.

**Ngoài phạm vi:** `.exe` đóng gói, vì Prisma 7 + adapter-pg khó đóng gói một file, và chạy ẩn bằng Task Scheduler cho cùng kết quả; token xác thực; nhiều máy; macOS/Linux autostart.

## 3. Các hướng đã cân nhắc

| Hướng | Đánh giá |
| --- | --- |
| **Server HTTP trên host, gộp MCP + API ở :4000** (chọn) | Đúng URL người dùng muốn; lệnh kiểm tra chạy thẳng trong thư mục repo trên Windows; một tiến trình cho mọi agent |
| MCP HTTP trong container `harness-api` | Loại: container Linux không chạy được `pnpm test`… trong `D:\…` với toolchain Windows |
| MCP HTTP trên host ở cổng khác, API vẫn trong Docker | Loại: hai thứ phải quản lý, URL khác cái người dùng muốn |
| Giữ stdio | Giữ làm dự phòng, không còn là cách chính |

Spike (2026-12-21): container gọi `http://host.docker.internal:4011` tới tiến trình host chỉ nghe `127.0.0.1`: **được**, host thấy kết nối đến từ `127.0.0.1`. Vì vậy server chỉ cần nghe loopback, và web trong Docker gọi `http://host.docker.internal:4000`.

## 4. Thiết kế

### 4.1 Tiến trình `harness-server` (package mới `packages/server`)
- [ĐỀ XUẤT] Fastify app gồm toàn bộ route API hiện có (`buildApp` của `packages/api`) và route `/mcp` (từ `packages/mcp`). Nghe `127.0.0.1:${HARNESS_SERVER_PORT:-4000}`.
- Bundle một file bằng tsup: `packages/server/dist/harness-server.mjs`. Như bundle MCP, tiến trình đọc `<thư mục cài>/.env`, xác định từ vị trí bundle.
- Server vẫn khởi động khi Postgres chưa lên (Docker Desktop có thể lên sau). Lỗi DB trả theo từng lời gọi, như hiện nay; `/health` báo `db:false`.
- Tiến trình ẩn không có console, nên ghi log ra `<thư mục cài>/logs/harness-server.log` (gitignore), xoay vòng khi quá 5 MB (giữ 1 bản cũ).
- `packages/api/src/index.ts` (entry chạy riêng API) bị bỏ: chỉ còn một thứ chiếm cổng 4000.

### 4.2 MCP qua Streamable HTTP
- SDK 1.32.3 `StreamableHTTPServerTransport`, chế độ có session (`Mcp-Session-Id`). Mỗi session MCP có một `McpServer` riêng (`createMcpServer(harness)`) và một transport riêng.
- POST/GET/DELETE `/mcp`. Session id lạ trả 404 để client khởi tạo lại, đúng spec MCP.
- Nhận diện repo không đổi: dùng roots nếu client hỗ trợ, nếu không thì dùng `repoRoot`, và lỗi `NEED_ROOT` hướng dẫn truyền `repoRoot`. Prompt đã yêu cầu `repoRoot` trong worktree.
- **Vòng đời session harness:**
  - Khi tool chạm tới session harness (`ctx.session(id)`), server ghi trong bộ nhớ session MCP nào chạm session harness đó cuối cùng.
  - Khi một session MCP kết thúc (client gửi DELETE, hoặc server đóng vì nhàn rỗi), mọi session harness còn `open` mà session MCP đó là người chạm cuối bị chuyển sang `abandoned`.
  - [ĐỀ XUẤT] Session MCP nhàn rỗi quá `HARNESS_MCP_IDLE_MINUTES` (mặc định 120) thì bị đóng. Client quay lại nhận 404 và khởi tạo lại; tool cần session sẽ báo `NO_OPEN_SESSION` kèm cách sửa như hiện nay.
  - `deps.pid` là pid của server. Khi server tắt: `harness.shutdown()` và `abandonForPid(pid)`, như stdio. Khi server khởi động lại, `sweepDead` theo pid tự dọn session của lần chạy trước. Tiến trình stdio dự phòng có pid riêng nên không ảnh hưởng nhau.

### 4.3 Bảo mật
- Chỉ nghe `127.0.0.1`.
- Danh sách Host cho phép: `127.0.0.1`, `localhost`, `::1`, `host.docker.internal` (bỏ `harness-api`).
- `/mcp` kiểm thêm `Origin`: có header `Origin` thì phải là `http(s)://localhost|127.0.0.1|[::1]`, ngược lại trả 403 (chống DNS rebinding, theo yêu cầu của spec MCP cho transport HTTP).
- Không có token. Đây là cùng mức tin cậy với stdio: người dùng duy nhất, máy duy nhất, mọi tiến trình local vốn đã chạy dưới quyền người dùng.

### 4.4 Tự chạy khi đăng nhập (Windows)
- `pnpm server:install` tạo Scheduled Task `HarnessServer`:
  - chạy dưới user hiện tại, khi đăng nhập;
  - chạy ở mức ưu tiên 4 (bình thường), để các lệnh verify/check không bị hạ xuống mức dưới bình thường;
  - cài đặt khai báo restart của Task Scheduler (mỗi 1 phút), nhưng chỉ có tác dụng khi việc khởi chạy task thất bại; nó không khởi động lại một chương trình đã chạy rồi thoát với mã lỗi;
  - không giới hạn thời gian chạy.
- Task gọi `wscript.exe <thư mục cài>\scripts\server\harness-server.vbs`. File VBS chạy `node <bundle>` ở cửa sổ ẩn trong một vòng lặp và chờ nó thoát: mã thoát 0 (tắt êm) thì VBS kết thúc với 0; mã khác 0 thì VBS ghi một dòng vào log, chờ 60 giây rồi chạy lại server. Đây là cơ chế tự khởi động lại khi lỗi. Sau `server:install` và `server:restart`, lệnh chờ tối đa 15 giây cho `/health` trả lời và báo kết quả. Có thêm các lệnh:
  - `pnpm server:uninstall`
  - `pnpm server:restart` (End + Run)
  - `pnpm server:status` (gọi `/health`)
  - `pnpm server` chạy foreground để dev
- Trên hệ khác Windows, `server:install` từ chối và gợi ý chạy `pnpm server`.
- Lưu ý ghi vào README: tiến trình nhận biến môi trường lúc đăng nhập. Đổi PATH hoặc cài toolchain mới thì cần `pnpm server:restart`.

### 4.5 Docker
- Bỏ service `harness-api`.
- `harness-web`: `HARNESS_API_BASE=http://host.docker.internal:4000`, `extra_hosts: ["host.docker.internal:host-gateway"]`, bỏ `depends_on: harness-api`.
- `harness-postgres` và `harness-migrate` giữ nguyên, kể cả volume `harness-manager_harness_pg_data`.

### 4.6 Cấu hình client (README)
- Claude Code: `claude mcp add --transport http --scope user harness http://127.0.0.1:4000/mcp`
- Cursor: `~/.cursor/mcp.json` → `{"mcpServers":{"harness":{"url":"http://127.0.0.1:4000/mcp"}}}`. File `.cursor/mcp.json` của repo này cũng đổi sang `url`.
- Dự phòng stdio: cấu hình cũ (`node <bundle>`), ghi là cách dự phòng.

## 5. Xử lý lỗi
- Server tắt: client nhận lỗi kết nối. README hướng dẫn `pnpm server:status` và `pnpm server:restart`.
- Postgres tắt: như hiện nay (lỗi DB có ERROR/WHY/FIX, `/health` báo `db:false`).
- Cổng 4000 bận: server thoát với thông báo rõ trong log. Launcher VBS chạy lại server sau 60 giây kể từ lần thoát lỗi (Task Scheduler không làm việc này, restart của nó chỉ áp dụng khi khởi chạy thất bại). Nếu cổng nằm trong dải Windows dành riêng (EACCES), thông báo nêu lệnh `netsh int ipv4 show excludedportrange protocol=tcp`.

## 6. Kiểm thử
- MCP HTTP end-to-end bằng `StreamableHTTPClientTransport` của SDK, với server trong tiến trình test ở cổng ngẫu nhiên:
  - initialize → tools/list → gọi tool có `repoRoot`;
  - hai session MCP song song tách biệt;
  - DELETE → session harness `abandoned`;
  - đóng vì nhàn rỗi, dùng đồng hồ tiêm vào;
  - session id lạ → 404;
  - `Origin`/`Host` lạ → 403.
- Smoke test bundle `harness-server.mjs`: khởi động, `/health`, initialize qua HTTP, tắt sạch.
- Script cài autostart: unit test lệnh và tham số sinh ra. Test không bao giờ đăng ký task thật.

## 7. Để lại cho builder
Chi tiết tích hợp Fastify với transport Node (`reply.hijack()` + `request.raw`/`reply.raw`); cấu trúc file trong `packages/server`; cách xoay vòng log.
