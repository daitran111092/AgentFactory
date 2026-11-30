# Relay: use Agent Factory from your phone (Railway + Cloudflare Access)

The relay lets you open the sessions running on your computer from your phone (Mobile PWA): read the chat, send prompts, answer questions and permission requests. It is **optional**: without a `relay.json` the app runs fully local as usual.

## How it works

```mermaid
flowchart LR
  subgraph PC["Your computer"]
    CLI["Claude Code CLI"] <--> D["Daemon<br/>(127.0.0.1:4870)"]
    D <--> UI["Desktop app / browser"]
    D --> B["Bridge<br/>(reads relay.json)"]
  end

  subgraph CF["Cloudflare"]
    A1["Access app 1<br/>app.example.com<br/>email + OTP"]
    A2["Access app 2<br/>bridge.example.com<br/>service token"]
  end

  subgraph RW["Railway (1 instance)"]
    R["Relay<br/>/ws · /bridge · /healthz<br/>+ serves the PWA"]
  end

  P["📱 Phone<br/>Mobile PWA"]

  B -- "outbound WSS<br/>service token + RELAY_BRIDGE_SECRET" --> A2 --> R
  P -- "HTTPS + WSS<br/>email login" --> A1 --> R
```

- **Nothing connects in to your computer.** The bridge inside the daemon opens an **outbound** WebSocket to the relay, so there are no ports to open, no static IP and no VPN.
- **The relay only forwards.** It keeps its state in RAM and pairs exactly one bridge with your phones. The real history stays on your computer. The phone caches the session list in IndexedDB, and when the bridge reconnects it sends the full list again (a `sync` frame).
- **Two layers of protection in each direction:**
  - Phone → `app.`: must pass Cloudflare Access (email + one-time PIN). The relay also verifies the Access JWT itself (`Cf-Access-Jwt-Assertion`, checked against `CF_ACCESS_AUD`), then the daemon checks the app token.
  - Computer → `bridge.`: must pass Access with a service token, then the relay also checks `RELAY_BRIDGE_SECRET`.
- **Tool-call details never leave your computer.** Only messages and questions go up; a permission request shows just the tool name.

The relay must run as **exactly one always-on instance**, because its state lives in RAM and there is a single bridge. Any host that runs the Dockerfile and keeps WebSockets open for long works; this guide uses Railway.

Throughout, `example.com` is your domain (already on Cloudflare) and `<team>` is your Cloudflare Zero Trust team name.

## Prerequisites

- A domain using Cloudflare DNS.
- A Cloudflare Zero Trust account (the Free plan is enough) with a team created.
- A Railway account and the Railway CLI, logged in (`railway whoami`).
- `jq` and `openssl`.

## 1. Create the Railway service

From the repo root (the CLI links this directory to the project):

```bash
railway init --name agent-factory-relay
railway add --service relay
```

Build and deploy settings: Dockerfile, healthcheck and **one** region. Set them through the API to be safe (some CLI versions add a region on `railway scale`):

```bash
ENV=$(railway variable list --service relay --json | jq -r .RAILWAY_ENVIRONMENT_ID)
SVC=$(railway variable list --service relay --json | jq -r .RAILWAY_SERVICE_ID)
railway api 'mutation($s:String!,$e:String!,$i:ServiceInstanceUpdateInput!){ serviceInstanceUpdate(serviceId:$s, environmentId:$e, input:$i) }' \
  --raw-var s=$SVC --raw-var e=$ENV \
  --var 'i={"dockerfilePath":"packages/relay/Dockerfile","healthcheckPath":"/healthz","multiRegionConfig":{"asia-southeast1-eqsg3a":{"numReplicas":1}}}'
railway environment config --json   # check: builder DOCKERFILE, a single region
```

Swap `asia-southeast1-eqsg3a` (Singapore) for a region closer to you. You can also do this in the dashboard instead of the API: **Settings → Build → Dockerfile Path** = `packages/relay/Dockerfile`, **Deploy → Healthcheck Path** = `/healthz`, **Replicas** = 1.

## 2. Environment variables

```bash
openssl rand -hex 24 | tr -d '\n' | railway variable set RELAY_BRIDGE_SECRET --stdin --service relay --skip-deploys
railway variable set RELAY_PORT=8080 --service relay --skip-deploys
```

| Variable | Meaning |
|---|---|
| `RELAY_BRIDGE_SECRET` | Secret shared with the bridge on your computer; must equal `bridgeSecret` in `relay.json` (step 6). Read it back with `railway variable list --service relay --kv`, and keep it out of logs. |
| `RELAY_PORT` | Port the relay listens on (default 8080). |
| `CF_ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com`, set in step 4. |
| `CF_ACCESS_AUD` | Application Audience (AUD) tag of the phone's Access app, set in step 4. |
| `RELAY_TWA_PACKAGE`, `RELAY_TWA_SHA256` | Optional. Android package name and its release signing SHA-256 fingerprint(s, comma-separated), served at `/.well-known/assetlinks.json` so a companion app can open the UI full screen as a Trusted Web Activity. Cloudflare Access must bypass that path. |

Until both `CF_ACCESS_*` variables are set, the relay **rejects every phone**, so deploying before Cloudflare is ready is safe.

## 3. Deploy

```bash
railway up --service relay --detach
railway deployment list --service relay --json | jq '.[0].status'   # SUCCESS
railway logs --service relay --deployment                           # "relay listening on :8080"
```

The root `.railwayignore` trims the upload to what the relay needs; without it the upload tends to time out. The image installs only the dependencies of `@af/relay` and `@af/relay-ui`, not Electron.

After each redeploy the phone keeps running the old JS until the tab is fully reloaded (close the tab and open it again).

## 4. Cloudflare Zero Trust → Access → Applications

Create two **Self-hosted** applications.

**App 1: phone**
- Domain: `app.example.com`
- Policy: **Allow**, Include → Emails → your email. Login method: One-time PIN.
- Copy this app's **Application Audience (AUD) tag**; it is `CF_ACCESS_AUD`.
- This app protects the PWA, `/ws` and `/healthz`.

**App 2: bridge**
- First create a **Service Token** (Access → Service Auth → Service Tokens). Copy the **Client ID** and **Client Secret** right away; the secret is shown only once.
- Domain: `bridge.example.com`
- Policy: action **Service Auth**, Include → Service Token → the token you just created. A plain "Allow" policy does **not** admit service tokens.

Then set the two remaining relay variables (this redeploys):

```bash
railway variable set CF_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com CF_ACCESS_AUD=<app-1-aud-tag> --service relay
```

Your team domain is under Zero Trust → Settings → Custom Pages.

## 5. Custom domains and Cloudflare DNS

```bash
railway domain app.example.com    --service relay --port 8080 --json
railway domain bridge.example.com --service relay --port 8080 --json
```

Each command returns a CNAME target and a `_railway-verify.<name>` TXT record. Add them under Cloudflare → `example.com` → DNS:

| Type  | Name                     | Target                    | Proxy   |
|-------|--------------------------|---------------------------|---------|
| CNAME | `app`                    | `<target>.up.railway.app` | Proxied |
| CNAME | `bridge`                 | `<target>.up.railway.app` | Proxied |
| TXT   | `_railway-verify.app`    | `railway-verify=…`        | —       |
| TXT   | `_railway-verify.bridge` | `railway-verify=…`        | —       |

- SSL/TLS mode must be **Full**. With **Flexible**, requests loop forever because Railway redirects to HTTPS.
- Traffic works as soon as Railway verifies the TXT record, even while its certificate still says "issuing".
- **Do not keep** the service's default `*.up.railway.app` domain (Settings → Networking → remove it). It bypasses Cloudflare Access: the relay still checks the secret and the JWT, but the PWA and `/healthz` become public.

Check:

```bash
curl -sI https://app.example.com/healthz | head -1     # 302 to the Access login
curl -s -H "CF-Access-Client-Id: $ID" -H "CF-Access-Client-Secret: $SECRET" \
  https://bridge.example.com/healthz                    # {"ok":true}
```

## 6. Turn on the bridge on your computer

Create `relay.json` in the daemon's data directory:

| How you run it | Data directory |
|---|---|
| Browser (`pnpm release:local`) | `~/.agent-factory/` (or `FACTORY_DATA_DIR`) |
| Desktop app, macOS | `~/Library/Application Support/Agent Factory/data/` |
| Desktop app, Windows | `%APPDATA%\Agent Factory\data\` |
| Desktop app, Linux | `~/.config/Agent Factory/data/` |

```bash
DATA=~/.agent-factory   # or the desktop app's directory from the table above
cat > "$DATA/relay.json" <<'EOF'
{
  "relayUrl": "wss://bridge.example.com/bridge",
  "bridgeSecret": "<same as RELAY_BRIDGE_SECRET>",
  "cfAccessClientId": "<service token Client ID>",
  "cfAccessClientSecret": "<service token Client Secret>"
}
EOF
chmod 600 "$DATA/relay.json"
```

Restart the daemon (reopen the desktop app, or run `pnpm release:local` / `pnpm start:stable` again), then check the log:

```bash
grep "\[bridge\]" "$DATA/daemon.log" | tail
# [bridge] relay enabled → wss://bridge.example.com/bridge
```

If `relay.json` is missing, malformed, or lacks `relayUrl`/`bridgeSecret`, the bridge silently stays off.

## 7. First login on the phone

Get the daemon's link with its token:

```bash
grep "Agent Factory ready" "$DATA/daemon.log" | tail -1 | sed 's#.*token=#https://app.example.com/?token=#'
```

Open that link **once** on the phone. Cloudflare Access asks you to log in first (email + PIN); then the PWA stores the token. From then on just open `https://app.example.com`, and use "Add to Home Screen" if you want it as an app. The token changes every time the daemon restarts, so open the new link after a restart.

## 8. Checklist

- [ ] The PWA shows the bridge as online
- [ ] A session running on your computer appears in the PWA
- [ ] A prompt sent from the phone runs on your computer
- [ ] You can answer a question and a permission request (Yes/No) from the phone

## 9. Security

- Only your email passes Access on `app.`; only the service token passes on `bridge.`.
- The bridge must also present `RELAY_BRIDGE_SECRET`.
- A lost phone means whoever holds it can use Agent Factory within the permission modes you set. Revoke its Access session (Zero Trust → My Team → Users → Revoke), rotate `RELAY_BRIDGE_SECRET`, and restart the daemon to change the token.
- To rotate the service token: create a new one, update App 2's policy and `relay.json`, then delete the old token.

## Running the relay elsewhere

The Dockerfile is `packages/relay/Dockerfile` (build from the repo root: `docker build -f packages/relay/Dockerfile .`). Set the variables from steps 2 and 4, expose `RELAY_PORT`, and put the relay behind Cloudflare (or an equivalent authenticating proxy). Any host that keeps WebSockets open for long and runs exactly one instance will do.
