# Relay: dùng Agent Factory từ điện thoại (Railway + Cloudflare Access)

Relay cho phép mở các session đang chạy trên máy tính từ điện thoại (Mobile PWA): đọc chat, gửi prompt, trả lời câu hỏi và yêu cầu xin quyền. Tính năng này **không bắt buộc**: không có `relay.json` thì app chạy hoàn toàn cục bộ như bình thường.

## Cơ chế

```mermaid
flowchart LR
  subgraph PC["Máy tính của bạn"]
    CLI["Claude Code CLI"] <--> D["Daemon<br/>(127.0.0.1:4870)"]
    D <--> UI["App desktop / trình duyệt"]
    D --> B["Bridge<br/>(đọc relay.json)"]
  end

  subgraph CF["Cloudflare"]
    A1["Access app 1<br/>app.example.com<br/>email + OTP"]
    A2["Access app 2<br/>bridge.example.com<br/>service token"]
  end

  subgraph RW["Railway (1 instance)"]
    R["Relay<br/>/ws · /bridge · /healthz<br/>+ phục vụ PWA"]
  end

  P["📱 Điện thoại<br/>Mobile PWA"]

  B -- "WSS đi ra (outbound)<br/>service token + RELAY_BRIDGE_SECRET" --> A2 --> R
  P -- "HTTPS + WSS<br/>đăng nhập email" --> A1 --> R
```

- **Không có kết nối nào đi vào máy tính.** Bridge trong daemon tự mở một WebSocket **đi ra** tới relay, nên không cần mở port, không cần IP tĩnh, không cần VPN.
- **Relay chỉ chuyển tiếp.** Nó giữ trạng thái trong RAM và ghép đúng một bridge với các điện thoại. Lịch sử thật vẫn nằm trên máy tính. Điện thoại cache danh sách session trong IndexedDB, và khi bridge kết nối lại thì nó gửi lại toàn bộ danh sách (frame `sync`).
- **Hai lớp bảo vệ ở mỗi chiều:**
  - Điện thoại → `app.`: phải qua Cloudflare Access (email + mã OTP). Relay còn tự kiểm tra JWT của Access (`Cf-Access-Jwt-Assertion`, đối chiếu `CF_ACCESS_AUD`), sau đó daemon kiểm tra token của app.
  - Máy tính → `bridge.`: phải qua Access bằng service token, rồi relay kiểm tra thêm `RELAY_BRIDGE_SECRET`.
- **Chi tiết tool call không rời khỏi máy.** Chỉ tin nhắn và câu hỏi được gửi lên; yêu cầu xin quyền chỉ hiện tên tool.

Relay phải chạy **đúng một instance luôn bật**, vì trạng thái nằm trong RAM và chỉ có một bridge. Mọi host chạy được Dockerfile và giữ WebSocket lâu đều dùng được; hướng dẫn dưới đây dùng Railway.

Trong hướng dẫn, `example.com` là tên miền của bạn (đã đưa vào Cloudflare), còn `<team>` là tên team Cloudflare Zero Trust của bạn.

## Chuẩn bị

- Một tên miền đang dùng DNS của Cloudflare.
- Tài khoản Cloudflare Zero Trust (gói Free là đủ) đã tạo team.
- Tài khoản Railway và Railway CLI đã đăng nhập (`railway whoami`).
- `jq` và `openssl`.

## 1. Tạo service trên Railway

Chạy ở thư mục gốc của repo (CLI sẽ liên kết thư mục này với project):

```bash
railway init --name agent-factory-relay
railway add --service relay
```

Cấu hình build và deploy gồm Dockerfile, healthcheck và **một** region. Đặt qua API cho chắc (một số bản CLI tự thêm region khi `railway scale`):

```bash
ENV=$(railway variable list --service relay --json | jq -r .RAILWAY_ENVIRONMENT_ID)
SVC=$(railway variable list --service relay --json | jq -r .RAILWAY_SERVICE_ID)
railway api 'mutation($s:String!,$e:String!,$i:ServiceInstanceUpdateInput!){ serviceInstanceUpdate(serviceId:$s, environmentId:$e, input:$i) }' \
  --raw-var s=$SVC --raw-var e=$ENV \
  --var 'i={"dockerfilePath":"packages/relay/Dockerfile","healthcheckPath":"/healthz","multiRegionConfig":{"asia-southeast1-eqsg3a":{"numReplicas":1}}}'
railway environment config --json   # kiểm tra: builder DOCKERFILE, chỉ một region
```

Bạn có thể đổi `asia-southeast1-eqsg3a` (Singapore) sang region gần mình hơn. Có thể làm bước này trên dashboard thay cho API: **Settings → Build → Dockerfile Path** = `packages/relay/Dockerfile`, **Deploy → Healthcheck Path** = `/healthz`, **Replicas** = 1.

## 2. Biến môi trường

```bash
openssl rand -hex 24 | tr -d '\n' | railway variable set RELAY_BRIDGE_SECRET --stdin --service relay --skip-deploys
railway variable set RELAY_PORT=8080 --service relay --skip-deploys
```

| Biến | Ý nghĩa |
|---|---|
| `RELAY_BRIDGE_SECRET` | Secret dùng chung với bridge trên máy tính, phải trùng `bridgeSecret` trong `relay.json` (bước 6). Xem lại bằng `railway variable list --service relay --kv`, và đừng để nó lọt vào log. |
| `RELAY_PORT` | Cổng relay lắng nghe (mặc định 8080). |
| `CF_ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com`, đặt ở bước 4. |
| `CF_ACCESS_AUD` | Mã Application Audience (AUD) của app Access cho điện thoại, đặt ở bước 4. |

Khi chưa có hai biến `CF_ACCESS_*`, relay **từ chối mọi điện thoại**, nên deploy trước khi cấu hình xong Cloudflare vẫn an toàn.

## 3. Deploy

```bash
railway up --service relay --detach
railway deployment list --service relay --json | jq '.[0].status'   # SUCCESS
railway logs --service relay --deployment                           # "relay listening on :8080"
```

File `.railwayignore` ở gốc repo đã lược bớt phần upload xuống mức relay cần; thiếu file này thì upload dễ bị timeout. Image chỉ cài dependency của `@af/relay` và `@af/relay-ui`, không cài Electron.

Sau mỗi lần redeploy, điện thoại vẫn chạy JS cũ cho tới khi tải lại hẳn tab (đóng tab rồi mở lại).

## 4. Cloudflare Zero Trust → Access → Applications

Tạo hai app loại **Self-hosted**.

**App 1: điện thoại**
- Domain: `app.example.com`
- Policy: **Allow**, Include → Emails → email của bạn. Login method: One-time PIN.
- Sao chép **Application Audience (AUD) tag** của app này để dùng làm `CF_ACCESS_AUD`.
- App này bảo vệ PWA, `/ws` và `/healthz`.

**App 2: bridge**
- Trước hết tạo một **Service Token** (Access → Service Auth → Service Tokens). Sao chép ngay **Client ID** và **Client Secret**, vì secret chỉ hiện một lần.
- Domain: `bridge.example.com`
- Policy: action **Service Auth**, Include → Service Token → token vừa tạo. Policy "Allow" thường **không** nhận service token.

Sau đó đặt hai biến còn lại cho relay (lệnh này sẽ redeploy):

```bash
railway variable set CF_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com CF_ACCESS_AUD=<aud-tag-app-1> --service relay
```

Tên team domain xem ở Zero Trust → Settings → Custom Pages.

## 5. Tên miền riêng và DNS trên Cloudflare

```bash
railway domain app.example.com    --service relay --port 8080 --json
railway domain bridge.example.com --service relay --port 8080 --json
```

Mỗi lệnh trả về một CNAME target và một TXT `_railway-verify.<tên>`. Thêm chúng vào Cloudflare → `example.com` → DNS:

| Type  | Name                     | Target                    | Proxy   |
|-------|--------------------------|---------------------------|---------|
| CNAME | `app`                    | `<target>.up.railway.app` | Proxied |
| CNAME | `bridge`                 | `<target>.up.railway.app` | Proxied |
| TXT   | `_railway-verify.app`    | `railway-verify=…`        | —       |
| TXT   | `_railway-verify.bridge` | `railway-verify=…`        | —       |

- SSL/TLS mode phải là **Full**. Nếu để **Flexible**, request sẽ lặp vô hạn vì Railway tự chuyển hướng sang HTTPS.
- Traffic chạy được ngay khi Railway xác minh xong bản ghi TXT, kể cả lúc certificate còn báo "issuing".
- **Đừng giữ** domain `*.up.railway.app` mặc định của service (Settings → Networking → xoá). Domain đó đi vòng qua Cloudflare Access: relay vẫn kiểm tra secret và JWT, nhưng PWA và `/healthz` sẽ bị lộ công khai.

Kiểm tra:

```bash
curl -sI https://app.example.com/healthz | head -1     # 302 tới trang đăng nhập Access
curl -s -H "CF-Access-Client-Id: $ID" -H "CF-Access-Client-Secret: $SECRET" \
  https://bridge.example.com/healthz                    # {"ok":true}
```

## 6. Bật bridge trên máy tính

Tạo `relay.json` trong thư mục dữ liệu của daemon:

| Cách chạy | Thư mục dữ liệu |
|---|---|
| Trình duyệt (`pnpm release:local`) | `~/.agent-factory/` (hoặc `FACTORY_DATA_DIR`) |
| App desktop, macOS | `~/Library/Application Support/Agent Factory/data/` |
| App desktop, Windows | `%APPDATA%\Agent Factory\data\` |
| App desktop, Linux | `~/.config/Agent Factory/data/` |

```bash
DATA=~/.agent-factory   # hoặc thư mục của app desktop ở bảng trên
cat > "$DATA/relay.json" <<'EOF'
{
  "relayUrl": "wss://bridge.example.com/bridge",
  "bridgeSecret": "<giống RELAY_BRIDGE_SECRET>",
  "cfAccessClientId": "<Client ID của service token>",
  "cfAccessClientSecret": "<Client Secret của service token>"
}
EOF
chmod 600 "$DATA/relay.json"
```

Khởi động lại daemon (mở lại app desktop, hoặc chạy lại `pnpm release:local` / `pnpm start:stable`), rồi kiểm tra log:

```bash
grep "\[bridge\]" "$DATA/daemon.log" | tail
# [bridge] relay enabled → wss://bridge.example.com/bridge
```

Nếu `relay.json` không tồn tại, sai định dạng hoặc thiếu `relayUrl`/`bridgeSecret`, bridge sẽ im lặng không bật.

## 7. Đăng nhập lần đầu trên điện thoại

Lấy link có token của daemon:

```bash
grep "Agent Factory ready" "$DATA/daemon.log" | tail -1 | sed 's#.*token=#https://app.example.com/?token=#'
```

Mở link này **một lần** trên điện thoại. Cloudflare Access sẽ yêu cầu đăng nhập trước (email + mã PIN), sau đó PWA lưu token lại. Từ lần sau chỉ cần mở `https://app.example.com`, và có thể chọn "Add to Home Screen" để dùng như app. Mỗi lần daemon khởi động lại, token đổi, nên phải mở lại link mới.

## 8. Kiểm tra

- [ ] PWA báo bridge đang online
- [ ] Session đang chạy trên máy tính xuất hiện trên PWA
- [ ] Gửi prompt từ điện thoại thì session trên máy tính chạy prompt đó
- [ ] Trả lời được câu hỏi và yêu cầu xin quyền (Yes/No) từ điện thoại

## 9. Bảo mật

- Chỉ email của bạn qua được Access ở `app.`; chỉ service token qua được ở `bridge.`.
- Bridge còn phải trình thêm `RELAY_BRIDGE_SECRET`.
- Mất điện thoại nghĩa là người cầm nó dùng được Agent Factory trong phạm vi chế độ quyền bạn đã đặt. Khi đó hãy thu hồi session trong Access (Zero Trust → My Team → Users → Revoke), đổi `RELAY_BRIDGE_SECRET`, rồi khởi động lại daemon để đổi token.
- Đổi service token: tạo token mới, cập nhật policy của App 2 và `relay.json`, rồi xoá token cũ.

## Chạy relay ở nơi khác

Dockerfile ở `packages/relay/Dockerfile` (build từ gốc repo: `docker build -f packages/relay/Dockerfile .`). Đặt các biến như bước 2 và 4, mở cổng `RELAY_PORT`, và đặt relay sau Cloudflare (hoặc một proxy xác thực tương đương). Bất kỳ host nào giữ được WebSocket lâu và chạy đúng một instance đều dùng được.
