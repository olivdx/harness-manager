# Harness Manager — Harness tập trung qua MCP, PostgreSQL, chạy song song nhiều agent, repo không dấu vết AI

- **Ngày:** 2026-12-21
- **Trạng thái:** Bản nháp chờ duyệt (đã qua một vòng đọc thử của reviewer); §4.2, §5, §13.1, §14 thay một phần bởi 2026-12-21-harness-host-http-server-design.md
- **Thay thế:** bổ sung và thay một phần [2026-06-07-harness-db-source-of-truth-design.md](2026-06-07-harness-db-source-of-truth-design.md): SQLite → PostgreSQL, bỏ Langfuse, harness tự chạy kiểm tra, hỗ trợ nhiều agent song song
- **Tham chiếu:** khóa *Learn Harness Engineering* (https://walkinglabs.github.io/learn-harness-engineering/vi/), Bài 01–14

Ký hiệu: **[NGƯỜI DÙNG]** là quyết định của người dùng; **[ĐỀ XUẤT]** là quyết định của người viết spec, có thể sửa.

---

## 1. Mục đích và lý do

Một hệ thống **tập trung** quản lý harness cho nhiều repo:
- AI agent (Cursor, Claude Code) lấy toàn bộ context và quy trình **qua MCP server**, không đọc file nào trong repo.
- Nhiều agent có thể **làm song song nhiều task** trên cùng một repo, mỗi agent trong một git worktree riêng.
- Người dùng **quan sát trực tiếp** trên dashboard: agent nào đang giữ task nào, lệnh kiểm tra nào đang chạy, task nào đã sẵn sàng merge.

**Lý do (của người dùng):**
- Repo phải **sạch, không có dấu vết AI**: không AGENTS.md, CLAUDE.md, `.cursor/rules`, file plan, file progress, không attribution AI trong commit.
- Quản lý được luồng làm việc của từng harness, và tận dụng việc nhiều task có thể làm cùng lúc (vd 10 task độc lập → 10 agent).

Thiết kế cố ý đi ngược Bài 03 ("repo là nguồn sự thật"). Mục tiêu thật của Bài 03 là một session mới luôn tìm được context. Thiết kế đạt mục tiêu đó bằng cách biến MCP thành **cửa vào bắt buộc**, rồi bù những gì mất đi (mục 19).

Các khoảng trống so với khóa học mà code hiện tại còn thiếu, và cách thiết kế lấp:

| Khoảng trống hiện tại | Bài | Thiết kế này |
| --- | --- | --- |
| Agent tự đánh dấu `passing` bằng một chuỗi `evidence` tự gõ | 08, 09 | Server **tự chạy** lệnh verification; chỉ chuyển `passing` khi lệnh chạy thành công |
| WIP=1 chỉ cảnh báo, và tính theo cả repo | 07 | Chặn hẳn, tính **theo từng worktree** (mỗi agent một task) |
| Không làm song song được | 13, 14 | Nhận task nguyên tử, worktree riêng, phụ thuộc giữa task, hàng đợi chạy lệnh |
| Không có phase khởi tạo | 06 | Repo có trạng thái `initializing → ready` và bước kiểm tra sẵn sàng |
| "Bàn giao sạch" chỉ xem còn feature `active` | 12 | Chạy build/test, kiểm working tree, quét code debug, quét dấu vết AI |
| Quan sát qua Langfuse, chỉ có danh sách tool call | 11 | Diễn biến session và lần chạy lệnh lưu trong Postgres; dashboard có màn hình trực tiếp |
| Hướng dẫn quy trình phải để trong `.cursor/rules` của repo | 04 | Gửi qua MCP `instructions`, prompts, và phản hồi của `get_context` |
| Plan ghi vào `docs/superpowers/plans/` trong repo | 03, 05 | Lưu trên server (bảng `Document`) |

## 2. Mục tiêu, ngoài phạm vi, phản mục tiêu

**Mục tiêu**
- Toàn bộ state của harness nằm trong PostgreSQL chạy bằng Docker trên máy người dùng.
- Một agent làm trọn một vòng (vào ca → nhận task → làm → kiểm tra → bàn giao) mà không cần file nào trong repo.
- Chạy được N agent song song trên cùng repo, từ Claude Code hoặc Cursor, không agent nào lấy trùng task, không agent nào giẫm lên worktree của agent khác.
- Server, không phải agent, quyết định task nào đã `passing`.
- Dashboard chỉ đọc cho thấy: các agent đang chạy và task họ giữ, lần chạy lệnh kèm output, diễn biến session, danh sách sẵn sàng merge, các lần bàn giao chưa sạch.

**Ngoài phạm vi (YAGNI)**
- Nhiều người dùng, nhiều máy, đăng nhập.
- Harness tự gọi hay tự tạo agent (hướng B: Claude Agent SDK). Claude Code/Cursor mới là bên tạo agent; harness chia task và giám sát. Mô hình dữ liệu không được chặn đường thêm hướng B sau này.
- **Tự động merge.** [NGƯỜI DÙNG] Người dùng tự review và merge; harness chỉ đánh dấu "sẵn sàng merge" và phát hiện khi đã merge.
- Harness tự tạo hoặc xóa worktree. Claude Code và Cursor tự quản lý worktree; trường hợp mở terminal tay thì người dùng chạy `git worktree add`.
- Theo dõi token, chi phí LLM (Langfuse). Nếu cần thì bật OpenTelemetry của Claude Code ở cấp user.
- Sửa dữ liệu từ dashboard.
- Chuyển dữ liệu từ SQLite cũ. Bắt đầu với DB trống.

**Phản mục tiêu** (xảy ra thì coi như thất bại, dù vẫn "chạy")
- Harness ghi bất kỳ file nào vào repo được quản lý.
- Agent có cách đưa task lên `passing` mà server không chạy lệnh kiểm tra.
- Hai agent cùng nhận một task, hoặc cùng làm trong một worktree.
- MCP phải chạy trong Docker mới kiểm tra được code.

## 3. Ràng buộc

- Một người dùng, một máy, Windows 10 (cũng phải chạy được trên macOS/Linux).
- MCP chạy **trên host** qua stdio, do Cursor/Claude Code khởi động, vì lệnh kiểm tra cần đúng toolchain của từng repo và thư mục repo thật. Có thể có **nhiều tiến trình MCP cùng lúc**: Cursor tạo một tiến trình cho mỗi cửa sổ; Claude Code dùng một tiến trình chung cho session chính và các subagent.
- Agent song song phải **chạy trên máy này**. Cloud/Background Agent của Cursor và session cloud của Claude Code chạy ở máy khác, không tới được MCP trên host.
- PostgreSQL, API và dashboard chạy bằng Docker Compose, chỉ bind `127.0.0.1`.
- Giữ stack hiện có: Nx + pnpm monorepo, TypeScript, Prisma v7, Fastify, Next.js, Vitest, `@modelcontextprotocol/sdk`.
- Trong repo được quản lý **được phép** có thứ kỹ thuật bình thường: test, lint, script, Makefile, lockfile. Đó không phải dấu vết AI; chính là "Phản hồi" mà Bài 02 coi là có giá trị nhất.
- [NGƯỜI DÙNG] Luật không dấu vết **không áp** cho chính repo harness-manager: spec/plan của nó vẫn ở `docs/superpowers/`, commit như bình thường.

## 4. Các hướng đã cân nhắc

**4.1 Harness thụ động hay chủ động** — [NGƯỜI DÙNG] *Chọn A, thụ động*
- **A:** agent trong Cursor/Claude Code gọi MCP để lấy context, nhận task, ghi state, nhờ server chạy kiểm tra. Song song do client tạo agent (subagent của Claude Code, chế độ nhiều agent của Cursor). Vòng lặp tự chạy (Bài 13) dùng `/goal`, `/loop` có sẵn.
- **B:** hệ thống tự gọi agent qua Claude Agent SDK theo đồ thị. Loại vì là một sản phẩm thứ hai, tốn token, khó debug.

**4.2 Bố trí Docker** — [NGƯỜI DÙNG] *Chọn: Postgres, API, web trong Docker; MCP trên host*
- **Loại: MCP trong Docker + mount repo**, vì phải cài toolchain của mọi repo vào image, phải đổi đường dẫn Windows sang Linux, mount dễ hỏng.
- **Loại: MCP trong Docker + runner trên host**, vì hai tiến trình và một giao thức, chỉ đáng khi có nhiều máy.

**4.3 Quan sát** — [NGƯỜI DÙNG] *Chọn: tự ghi vào Postgres, bỏ Langfuse*
- Ở hướng A harness không gọi LLM, nên Langfuse chỉ thấy danh sách tool call, đổi lại phải chạy thêm 6 container.

**4.4 Lưu trữ** — [NGƯỜI DÙNG] *PostgreSQL*. Phụ lợi: hết lỗi ABI của `better-sqlite3`; transaction và row lock của Postgres phục vụ việc nhận task song song.

**4.5 Merge** — [NGƯỜI DÙNG] *Người dùng tự review và merge*
- **Loại: hàng đợi merge do harness chạy.** Người dùng muốn giữ quyền merge.

**4.6 Ai tạo worktree** — [ĐỀ XUẤT] *Client tạo, harness nhận diện*
- Claude Code (subagent có `isolation: worktree`) và Cursor (chế độ nhiều agent) đã tự tạo worktree. Harness chỉ cần nhận ra một worktree thuộc repo nào. Loại phương án harness tự tạo worktree, vì khi đó agent phải làm việc ở thư mục ngoài workspace của client, dễ vướng quyền và vướng cwd.

## 5. Kiến trúc tổng thể

```
┌────────────────────────────────── Máy của bạn ───────────────────────────────────┐
│                                                                                  │
│  Claude Code / Cursor                                                            │
│   ├─ agent điều phối ────┐   repo chính (nhánh main)                             │
│   ├─ worker 1 ───────────┤   worktree A, nhánh riêng, giữ task F01               │
│   ├─ worker 2 ───────────┤   worktree B, nhánh riêng, giữ task F02               │
│   └─ worker N ───────────┤   …                                                   │
│                          │ stdio (một hoặc nhiều tiến trình MCP)                 │
│                          ▼                                                       │
│                 harness MCP (Node, trên host)                                    │
│                  ├─ nhận task nguyên tử (transaction Postgres)                   │
│                  ├─ chạy verify / check trong đúng worktree (hàng đợi chung)     │
│                  └─ ghi session events, heartbeat                                │
│                          │ postgresql://localhost:5434                           │
│  ┌──────────── Docker ───▼─────────────────────────────────────────────────────┐ │
│  │  harness-postgres ◀── harness-api :4000 ◀── harness-web :3000              │ │
│  │  (volume harness_pg_data)        harness-migrate (chạy một lần)            │ │
│  └─────────────────────────────────────────────────────────────────────────────┘ │
│                                                                                  │
│  Trình duyệt ─▶ dashboard: agent nào giữ task nào, lệnh nào đang chạy,            │
│                 task nào sẵn sàng merge                                          │
│  Bạn ─▶ review và merge tay các nhánh "sẵn sàng merge"                           │
└──────────────────────────────────────────────────────────────────────────────────┘
```

**Ánh xạ sang 5 phần của harness (Bài 02):**

| Phần | Nằm ở đâu |
| --- | --- |
| Hướng dẫn | MCP `instructions` + prompts; phản hồi `harness_get_context` (luật, hard constraints, agent roles); tài liệu chủ đề (`Document` kind `topic`) trả về dạng mục lục, đọc khi cần (Bài 04) |
| Công cụ | Các MCP tool ở mục 10; shell của chính agent |
| Môi trường | `setupCommand` + kiểm tra sẵn sàng; worktree riêng cho mỗi agent; lockfile, version pin của repo |
| Trạng thái | Postgres: feature (task), ghi chú repo, decision, document, session |
| Phản hồi | Runner chạy verify/check; báo cáo bàn giao; lỗi định dạng ERROR / WHY / FIX (Bài 10) |

**Các package:**

| Package | Vai trò |
| --- | --- |
| `packages/core` | Schema Zod, Prisma client (Postgres), store, luật nghiệp vụ, nhận diện repo/worktree qua git, nhận task, runner + hàng đợi, các bước kiểm tra, ghi event |
| `packages/mcp` | MCP server stdio: tool, `instructions`, prompts, session theo worktree, heartbeat |
| `packages/api` | REST (Fastify), chỉ đọc |
| `packages/web` | Dashboard Next.js, chỉ đọc, có màn hình trực tiếp |

## 6. Mô hình làm việc song song

### 6.1 Khái niệm

| Khái niệm | Định nghĩa |
| --- | --- |
| **Repo** | Một dự án, nhận diện bằng commit gốc (mục 7). Mọi worktree và mọi bản clone của nó cùng thuộc một repo |
| **Worktree** | Một thư mục làm việc của repo: bản checkout chính hoặc một git worktree. Nhận diện bằng đường dẫn tuyệt đối đã chuẩn hóa (`git rev-parse --show-toplevel`) |
| **Agent** (theo nghĩa vận hành) | Bất cứ thứ gì đang làm trong một worktree. Harness không cần biết đó là subagent Claude, agent Cursor hay một cửa sổ terminal: **một worktree = một agent** |
| **Session** | Một lượt làm việc trong một worktree, từ `get_context` tới `handoff`. Mỗi worktree có tối đa một session `open`. [ĐỀ XUẤT] Gọi `get_context` lại trong cùng worktree thì dùng lại session đang mở; `startCommit` giữ nguyên từ lúc mở. Hai cuộc chat cùng mở một worktree thì dùng chung session |
| **Claim** | Một task được giữ bởi một worktree. **WIP=1 theo worktree**: mỗi worktree giữ tối đa một task `active`. Claim gắn với worktree chứ không gắn với session, nên session sau trong cùng worktree tiếp tục được task dở |

### 6.2 Vòng đời một task (feature)

```
                 claim                verify OK               bạn merge
 not_started ───────────▶ active ─────────────────▶ passing ─────────────▶ merged
     ▲   ▲                 │  │                    (sẵn sàng merge)
     │   └── release ──────┘  └─▶ blocked (kèm lý do) ── release ──▶ not_started
     └────────────── reopen (kèm lý do, từ passing hoặc merged) ─────────────┘
```

- **not_started:** đã có `behavior` + `verification` + `dependsOn`.
- **active:** đang được một worktree giữ, trên một nhánh không phải nhánh chính.
- **passing:** server đã chạy lệnh verification thành công trên một commit sạch của nhánh đó. Đây là trạng thái **"sẵn sàng merge"**. Server lưu commit, nhánh, `mergeBase` và thống kê diff (số file, dòng thêm/xóa) để người dùng review.
- **merged:** commit đã pass nằm trong nhánh chính. Phát hiện tự động khi merge thường hoặc fast-forward (`git merge-base --is-ancestor`), chạy mỗi khi MCP xử lý `get_context`, `list_features`, `claim_task`. Merge kiểu squash làm mất quan hệ tổ tiên, nên có `harness_mark_merged` để đánh dấu tay. Khi `merged`, claim được gỡ khỏi worktree.
- **blocked:** kẹt, có `blockedReason`; vẫn giữ claim cho tới khi release.
- **Phụ thuộc:** task chỉ nhận được khi mọi task trong `dependsOn` đã `merged`. Lý do: nhánh mới tách từ main phải có sẵn code của task phụ thuộc.

### 6.3 Luồng chạy song song

**Claude Code:**
1. Bạn nói với session chính, vd "chạy song song các task sẵn sàng, tối đa 5" (hoặc dùng prompt `harness-dispatch`).
2. Agent điều phối gọi `harness_get_context`, rồi `harness_list_features(ready: true)`.
3. Với mỗi task (tối đa N), agent điều phối tạo một subagent có worktree riêng, giao prompt `harness-worker`.
4. Mỗi worker: `harness_get_context(repoRoot = cwd của nó)` → `harness_claim_task` → code + commit → `harness_verify_feature` → `harness_handoff`.
5. Bạn theo dõi trên dashboard, rồi review và merge các nhánh "sẵn sàng merge".

**Cursor:** harness làm y hệt. Bạn mở N agent song song (chế độ nhiều agent dùng worktree của Cursor), mỗi agent nhận prompt `harness-worker`. **Không cần chỉ định task**: `harness_claim_task` không truyền `key` sẽ tự lấy task sẵn sàng kế tiếp một cách nguyên tử, nên N worker giống hệt nhau vẫn mỗi người một task. Builder kiểm tra cơ chế chạy song song trên bản Cursor hiện hành.

**Một agent, không song song:** vẫn dùng mô hình trên; agent làm trong bản checkout chính nhưng phải ở một nhánh riêng (luật R9).

### 6.4 Vòng lặp tự chạy (Bài 13)

[ĐỀ XUẤT] `harness_get_context` trả về `queue` (số task theo trạng thái) và `done: boolean` (không còn task `not_started`, `active` hay `blocked`). `/goal` dùng `done` làm điều kiện dừng; `/loop` lặp prompt `harness-worker`. Mỗi vòng lặp là một session riêng (vào ca → nhận task → bàn giao).

## 7. Nhận diện repo và worktree

- Mọi tool nhận `repoRoot`: đường dẫn tuyệt đối của worktree mà agent đang làm. Nếu client hỗ trợ MCP roots và chỉ có một root thì `repoRoot` thành tùy chọn. Builder kiểm tra mức hỗ trợ thực tế; thiết kế không phụ thuộc vào roots.
- Server chạy `git -C <repoRoot> rev-parse --show-toplevel` để có **đường dẫn worktree**, rồi lấy **commit gốc** (`git rev-list --max-parents=0 HEAD`; nhiều commit gốc thì lấy commit cũ nhất) làm **khóa repo** (`Repo.rootCommit`, unique). Khóa này ổn định khi đổi tên thư mục, đổi remote, clone ra chỗ khác, hay dùng worktree.
- **Nhánh chính:** `Repo.mainBranch` nếu có đặt; không thì lấy từ `origin/HEAD`, không có nữa thì dùng `main`.
- Các trường hợp:
  - Không phải git repo, hoặc chưa có commit nào: lỗi kèm cách sửa.
  - **Repo chưa đăng ký:** [ĐỀ XUẤT] `get_context` **không báo lỗi**, trả `{ managed: false }`, và agent làm việc bình thường. Chỉ gọi `harness_init` khi người dùng yêu cầu. Harness là tùy chọn theo từng repo.
  - **Commit gốc đổi** (người dùng viết lại lịch sử để xóa attribution cũ): repo trông như chưa đăng ký. Nếu đường dẫn trùng `localPath` của một repo đã đăng ký, `get_context` gợi ý `harness_relink`, tool này cập nhật `rootCommit`.
- `Repo.localPath` lưu đường dẫn bản checkout chính lần cuối thấy, chỉ để hiển thị. **Lệnh kiểm tra luôn chạy trong worktree của lời gọi**, hoặc trong worktree đang giữ claim.

## 8. Mô hình dữ liệu (PostgreSQL, Prisma)

Dùng kiểu gốc của Postgres: `enum` cho trạng thái, `jsonb` cho mảng và object. Tên trường là gợi ý; builder điều chỉnh được nếu giữ nguyên ý nghĩa. Mọi quan hệ tới `Repo` dùng `onDelete: Cascade`.

```prisma
enum RepoStatus    { initializing ready }
enum FeatureState  { not_started active blocked passing merged }
enum SessionStatus { open clean unclean abandoned }
enum DocKind       { spec plan topic note }
enum RunKind       { feature check setup }
enum RunStatus     { queued running passed failed timed_out error }
enum EventKind     { tool_call state_change run }

model Repo {
  id              String     @id @default(cuid())
  rootCommit      String     @unique          // khóa repo
  name            String
  localPath       String                      // bản checkout chính, chỉ để hiển thị
  remoteUrl       String?
  mainBranch      String?                     // null = tự phát hiện
  description     String?
  status          RepoStatus @default(initializing)
  hardConstraints Json       @default("[]")   // string[]
  setupCommand    String?                     // vd "pnpm install"
  checkCommands   Json       @default("[]")   // {name, command, timeoutSec, exclusive}[] — build/test/lint
  debugPatterns   Json       @default("[]")   // regex; rỗng = dùng mặc định
  traceGuard      Json       @default("{}")   // ghi đè danh sách mặc định (mục 12.4)
  shell           String?                     // null = shell mặc định của OS
  createdAt       DateTime   @default(now())
  updatedAt       DateTime   @updatedAt
}

model Feature {
  id                   String       @id @default(cuid())
  repoId               String
  key                  String                    // "F01"
  behavior             String
  verification         String                    // lệnh shell; exit 0 = đạt
  timeoutSec           Int?
  exclusive            Boolean      @default(false) // chạy độc quyền trong repo (vd E2E dùng cổng cố định)
  dependsOn            Json         @default("[]")  // key của các task phải merged trước
  state                FeatureState @default(not_started)
  blockedReason        String?
  // claim
  claimWorktree        String?                   // đường dẫn worktree đang giữ
  claimBranch          String?
  claimedAt            DateTime?
  pauseNote            String?                   // ghi chú khi bàn giao giữa chừng
  // kết quả
  passedRunId          String?      @unique      // VerificationRun đã đưa lên passing
  stale                Boolean      @default(false) // nhánh có commit mới sau lần pass
  regressed            Boolean      @default(false) // lần chạy lại sau khi pass bị thất bại
  mergedAt             DateTime?
  verificationEditedAt DateTime?                 // lệnh verification bị sửa sau khi tạo
  createdAt            DateTime     @default(now())
  updatedAt            DateTime     @updatedAt
  @@unique([repoId, key])
}

model Agent    { id String @id @default(cuid()); repoId String; key String; role String; model String?; tools Json @default("[]"); instructions String; @@unique([repoId, key]) }
model Decision { id String @id @default(cuid()); repoId String; key String; date String; title String; rationale String; rejected String?; constraints String?; createdAt DateTime @default(now()); @@unique([repoId, key]) }

// Ghi chú cấp repo. Phần "đã xong / đang làm / bị kẹt" suy ra từ trạng thái feature (Bài 08),
// không lưu thành mảng tự do nữa, nên nhiều agent không ghi đè lên nhau.
model RepoNotes {
  repoId      String   @id
  knownIssues Json     @default("[]")
  nextSteps   Json     @default("[]")
  updatedAt   DateTime @updatedAt
}

model Document {                       // spec, plan, tài liệu chủ đề, ghi chú — thay cho file trong repo
  id          String   @id @default(cuid())
  repoId      String
  kind        DocKind
  slug        String
  title       String
  trigger     String?                  // "đọc khi sửa schema DB" (Bài 04)
  body        String                   // markdown
  featureKeys Json     @default("[]")
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([repoId, slug])
}

model Session {
  id            String        @id @default(cuid())
  repoId        String
  worktreePath  String
  status        SessionStatus @default(open)
  branch        String
  startCommit   String
  endCommit     String?
  pid           Int                       // tiến trình MCP chạm vào gần nhất
  lastSeenAt    DateTime      @default(now())
  startedAt     DateTime      @default(now())
  endedAt       DateTime?
  summary       String?
  notes         Json?                     // {completed, nextSteps, knownIssues, testStatus} khi bàn giao
  handoffReport Json?
  forceReason   String?
  // Tối đa một session open cho mỗi worktreePath: dùng partial unique index (SQL thô trong migration).
}

model SessionEvent {
  id         String    @id @default(cuid())
  sessionId  String
  at         DateTime  @default(now())
  kind       EventKind
  name       String                      // tên tool, hoặc "F03: active→passing"
  input      Json?                       // tóm tắt, cắt ngắn
  output     Json?
  ok         Boolean
  durationMs Int?
}

model VerificationRun {
  id         String    @id @default(cuid())
  repoId     String
  sessionId  String?
  featureId  String?
  kind       RunKind
  status     RunStatus
  command    String
  cwd        String                      // worktree
  shell      String?
  exclusive  Boolean   @default(false)
  pid        Int?                        // tiến trình MCP sở hữu lần chạy
  exitCode   Int?
  durationMs Int?
  stdoutTail String    @default("")      // tối đa 64 KB cuối
  stderrTail String    @default("")
  branch     String
  commitSha  String
  dirty      Boolean
  mergeBase  String?                     // với nhánh chính, khi pass
  diffStat   Json?                       // {files, insertions, deletions}, khi pass
  queuedAt   DateTime  @default(now())
  startedAt  DateTime?
  finishedAt DateTime?
}
```

## 9. Luật nghiệp vụ do server áp

| # | Luật | Bài |
| --- | --- | --- |
| R1 | **WIP=1 theo worktree:** worktree đã giữ một task `active` thì không nhận thêm. Trả lỗi, không chỉ cảnh báo | 07 |
| R2 | **Chỉ server đưa lên `passing`:** qua `harness_verify_feature`, khi task đang `active` và do chính worktree này giữ, lệnh thoát mã 0, **working tree sạch** (evidence gắn với một commit tái lập được) | 08, 09 |
| R3 | **Chỉ sửa lệnh verification khi `not_started` hoặc `blocked`.** Mỗi lần sửa ghi event và đặt `verificationEditedAt`; dashboard gắn cờ | 08 |
| R4 | **Chặn lệnh kiểm tra rỗng nghĩa:** từ chối `true`, `exit 0`, `:`, lệnh chỉ có `echo …`, chuỗi rỗng (danh sách mẫu, builder hoàn thiện) | 09 |
| R5 | **Cổng khởi tạo:** repo chưa `ready` thì không nhận task nào | 06 |
| R6 | **Có session mới được ghi** (trừ `init`, `relink`, `get_context`) | 05, 12 |
| R7 | **Chạy lại task đã `passing`** (gọi `verify_feature` lần nữa) được phép: thất bại thì bật cờ `regressed`, không hạ trạng thái. [ĐỀ XUẤT] | 08 |
| R8 | **Hàng đợi chạy lệnh:** mỗi worktree chạy một lệnh tại một thời điểm; cả máy chạy tối đa `HARNESS_MAX_PARALLEL_RUNS` lệnh (mặc định nửa số CPU, tối thiểu 1); lệnh `exclusive` chờ cho tới khi repo không còn lệnh nào khác đang chạy. Hàng đợi phải hoạt động **xuyên tiến trình** (vd Postgres advisory lock) | 13 |
| R9 | **Không nhận task trên nhánh chính:** worktree phải ở một nhánh riêng. Lỗi kèm cách sửa (`git switch -c …`) | 13 |
| R10 | **Nhận task nguyên tử:** trong một transaction có khóa dòng (`FOR UPDATE SKIP LOCKED` khi lấy "task kế tiếp"). Task nhận được khi: repo `ready`, task `not_started`, mọi `dependsOn` đã `merged` | 07, 14 |
| R11 | **Mở lại** (`passing`/`merged` → `not_started`) bắt buộc có lý do; xóa `passedRunId`, ghi event. [ĐỀ XUẤT] | 08 |
| R12 | **Worktree biến mất** (bị client dọn) mà còn giữ claim: lần xử lý kế tiếp của MCP phát hiện qua kiểm tra thư mục, trả task về `not_started`, ghi event | 12 |

R3 và R4 không kín hoàn toàn: agent vẫn có thể đưa task về `not_started`, sửa lệnh, rồi nhận lại. Lớp phòng thủ cuối là nhật ký sự kiện cộng việc người dùng xem dashboard khi review trước khi merge. Ghi rõ để không ai tưởng là kín.

## 10. MCP tools

`repoRoot` có ở mọi tool (mục 7). [ĐỀ XUẤT] Mọi chuỗi trả cho agent viết bằng **tiếng Anh**, thống nhất với code hiện tại.

| Tool | Việc làm |
| --- | --- |
| `harness_init` | Đăng ký repo (khóa = commit gốc), lưu config (`name`, `description`, `hardConstraints`, `setupCommand`, `checkCommands`, `mainBranch`, `shell`), tạo 4 agent mặc định (planner, coder, reviewer, architect; lấy nội dung từ prompt hiện có trong README), trạng thái `initializing`. Chỉ gọi khi người dùng yêu cầu |
| `harness_relink` | Gắn repo đã đăng ký với commit gốc mới sau khi viết lại lịch sử |
| `harness_update_config` | Sửa config, không đụng feature, agent, decision |
| `harness_get_context` | **Vào ca.** Repo chưa đăng ký → `{ managed: false }`. Ngược lại: mở hoặc dùng lại session của worktree; cập nhật trạng thái `merged`, `stale`, worktree biến mất. Trả về: luật vận hành; thông tin repo, hard constraints, lệnh setup/check; agent roles; **claim hiện tại của worktree này** (kèm `pauseNote` nếu có); `queue` và `done`; các task đang `active` ở worktree khác (để biết ai đang làm gì); vài task sẵn sàng kế tiếp; danh sách sẵn sàng merge; ghi chú repo; mục lục decision gần đây; mục lục document (slug, title, trigger); trạng thái sẵn sàng nếu còn `initializing`; cảnh báo từ session trước của worktree này (`unclean`/`abandoned` kèm lý do) |
| `harness_list_features` | Lọc theo `state` hoặc `ready: true` (nhận được ngay); kèm lần chạy gần nhất, cờ `stale`/`regressed`/lệnh bị sửa |
| `harness_upsert_feature` | Tạo/sửa task ở trạng thái `not_started` hoặc `blocked` (`behavior`, `verification`, `dependsOn`, `timeoutSec`, `exclusive`). Không đặt được `active`/`passing`/`merged`. Áp R3, R4 |
| `harness_claim_task` | Nhận task (`key`, hoặc bỏ trống để lấy task sẵn sàng kế tiếp). Áp R1, R5, R9, R10. Ghi `claimWorktree`, `claimBranch` |
| `harness_release_task` | Trả task về `not_started` hoặc `blocked`, kèm lý do; gỡ claim |
| `harness_reopen_feature` | Áp R11 |
| `harness_mark_merged` | Đánh dấu tay `merged` (dùng khi merge kiểu squash) |
| `harness_verify_feature` | Chạy lệnh verification của task (mục 11.1). Đạt và thỏa R2 → `passing`, lưu `mergeBase` + `diffStat`. Với task đã `passing` → R7 |
| `harness_run_checks` | Chạy `checkCommands` trong worktree bất cứ lúc nào; đây là vòng phản hồi, không đổi trạng thái |
| `harness_get_run` | Xem kết quả một lần chạy (dùng khi lần chạy lâu hơn thời gian chờ) |
| `harness_check_readiness` | Kiểm tra sẵn sàng (mục 11.3). Đạt → repo `ready` |
| `harness_update_notes` | Thêm/bớt mục trong `knownIssues`, `nextSteps` của repo (thao tác thêm/xóa từng mục, không ghi đè cả mảng) |
| `harness_add_decision` / `harness_list_decisions` | Ghi / đọc decision |
| `harness_upsert_agent` | Tạo/sửa role |
| `harness_save_doc` / `harness_get_doc` / `harness_list_docs` | Spec, plan, tài liệu chủ đề, ghi chú — **thay cho file trong repo** |
| `harness_handoff` | **Tan ca** (mục 11.4). Sạch → đóng session `clean`. Chưa sạch → **giữ session mở**, trả danh sách vấn đề; nếu agent không xử lý được (vd hết context), gọi lại với `force: true` + `reason` → đóng `unclean` |

**Bỏ:** `harness_set_feature_passing`, `harness_get_progress`, `harness_update_progress` (thay bằng `harness_update_notes` + ghi chú bàn giao). Builder được gộp các tool chỉ đọc nếu thấy bớt được mà không mất ý nghĩa.

## 11. Chạy lệnh và các bước kiểm tra

### 11.1 Runner (`core`)

- Chạy lệnh qua shell trong worktree. Mặc định là shell của OS (Windows: `cmd.exe`); repo đặt được `shell` (vd `powershell`, đường dẫn Git Bash).
- Trước khi chạy: ghi `branch`, `commitSha`, `dirty` (từ `git status --porcelain`). Lần chạy vào hàng đợi (R8) với trạng thái `queued`.
- Timeout: `feature.timeoutSec` → `checkCommands[].timeoutSec` → mặc định 600 giây. Hết giờ thì **kill cả cây tiến trình** (Windows cần `taskkill /T /F` hoặc thư viện tương đương).
- Lưu tối đa 64 KB cuối của stdout và stderr. Trả cho agent: trạng thái, mã thoát, thời gian, khoảng 100 dòng cuối, cùng `runId` để xem toàn bộ trên dashboard.
- **Chạy lâu:** tool chờ tối đa `waitSec` (mặc định 120 giây, tính cả thời gian xếp hàng). Xong trước thì trả kết quả; chưa xong thì trả `{ runId, status }` và lệnh vẫn chạy tiếp; agent gọi `harness_get_run` sau. Khi kết quả về, R2/R7 vẫn được áp. Gửi MCP progress notification trong lúc chờ nếu client hỗ trợ.
- Lần chạy thuộc về tiến trình MCP đã khởi động nó (`pid`). Tiến trình đó chết thì lần chạy chết theo; tiến trình MCP nào gặp dòng `running`/`queued` có `pid` không còn sống sẽ chuyển nó sang `error`.
- Server chỉ chạy các lệnh đã lưu trong DB (verification, `checkCommands`, `setupCommand`). Agent vốn đã có shell, nên không cấp thêm quyền; quyền chạy là quyền của người dùng.

### 11.2 Heartbeat và session bị bỏ dở

- Mỗi tool call cập nhật `Session.lastSeenAt` và `pid`.
- Khi stdin của tiến trình MCP đóng: các session `open` mà `pid` là tiến trình này → `abandoned`.
- Khi xử lý `get_context` hay `claim_task` của một repo, tiến trình MCP kiểm tra các session `open` khác của repo: `pid` không còn sống trên máy (một máy nên kiểm tra được) → `abandoned`.
- Session `abandoned` **không** gỡ claim: claim thuộc worktree, nên session sau trong cùng worktree tiếp tục được. Dashboard hiện claim đó là "mồ côi" cho tới khi có session mới hoặc bị release.
- Dashboard tính trạng thái trực tiếp của session: **đang làm** (có event trong 5 phút gần nhất), **đang chạy lệnh** (có lần chạy `queued`/`running`), **im lặng** (quá 5 phút không có event).

### 11.3 Kiểm tra sẵn sàng (Bài 06)

`harness_check_readiness` đạt khi đủ:
1. `setupCommand` (nếu có) chạy thành công.
2. Có ít nhất một `checkCommand`, và mọi `checkCommand` đều chạy thành công.
3. Có ít nhất 3 task, task nào cũng có lệnh verification hợp lệ (qua R4).
4. Working tree sạch.
5. **Không có dấu vết AI trong các file git đang theo dõi** (mục 12.4, phần file). [ĐỀ XUẤT] Repo nào có AGENTS.md hay `.cursor/` từ trước thì phải dọn trong phase khởi tạo, để các lần bàn giao sau không fail vì việc của người khác.

Chưa đạt thì trả danh sách còn thiếu theo định dạng ERROR / WHY / FIX. `instructions` dặn: session khởi tạo không viết code feature.

### 11.4 Kiểm tra bàn giao (Bài 12)

`harness_handoff` chạy lần lượt trên **worktree của session** và gom mọi vấn đề vào `handoffReport`:
1. **Check:** mọi `checkCommands` chạy thành công. [ĐỀ XUẤT] Bỏ qua bước này nếu session không giữ claim và không có commit mới (vd agent điều phối chỉ đọc), để khỏi chạy test vô ích song song với các worker.
2. **Working tree sạch.**
3. **Claim:** task worktree đang giữ phải ở một trong các trạng thái sau:
   - `passing` và không `stale`;
   - đã release;
   - vẫn `active` nhưng **có `pauseNote`** (đã làm gì, còn gì), truyền vào lời gọi handoff. Session sau trong worktree này đọc được ghi chú qua `get_context`.
4. **Stale:** task `passing` mà nhánh có commit mới sau lần pass → phải verify lại.
5. **Code debug:** quét các dòng **thêm mới** trong `git diff <startCommit>..HEAD` theo `debugPatterns`. Mặc định: `console.log`, `debugger`, `print(` của Python, `TODO`/`FIXME` mới thêm. Builder chốt danh sách, có thể theo đuôi file.
6. **Dấu vết AI** (mục 12.4): file đang theo dõi, và các commit từ `startCommit` tới `HEAD`.
7. Lưu `summary` và `notes` (completed, nextSteps, knownIssues, testStatus) vào session.

Mỗi vấn đề có dạng `{ check, error, why, fix }`.

## 12. Đưa hướng dẫn tới agent mà không cần file trong repo

Bốn lớp chồng lên nhau, để client nào bỏ qua một lớp vẫn còn lớp khác:

1. **MCP `instructions`** (gửi lúc initialize): quy trình vào ca/tan ca, các luật R1–R12, mô hình worktree, và luật không dấu vết (12.3).
2. **Mô tả tool:** mô tả của `harness_get_context` ghi rõ "gọi đầu tiên ở mọi session khi làm việc trong một git repo".
3. **Phản hồi `harness_get_context`** chứa lại luật vận hành, nên client nào bỏ qua `instructions` vẫn có luật ngay lần gọi đầu.
4. **MCP prompts:** `harness-init`, `harness-start`, `harness-end`, `harness-plan`, **`harness-dispatch`** (điều phối: lấy task sẵn sàng, tạo N worker, mỗi worker một worktree), **`harness-worker`** (một vòng: vào ca → nhận task → làm → verify → bàn giao). Thay cho các prompt copy-paste trong `docs/HARNESS_PROMPTS.md`. Claude Code hiện prompts thành slash command; builder kiểm tra Cursor hỗ trợ tới đâu.

Tùy chọn, ngoài repo: một dòng trong User Rules của Cursor hoặc trong `~/.claude/CLAUDE.md` nhắc gọi `harness_get_context`.

### 12.3 Luật không dấu vết (trong `instructions`)

[ĐỀ XUẤT] Các luật này áp ở **mọi repo**, vì đó là ý muốn của người dùng; còn việc **kiểm tra cưỡng chế** (trace guard) chỉ chạy ở repo đã đăng ký.
- Không tạo AGENTS.md, CLAUDE.md, `.cursor/rules`, file spec/plan/progress trong repo; lưu bằng `harness_save_doc` / `harness_update_notes`.
- Không thêm attribution AI vào commit hay PR.
- Khi một skill (vd Superpowers `writing-plans`, `brainstorming`) bảo ghi file vào repo: lưu lên harness thay vì ghi file.

### 12.4 Trace guard — danh sách mặc định

- File đang theo dõi khớp mẫu: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.cursor/**`, `.claude/**`, `.github/copilot-instructions.md`, `docs/superpowers/**`.
- Commit có dòng khớp: `Co-authored-by:` chứa Claude/Cursor/Copilot/anthropic/openai; `Generated with [Claude Code]`.
- Repo ghi đè được qua `Repo.traceGuard`.
- Chỉ quét commit từ `startCommit` của session; lịch sử cũ không bị quét.

## 13. Thiết lập một lần ở cấp máy (ghi trong README)

1. **Cấu hình MCP ở cấp user:** `~/.cursor/mcp.json` cho Cursor; `claude mcp add --scope user harness -- node <đường-dẫn>/packages/mcp/dist/harness-mcp.mjs` cho Claude Code. Trên Windows trỏ `node.exe` thẳng vào bundle, không dùng `pnpm exec` hay shim `.cmd`.
2. **MCP tự tìm cấu hình:** tiến trình MCP đọc `.env` **trong thư mục cài harness-manager, xác định từ vị trí file bundle**, không từ cwd và không cần `--path`. Biến chính: `HARNESS_DATABASE_URL` (mặc định `postgresql://harness:harness@localhost:5434/harness`), `HARNESS_MAX_PARALLEL_RUNS`.
3. **Global gitignore:** `git config --global core.excludesFile ~/.gitignore_global` với `.claude/`, `.cursor/`, `AGENTS.md`, `CLAUDE.md`… để file do công cụ tự sinh (vd `.claude/settings.local.json`, worktree mà Claude Code tạo bên trong repo) không lọt vào git, mà không phải sửa `.gitignore` của repo.
4. **Tắt attribution commit** trong cài đặt user của Claude Code và Cursor. Tên setting tùy phiên bản; builder kiểm tra khi viết README. Trace guard vẫn bắt được nếu bị sót.
5. **Khi merge:** nên dùng squash merge (rồi `harness_mark_merged`) hoặc đặt lại tên nhánh, vì tên nhánh do client tự sinh có thể lộ ra trong merge commit.

## 14. Docker

**`docker-compose.yml`** chỉ còn:

| Service | Ghi chú |
| --- | --- |
| `harness-postgres` | `postgres:17`, `127.0.0.1:5434:5432`, volume `harness_pg_data`, healthcheck `pg_isready`, user/password/db lấy từ `.env` (mặc định `harness`) |
| `harness-migrate` | Chạy một lần `prisma migrate deploy`, sau khi Postgres healthy |
| `harness-api` | `127.0.0.1:4000`, chờ migrate xong |
| `harness-web` | `127.0.0.1:3000` |

**Bỏ:** `langfuse-web`, `langfuse-worker`, `clickhouse`, `minio`, `redis`, Postgres của Langfuse, container `harness-mcp`, volume `harness_db`.

**`Dockerfile`:** multi-stage; bỏ `python3 make g++` (không còn native addon); image chạy chỉ chứa phần cần cho api/web và Prisma. Phiên bản Node LTS do builder chọn.

**Sao lưu** (mất DB là mất hết context): `pnpm db:backup` chạy `pg_dump` qua `docker compose exec`, ghi `backups/harness-YYYYMMDD-HHmm.sql.gz` (thư mục đã gitignore); `pnpm db:restore <file>`. Lịch chạy tự động để người dùng tự đặt.

Khi dev vẫn chạy được API/web trực tiếp trên host, nối vào Postgres trong Docker.

## 15. Dashboard và API (chỉ đọc)

**API** (Fastify):
- `GET /live`: toàn bộ các repo, gồm session đang mở (worktree, nhánh, task đang giữ, trạng thái trực tiếp, event gần nhất), các lần chạy `queued`/`running` (lệnh, thời gian đã chạy), số task sẵn sàng merge.
- `GET /repos`, `GET /repos/:id` (config, trạng thái sẵn sàng, `queue`), `GET /repos/:id/live`
- `GET /repos/:id/features` (kèm claim, lần chạy gần nhất, cờ `stale`/`regressed`/lệnh bị sửa, `diffStat`)
- `GET /repos/:id/notes`, `/decisions`, `/agents`
- `GET /repos/:id/docs`, `GET /repos/:id/docs/:slug`
- `GET /repos/:id/sessions`, `GET /sessions/:id` (events, `handoffReport`)
- `GET /features/:id/timeline` (claim → các lần chạy → passing → merged)
- `GET /runs/:id` (output đầy đủ)
- `GET /health`
- **Bỏ:** `POST /repos` (đăng ký chỉ qua `harness_init`, vì cần git), `POST /repos/:id/resync`.

**Web** — [NGƯỜI DÙNG] **đổi toàn bộ giao diện sang style ảnh mẫu người dùng gửi ngày 2026-12-21** ([assets/2026-12-21-dashboard-style-reference.png](assets/2026-12-21-dashboard-style-reference.png)): dashboard tối, 3 cột. Chỉ lấy style và bố cục; không lấy tên, logo hay nội dung của sản phẩm trong ảnh. Font và bố cục phải giống ảnh mẫu. Bỏ hẳn style "vườn" hiện tại (`PaperGrain`, `VineDivider`, bảng màu forest/sage/terracotta).

*Style:*
- Nền gần đen, panel sáng hơn một chút, viền mảnh, bo góc khoảng 12px; chữ trắng, chữ phụ xám; màu nhấn xanh dương; pill trạng thái có chấm màu (xanh lá = đang chạy, xanh dương = đang làm…).
- Font: **Inter** cho giao diện; **Geist Mono** cho nhãn viết hoa giãn chữ (nhóm menu, tiêu đề cột bảng, nhãn trục biểu đồ) và cho lệnh, nhánh, mã commit.
- Icon nét mảnh (`lucide-react`, đã có sẵn).

*Bố cục 3 cột* (mọi trang dùng chung khung này):
- **Cột trái (sidebar):** tên "Harness" + bộ chọn repo (có mũi tên); menu nhóm theo nhãn mono viết hoa: Overview, Live / REPO: Tasks, Ready to merge, Sessions / KNOWLEDGE: Docs, Decisions, Agents; dưới cùng: Config, Help; thẻ cuối sidebar hiện repo đang chọn và pill trạng thái `ready`/`initializing`.
- **Thanh trên:** breadcrumb (Repos • tên repo), ô tìm kiếm có phím tắt ⌘K (lọc task theo key/mô tả), chấm báo "Live · 3s".
- **Cột giữa** (trang tổng quan của một repo): tiêu đề = tên repo + pill trạng thái, dòng mô tả bên dưới, nút "Config" ở góc phải; **2 thẻ số liệu** ("Tasks done" = passing + merged trên tổng; "Agents live" kèm số lệnh đang chạy); **biểu đồ dạng lưới chấm** "Verification runs" theo ngày, hai dãy Passed (xanh) / Failed (xám), có nút bật tắt từng dãy và chọn khoảng 14/30 ngày; **bảng "Tasks"**: cột TASK (icon theo trạng thái, key, mô tả), pill trạng thái, BRANCH (mono), LAST RUN, DIFF (+thêm / −xóa), nút lọc "Ready to merge" / "All" ở đầu bảng.
- **Cột phải — panel "Live"** [ĐỀ XUẤT, chờ người dùng xác nhận]: ảnh mẫu là khung chat với AI, nhưng dashboard chỉ đọc nên không có chat. Thay bằng: danh sách agent đang chạy (worktree, nhánh, task đang giữ, pill Working / Running check / Quiet / Orphaned, event gần nhất kèm thời gian) và các lệnh đang chạy kèm thời gian đã chạy. Khi không có agent nào: icon ở giữa, dòng "No agents running", và các chip tên prompt (`harness-dispatch`, `harness-worker`, `harness-start`) bấm vào thì copy.

*Các trang:* `/` tổng quan mọi repo (2 thẻ số liệu + bảng repo: trạng thái, task xong/tổng, agent, sẵn sàng merge, hoạt động gần nhất) · `/live` · `/repos/[id]` (như trên) · `/repos/[id]/tasks` (bảng cột theo trạng thái, gồm `merged`) · `/repos/[id]/merge` (nhánh, commit, `diffStat`, link output verify) · `/repos/[id]/sessions` và `/sessions/[id]` (dòng thời gian event, báo cáo bàn giao, lý do `force`) · `/runs/[id]` (lệnh, trạng thái, output) · `/repos/[id]/docs` và `/repos/[id]/docs/[slug]` · `/repos/[id]/decisions` · `/repos/[id]/agents` · `/repos/[id]/config`.

*Làm mới:* các trang tự làm mới mỗi 3 giây (`router.refresh()`). Bỏ link trace Langfuse.

API bổ sung cho giao diện này: `GET /repos/:id/stats/runs?days=14|30` → `[{ date, passed, failed }]`; `GET /repos` kèm số đếm cho bảng repo.

## 16. Thay đổi so với code hiện tại

- **prisma:** `provider = "postgresql"`; schema mục 8; chuyển từ `db push` sang migration (`prisma migrate`), có SQL thô cho partial unique index của `Session`.
- **core:** `db/client.ts` dùng `@prisma/adapter-pg`; viết lại store theo schema mới; module mới: `repo-identity` (git, worktree), `claims`, `runner` + hàng đợi xuyên tiến trình, `checks` (readiness, handoff, debug scan, trace guard), `rules`, `events`, `liveness` (pid, heartbeat). `HarnessError` thêm `why` (đã có `message`, `fix`). Có tách `HarnessService` theo vùng hay không là việc của builder.
- **mcp:** bỏ `tracing.ts` + Langfuse, thay bằng ghi `SessionEvent`; thêm `instructions` và prompts; bộ tool mục 10; phân giải `repoRoot`; session theo worktree; `runtime.ts` đọc `.env` theo vị trí bundle; đánh dấu `abandoned` khi stdin đóng; **bỏ transport HTTP** (`http.ts`, bundle `harness-http.mjs`).
- **api / web:** theo mục 15.
- **dependency bỏ:** `langfuse`, `better-sqlite3`, `@prisma/adapter-better-sqlite3`. **Thêm:** `pg`, `@prisma/adapter-pg`, thư viện kill cây tiến trình nếu cần.
- **docs:** viết lại `README.md` và `docs/HARNESS_PROMPTS.md` theo cách thiết lập cấp user, có phần chạy song song; không còn hướng dẫn tạo file trong repo đích. Đánh dấu spec 2026-06-07 là đã bị thay thế một phần.

## 17. Xử lý lỗi

- Mọi lỗi trả cho agent theo dạng **ERROR / WHY / FIX** (Bài 10), vd: `ERROR: cannot claim F04. WHY: this worktree already holds F02 (WIP=1). FIX: verify F02, or release it with a reason.`
- Nhận task thất bại vì task vừa bị agent khác lấy: lỗi nói rõ, gợi ý gọi `claim_task` không truyền `key`.
- Không kết nối được Postgres: lỗi nêu URL đang dùng và lệnh `docker compose up -d harness-postgres`.
- `repoRoot` không phải git repo, chưa có commit, đang ở nhánh chính khi nhận task: mỗi trường hợp một hướng dẫn cụ thể.
- Ghi event không bao giờ được làm hỏng tool (bọc try/catch như cách tracing hiện tại).

## 18. Kiểm thử

- **DB cho test:** Postgres trong compose, database riêng `harness_test`; global setup chạy migrate. Cách cô lập giữa các file test do builder chọn.
- **core:** luật R1–R12; `repo-identity` với git repo thật trong thư mục tạm, **có worktree** (`git worktree add`); `runner` với `node -e "process.exit(0|1)"` để chạy được mọi OS; timeout + kill cây tiến trình; hàng đợi (giới hạn chung, `exclusive`, theo worktree).
- **Song song:** nhiều lời gọi `claim_task` không `key` cùng lúc (cả từ hai Prisma client khác nhau, giả lập hai tiến trình) → mỗi task chỉ được nhận một lần; `dependsOn` chặn đúng; worktree bị xóa → R12.
- **mcp e2e:** init → get_context → check_readiness (fail vì có `AGENTS.md` → dọn → đạt) → upsert 3 task (một task phụ thuộc) → hai worktree, mỗi worktree claim một task → verify thất bại → sửa, commit → verify đạt (`passing`, có `diffStat`) → handoff chưa sạch (file chưa commit, `console.log` mới thêm, commit có `Co-authored-by: Claude`) → sửa → handoff sạch → merge vào main → `get_context` thấy `merged` và task phụ thuộc thành sẵn sàng. Thêm: tool ghi khi chưa có session bị từ chối; session `abandoned` khi stdin đóng; repo chưa đăng ký trả `managed: false`.
- **api:** các endpoint mục 15 trên dữ liệu mẫu.
- **web:** test render các view mới bằng dữ liệu giả, như `FeatureBoard.spec.tsx`.
- **Tổng:** `pnpm test && pnpm build`, cộng smoke test `docker compose up` rồi gọi `GET /health`.

## 19. Rủi ro

| Rủi ro | Giảm thiểu |
| --- | --- |
| Mất volume Postgres là mất toàn bộ context | `db:backup` / `db:restore`; README nhấn mạnh |
| Agent không kết nối được MCP thì mù hoàn toàn | Lỗi kết nối rõ ràng; healthcheck; luật trong `instructions` |
| Agent lách kiểm tra (sửa lệnh verification thành vô nghĩa) | R3, R4, nhật ký sự kiện, cờ trên dashboard; không kín, người dùng review trước khi merge là lớp cuối |
| **Người dùng thành nút thắt cổ chai** khi có nhiều nhánh chờ merge (Bài 14, "orchestration tax") | Danh sách sẵn sàng merge có `diffStat` và output verify; `dependsOn` buộc merge đúng thứ tự; nên bắt đầu với số worker nhỏ |
| Các nhánh tự pass nhưng gộp lại thì hỏng | Sau khi merge, chạy `harness_run_checks` trên main (prompt `harness-start` nhắc việc này); cờ `regressed` khi verify lại |
| Máy quá tải khi nhiều agent chạy test cùng lúc; test dùng cổng cố định đụng nhau | R8: giới hạn chung, theo worktree, cờ `exclusive` |
| Client bỏ qua `instructions` hoặc prompts | Bốn lớp ở mục 12 |
| Cơ chế chạy song song và vị trí worktree khác nhau giữa các phiên bản Claude Code/Cursor | Harness không phụ thuộc client: chỉ cần mỗi agent làm trong một worktree riêng; builder kiểm tra và ghi vào README |
| Lệnh chạy lâu vượt timeout của client MCP | Chờ có giới hạn + `harness_get_run` + progress notification |
| Hai fork chung lịch sử bị nhận là một repo | Chấp nhận ở bản này |
| Kill cây tiến trình trên Windows không triệt để | Test riêng trên Windows |

## 20. Tóm tắt quyết định

**[NGƯỜI DÙNG]**
- Một người dùng, một máy; MCP chạy trên host là cửa vào duy nhất; repo không dấu vết AI.
- PostgreSQL bằng Docker; bỏ Langfuse.
- Hướng A (thụ động); chạy song song do Claude Code/Cursor tạo agent.
- Tự review và merge; harness chỉ đánh dấu sẵn sàng merge.
- Luật không dấu vết không áp cho repo harness-manager.

**[ĐỀ XUẤT]** (người dùng sửa được)
- Postgres riêng ở cổng 5434; bỏ transport HTTP và container `harness-mcp`.
- Khóa repo = commit gốc; `harness_relink` khi lịch sử bị viết lại.
- Một worktree = một agent; session và WIP=1 theo worktree; claim gắn với worktree.
- Client tạo worktree, harness không tạo.
- Task chỉ nhận được khi các task phụ thuộc đã `merged`.
- `passing` yêu cầu working tree sạch; chạy lại sau khi pass chỉ bật cờ `regressed`; mở lại phải có lý do.
- Bàn giao chưa sạch thì giữ session mở, trừ khi `force` kèm lý do; bàn giao giữa chừng được phép nếu có `pauseNote`.
- Kiểm tra sẵn sàng bao gồm quét dấu vết AI trong file.
- Harness tùy chọn theo repo; repo chưa đăng ký thì `get_context` trả `managed: false`.
- Luật không dấu vết trong `instructions` áp ở mọi repo; trace guard chỉ chạy ở repo đã đăng ký.
- Chuỗi trả cho agent bằng tiếng Anh; README giữ tiếng Anh.
- Bỏ mảng progress tự do; trạng thái suy ra từ task, ghi chú repo thêm/xóa từng mục.

## 21. Để lại cho builder

- Tên trường, index chi tiết của Prisma (giữ nguyên ý nghĩa mục 8).
- Cách cô lập DB giữa các file test.
- Phiên bản Node trong image Docker.
- Có tách `HarnessService` theo vùng hay không; có gộp tool chỉ đọc hay không.
- Danh sách mẫu cụ thể cho R4, `debugPatterns`, trace guard (khởi đầu từ danh sách trong spec).
- Cơ chế khóa cụ thể cho hàng đợi xuyên tiến trình.
- Bố cục chi tiết các view mới trên dashboard, theo phong cách hiện có.
- Kiểm tra trên phiên bản hiện hành: mức hỗ trợ roots và prompts; cơ chế chạy song song và vị trí worktree của Claude Code và Cursor; tên setting tắt attribution commit.
