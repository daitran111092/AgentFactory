# Agent Factory

Chạy nhiều session Claude Code trong một cửa sổ: chat, trả lời câu hỏi và xin quyền ngay trong khung chat, và xem file của dự án ngay bên cạnh.

## Yêu cầu
Claude Code CLI đã cài và đã đăng nhập (`claude --version`, chạy `claude` một lần để đăng nhập).

## Skin
Ô chọn trên thanh trên cùng đổi giao diện ngay, không cần tải lại: Shapez (mặc định), HUD, Jinx 50/50, Jinx 70% xanh, Yone, Doctor Strange, Spider-Man.

Repo và bản build mặc định **không chứa** ảnh nhân vật vì đó là artwork có bản quyền; mỗi skin vẫn có đủ màu, font và phần trang trí tự vẽ. Muốn dùng ảnh cho riêng mình, đặt file vào `packages/ui/art/` (thư mục này không được commit) rồi build với `VITE_AF_ART=1`, ví dụ `VITE_AF_ART=1 pnpm desktop`. Không phát hành bản build có cờ này.

| File | Dùng ở |
|---|---|
| `jinx/monkey.png`, `jinx/signature.png` | Nền chat, cuối sidebar |
| `yone/yone-face.jpg`, `yone/mask.png`, `yone/azakana.png`, `yone/katana.svg` | Nền chat, huy hiệu sidebar |
| `strange/mandala.png`, `strange/emblem.png` | Vòng phép nền, huy hiệu sidebar |
| `spidey/spider-venom-bg.jpg`, `spidey/spider-logo.svg` | Nền chat, logo sidebar |

## App desktop (macOS, Windows, Linux)
App đóng sẵn Node và giao diện, người dùng chỉ cần Claude Code CLI. Cần Node ≥ 22.13 và pnpm 10 để build.
```bash
git clone <repo> && cd agent-factory
pnpm install
pnpm desktop              # chạy thử từ source
pnpm desktop:dist         # đóng gói cho OS đang dùng, kết quả ở packages/desktop/release/
pnpm desktop:smoke        # (macOS, Linux) chạy thử bản đã đóng gói với fake-claude
```
| OS | Kết quả |
|---|---|
| macOS | `.dmg`, `.zip` |
| Windows | bộ cài `.exe` (NSIS) |
| Linux | `.AppImage`, `.deb` |

- Build cho OS khác: `pnpm --filter @af/desktop exec electron-builder --win --x64` hoặc `--linux AppImage deb --x64`. Riêng `.dmg` phải build trên macOS.
- Dữ liệu của app nằm trong thư mục dữ liệu ứng dụng của OS, tách biệt với `~/.agent-factory`. Log ở `daemon.log` trong thư mục đó.
- Bản build chưa ký. macOS: nếu app được tải từ nơi khác, chạy `xattr -cr "/Applications/Agent Factory.app"`. Windows: SmartScreen sẽ cảnh báo, chọn "More info → Run anyway". Muốn ký thì đặt `CSC_LINK` và `CSC_KEY_PASSWORD` theo tài liệu của electron-builder.
- Linux: AppImage cần FUSE; trên Ubuntu ≥ 24.04 nếu app không mở được thì chạy với `--no-sandbox`.

## Chạy trong trình duyệt (không dùng Electron)
Cần Node ≥ 22.13 và pnpm 10.
```bash
pnpm install
pnpm release:local        # cài bản stable vào ~/.agent-factory/app và chạy ở cổng 4870
pnpm start:stable         # sau khi khởi động lại máy: chạy lại bản đã cài (hoặc in link nếu đang chạy)
```
- `release:local` chạy nền, tiến trình ghi ở `~/.agent-factory/release.log`. Cần commit hết thay đổi trước.
- Link mở app (có `?token=`) nằm ở dòng `Agent Factory ready: …` trong `~/.agent-factory/daemon.log`; `pnpm start:stable` cũng in ra link này.
- Mỗi lần daemon khởi động lại, mã token đổi: tab đang mở sẽ hiện ô "Kết nối lại", dán link mới hoặc mã token vào đó.

App chỉ lắng nghe ở `127.0.0.1` và yêu cầu token cho mọi API.

## Dùng
- **Session:** thanh trái liệt kê project, session nằm ngay dưới project của nó. Bấm **+ Thư mục** để thêm dự án, **+ Session** để mở session mới. Di chuột vào cột hẹp bên trái để xem nhanh, bấm `»` để ghim mở. Session đã xong được chuyển vào mục Archived.
- **Chat:** câu hỏi và yêu cầu quyền của Claude hiện ngay trong khung chat; nút ❓ trên thanh trên cùng đưa bạn tới session đang chờ lâu nhất. Tin nhắn quan trọng có thể pin lại.
- **File:** công tắc **Chat / File** mở trình xem file toàn màn hình; nút **📁 File** mở cột file cạnh chat. **Ctrl/Cmd+P** để tìm nhanh file. File `.md` và `.html` xem được dạng đã render.
- **Chế độ quyền + effort:** header mỗi chat có hai ô chọn: Thủ công, Tự sửa file, Lập kế hoạch, Tự động, và mức effort. **Shift+Tab** trong ô nhập xoay vòng chế độ như trong CLI. App không cho chọn `bypassPermissions` / `dontAsk`.
- **Tài khoản:** cột bên phải (Tasks + tài khoản) cho xem mức dùng, thêm tài khoản Claude và tự chuyển khi hết limit.
- Nút **Đóng** tắt tiến trình claude của session (session thành "Tạm ngưng", gửi tin mới sẽ tiếp tục).
- **Nhóm + lưu trữ:** gom session thành nhóm; session đã Mark Done tự vào Archived.
- **Session con:** Claude có thể mở session con (qua MCP `factory`) để chia việc; session cha nhận thông báo khi con xong.
- **Codex:** ngoài Claude Code, có thể chạy session bằng Codex CLI.
- **MCP:** nút 🔌 liệt kê MCP server của project và global (`~/.claude.json`), đăng nhập/kết nối lại server OAuth.
- **Terminal:** mở terminal ngay trong app, cạnh chat.

## Dùng từ điện thoại (Relay, tuỳ chọn)
Một relay nhỏ chạy trên cloud (Railway, sau Cloudflare Access) cho phép mở các session từ điện thoại qua Mobile PWA. Máy tính chỉ mở kết nối **đi ra**, không cần mở port.

```mermaid
flowchart LR
  P["📱 Mobile PWA"] -- "HTTPS/WSS + đăng nhập email" --> CF["Cloudflare Access"]
  CF --> R["Relay (Railway)"]
  B["Bridge trong daemon<br/>(máy tính)"] -- "WSS đi ra + service token" --> CF
  B <--> D["Daemon"] <--> C["Claude Code"]
```

Hướng dẫn cài đặt từng bước: [docs/relay-setup.md](docs/relay-setup.md).

## Phát triển
```bash
pnpm dev                  # daemon dev (4871) + UI dev; mở dòng "Dev UI: http://localhost:5173/?token=…"
pnpm test                 # unit/integration
pnpm e2e                  # Playwright với fake-claude
```
| Package | Vai trò |
|---|---|
| `packages/daemon` | Tiến trình nền: chạy CLI, lưu session (SQLite), API + WebSocket, bridge tới relay |
| `packages/ui` | Giao diện web (React + Vite) |
| `packages/desktop` | App Electron đóng gói daemon + UI |
| `packages/relay` | Relay WebSocket chạy trên cloud |
| `packages/relay-ui` | Mobile PWA, được relay phục vụ |
| `packages/shared` | Kiểu dữ liệu + giao thức dùng chung |
| `packages/fake-claude` | CLI giả cho test |
Bản dev dùng dữ liệu riêng ở `.dev-data/`.

## Biến môi trường
| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `FACTORY_PORT` | 4870 | Cổng daemon |
| `FACTORY_DATA_DIR` | `~/.agent-factory` | DB, token, log |
| `FACTORY_CLAUDE_BIN` | `claude` | Lệnh Claude Code (file `.mjs` sẽ chạy bằng node) |
| `FACTORY_CLAUDE_PROJECTS` | `~/.claude/projects` | Nơi đọc lịch sử session cũ |
| `FACTORY_IMAGE_MODE` | `inline` | `file` nếu CLI không nhận ảnh inline |
| `FACTORY_DEV_ORIGINS` | — | Origin UI dev được phép (vd `http://localhost:5173`) |
