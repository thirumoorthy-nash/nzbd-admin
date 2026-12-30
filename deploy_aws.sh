#!/usr/bin/env bash
# =============================================================================
# NZBD Admin production deploy (same EC2 host as nzbd-backend).
#
# What this does:
#   1. git pull (unless --skip-pull).
#   2. Creates backend venv and installs requirements.
#   3. Starts the admin API with PM2 on 127.0.0.1:$PORT (from backend/.env).
#   4. Builds the frontend (frontend/dist).
#   5. Starts the frontend server (frontend/server.js) with PM2 on
#      0.0.0.0:$FRONTEND_PORT. It serves the build and proxies /api/admin/
#      to the API, so nginx is not used for the admin panel.
#   Each new version is first started on a spare port. If it is not healthy there, the
#   deploy stops and the running version is left alone. If it fails after the switch,
#   the last version that worked is started again from $STATE_DIR/last-good.
#   6. Saves the PM2 process list and registers PM2 to start on boot
#      (pm2 startup), and installs pm2-logrotate so logs do not grow forever.
#
# Left over from earlier setups and removed so they do not hold the ports:
#   - systemd unit nzbd-admin-backend (API port)
#   - nginx site nzbd-admin (frontend port); nginx itself keeps running
#
# Prerequisites: python3-venv, Node.js 20, PM2.
# Install PM2 with: sudo npm install -g pm2
#
# Run from production server:
#   cd /home/ubuntu/nzbd-admin
#   cp backend/.env.example backend/.env   # then edit it
#   ./deploy_aws.sh
#
# Staging (code copied with rsync, so no git pull):
#   ./deploy_aws.sh --skip-pull
#
# Day-to-day PM2 commands:
#   pm2 status
#   pm2 logs nzbd-admin-backend
#   pm2 logs nzbd-admin-frontend
#   pm2 restart nzbd-admin-backend
#   pm2 restart nzbd-admin-frontend
#
# Useful flags:
#   --skip-pull       Do not git pull.
#   --backend-only    Deploy only the admin API.
#   --frontend-only   Build and restart only the frontend.
#   --no-install      Skip pip/npm installs.
#
# Env overrides:
#   APP_NAME        PM2 name of the API (default: nzbd-admin-backend)
#   FRONTEND_NAME   PM2 name of the frontend (default: nzbd-admin-frontend)
#   FRONTEND_PORT   frontend listen port (default: 8080)
#   ADMIN_TLS_PROXY  bind frontend to loopback behind a local TLS proxy (default: 0)
#   WORKERS         uvicorn workers (default: 2)
#   CHECK_PORT      spare loopback port for checking a new version (default: 18090)
#   STATE_DIR       where the last working version is kept
#                   (default: ~/.local/state/nzbd-admin)
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
FRONTEND_DIR="$SCRIPT_DIR/frontend"

APP_NAME="${APP_NAME:-nzbd-admin-backend}"
FRONTEND_NAME="${FRONTEND_NAME:-nzbd-admin-frontend}"
FRONTEND_PORT="${FRONTEND_PORT:-8080}"
ADMIN_TLS_PROXY="${ADMIN_TLS_PROXY:-0}"
WORKERS="${WORKERS:-2}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"
CHECK_PORT="${CHECK_PORT:-18090}"
STATE_DIR="${STATE_DIR:-$HOME/.local/state/nzbd-admin}"
LAST_GOOD="$STATE_DIR/last-good"

SKIP_PULL=false
DEPLOY_BACKEND=true
DEPLOY_FRONTEND=true
INSTALL_DEPS=true

for arg in "$@"; do
  case "$arg" in
    --skip-pull)     SKIP_PULL=true ;;
    --backend-only)  DEPLOY_FRONTEND=false ;;
    --frontend-only) DEPLOY_BACKEND=false ;;
    --no-install)    INSTALL_DEPS=false ;;
    -h|--help)       sed -n '2,56p' "$0"; exit 0 ;;
    *) echo "Unknown flag: $arg" >&2; exit 1 ;;
  esac
done

log()  { echo "[$(date '+%H:%M:%S')] $*"; }
ok()   { echo "[$(date '+%H:%M:%S')] OK: $*"; }
die()  { echo "[$(date '+%H:%M:%S')] ERROR: $*" >&2; exit 1; }

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is required but was not found.${2:+ $2}"
}

# Reads a single KEY from backend/.env without sourcing it.
env_value() {
  local key="$1" line value=""
  [[ -f "$BACKEND_DIR/.env" ]] || return 0
  line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "$BACKEND_DIR/.env" | tail -n1 || true)"
  value="${line#*=}"
  value="${value//$'\r'/}"
  value="${value%\"}"; value="${value#\"}"
  value="${value%\'}"; value="${value#\'}"
  printf '%s' "$value"
}

API_PORT="$(env_value PORT)"
API_PORT="${API_PORT:-8090}"

git_pull() {
  cd "$SCRIPT_DIR"
  if [[ "$SKIP_PULL" == true || ! -d .git ]]; then
    log "Skipping git pull"
    return
  fi
  if ! git diff --quiet || ! git diff --cached --quiet; then
    die "Uncommitted changes. Commit/stash them or rerun with --skip-pull."
  fi
  log "Pulling latest code..."
  git pull origin "$(git rev-parse --abbrev-ref HEAD)"
  ok "At commit $(git rev-parse --short HEAD)"
}

# check_new_version <name> <url> <command...>
# Runs the command as a child, waits until it is healthy, then stops it.
check_new_version() {
  local name="$1" url="$2" pid elapsed=0 healthy=false output
  shift 2
  if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:${CHECK_PORT}/"; then
    die "Port $CHECK_PORT is in use. Set CHECK_PORT to a free port."
  fi
  output="$(mktemp)"
  log "Checking the new $name on port $CHECK_PORT"
  "$@" >"$output" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null && [[ "$elapsed" -lt "$HEALTH_TIMEOUT" ]]; do
    if curl -sf --max-time 5 "$url" >/dev/null 2>&1; then healthy=true; break; fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  if [[ "$healthy" != true ]]; then
    tail -n 60 "$output" >&2
    rm -f "$output"
    die "The new $name does not start. The running version was not changed."
  fi
  rm -f "$output"
  ok "The new $name starts"
}

# wait_for_health <pm2 name> <url>
wait_for_health() {
  local name="$1" url="$2"
  local elapsed=0
  log "Waiting for health check: $url"
  until curl -sf "$url" >/dev/null 2>&1; do
    if [[ "$elapsed" -ge "$HEALTH_TIMEOUT" ]]; then
      pm2 logs "$name" --lines 60 --nostream || true
      echo "[$(date '+%H:%M:%S')] ERROR: $name did not become healthy within ${HEALTH_TIMEOUT}s" >&2
      return 1
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  ok "$name is healthy"
}

pm2_remove() {
  if pm2 describe "$1" >/dev/null 2>&1; then
    log "Deleting existing PM2 app: $1"
    pm2 delete "$1" >/dev/null
  fi
}

# An earlier systemd setup would keep the port busy and fight PM2 for it.
disable_systemd_unit() {
  local unit="${APP_NAME}.service"
  command -v systemctl >/dev/null 2>&1 || return 0
  systemctl cat "$unit" >/dev/null 2>&1 || return 0
  log "Stopping and disabling systemd unit $unit (PM2 manages the API now)"
  sudo systemctl disable --now "$unit"
  ok "systemd unit $unit disabled"
}

# The frontend server now owns the port nginx used to serve the admin site on.
remove_nginx_site() {
  local site="" link="/etc/nginx/sites-enabled/nzbd-admin"
  [[ -e "$link" ]] && site="$link"
  [[ -z "$site" && -e /etc/nginx/conf.d/nzbd-admin.conf ]] && site=/etc/nginx/conf.d/nzbd-admin.conf
  [[ -n "$site" ]] || return 0
  log "Removing nginx site $site (the PM2 frontend serves the admin panel now)"
  sudo rm -f "$site"
  if sudo nginx -t; then
    sudo systemctl reload nginx
    ok "nginx site removed and nginx reloaded"
  else
    die "nginx config test failed after removing $site; fix nginx before continuing"
  fi
}

open_firewall() {
  command -v ufw >/dev/null 2>&1 || return 0
  sudo ufw status 2>/dev/null | grep -q "Status: active" || return 0
  sudo ufw allow "${FRONTEND_PORT}/tcp" >/dev/null
  ok "UFW: allowed ${FRONTEND_PORT}/tcp"
}

# pm2 save only records the process list; pm2 startup makes PM2 itself start on boot.
ensure_pm2_boot() {
  pm2 save
  if systemctl is-enabled "pm2-${USER}" >/dev/null 2>&1; then
    ok "PM2 already starts on boot (pm2-${USER})"
    return
  fi
  log "Registering PM2 to start on boot"
  sudo env PATH="$PATH:$(dirname "$(command -v node)")" \
    "$(command -v pm2)" startup systemd -u "$USER" --hp "$HOME"
  ok "PM2 starts on boot (pm2-${USER})"
}

ensure_logrotate() {
  if pm2 describe pm2-logrotate >/dev/null 2>&1; then
    return
  fi
  log "Installing pm2-logrotate"
  pm2 install pm2-logrotate
  pm2 set pm2-logrotate:max_size 10M
  pm2 set pm2-logrotate:retain 14
  pm2 set pm2-logrotate:compress true
  ok "pm2-logrotate installed (10M per file, 14 kept)"
}

# start_backend <dir holding app/>
start_backend() {
  pm2_remove "$APP_NAME"
  # Bound to localhost: only the frontend server should reach the API.
  log "Starting $APP_NAME on 127.0.0.1:${API_PORT}"
  pm2 start "$BACKEND_DIR/venv/bin/uvicorn" \
    --name "$APP_NAME" \
    --interpreter none \
    --cwd "$1" \
    --time \
    -- app.main:app --host 127.0.0.1 --port "$API_PORT" \
       --workers "$WORKERS" --proxy-headers --forwarded-allow-ips 127.0.0.1 || return 1
  wait_for_health "$APP_NAME" "http://127.0.0.1:${API_PORT}/api/admin/health"
}

# save_last_good <backend|frontend> <file or folder...>
# The new copy is complete before it replaces the old one.
save_last_good() {
  local part="$1"
  shift
  mkdir -p "$LAST_GOOD"
  chmod 700 "$STATE_DIR"
  rm -rf "$LAST_GOOD/$part.new"
  mkdir "$LAST_GOOD/$part.new"
  cp -a "$@" "$LAST_GOOD/$part.new/"
  rm -rf "$LAST_GOOD/$part"
  mv "$LAST_GOOD/$part.new" "$LAST_GOOD/$part"
  ok "Saved this $part as the last working version"
}

restore_backend() {
  local old="$LAST_GOOD/backend"
  [[ -d "$old/app" ]] || die "$APP_NAME failed and no earlier version is saved"
  log "Going back to the last working $APP_NAME"
  # The settings stay in one place; the copy only links to them.
  ln -sfn "$BACKEND_DIR/.env" "$old/.env"
  [[ "$INSTALL_DEPS" != true ]] || "$BACKEND_DIR/venv/bin/pip" install --quiet -r "$old/requirements.txt"
  start_backend "$old" || die "The last working $APP_NAME did not start either. Check: pm2 logs $APP_NAME"
  pm2 save
  die "The new $APP_NAME failed after the switch. The last working version is running again."
}

deploy_backend() {
  [[ -f "$BACKEND_DIR/.env" ]] || die "backend/.env not found. Copy backend/.env.example and set ADMIN_JWT_SECRET, MONGODB_URI, PORT."
  cd "$BACKEND_DIR"

  if [[ "$INSTALL_DEPS" == true ]]; then
    [[ -x venv/bin/python ]] || { log "Creating virtualenv..."; python3 -m venv venv; }
    log "Installing backend dependencies..."
    venv/bin/python -m pip install --quiet --upgrade pip wheel
    venv/bin/pip install --quiet -r requirements.txt
    ok "Backend dependencies installed"
  fi

  # The check must not sample the host, send alerts or ping the outside monitor.
  check_new_version "$APP_NAME" "http://127.0.0.1:${CHECK_PORT}/api/admin/health" \
    env SERVER_ALERTS_ENABLED=0 SERVER_HEARTBEAT_URL= SERVER_MONITOR_DB_PATH="$(mktemp -d)/check.sqlite3" \
    "$BACKEND_DIR/venv/bin/python" -m uvicorn app.main:app --host 127.0.0.1 --port "$CHECK_PORT"

  if start_backend "$BACKEND_DIR"; then
    save_last_good backend "$BACKEND_DIR/app" "$BACKEND_DIR/requirements.txt"
  else
    restore_backend
  fi
}

build_frontend() {
  cd "$FRONTEND_DIR"
  if [[ "$INSTALL_DEPS" == true ]]; then
    log "Installing frontend dependencies..."
    npm ci --include=dev
  fi
  log "Building frontend..."
  # The running server reads dist, so the new build replaces it only after it was checked.
  npm run build -- --outDir dist-next --emptyOutDir
  check_new_version "$FRONTEND_NAME" "http://127.0.0.1:${CHECK_PORT}/" \
    env HOST=127.0.0.1 PORT="$CHECK_PORT" DIST_DIR="$FRONTEND_DIR/dist-next" node "$FRONTEND_DIR/server.js"
  rm -rf dist
  mv dist-next dist
  ok "Frontend built at $FRONTEND_DIR/dist"
}

# start_frontend <dir holding server.js and dist/>
start_frontend() {
  local frontend_host=0.0.0.0
  [[ "$ADMIN_TLS_PROXY" != 1 ]] || frontend_host=127.0.0.1
  pm2_remove "$FRONTEND_NAME"
  log "Starting $FRONTEND_NAME on ${frontend_host}:${FRONTEND_PORT} (api -> 127.0.0.1:${API_PORT})"
  ADMIN_TLS_PROXY="$ADMIN_TLS_PROXY" HOST="$frontend_host" PORT="$FRONTEND_PORT" API_HOST=127.0.0.1 API_PORT="$API_PORT" \
    pm2 start "$1/server.js" \
      --name "$FRONTEND_NAME" \
      --cwd "$1" \
      --time || return 1
  wait_for_health "$FRONTEND_NAME" "http://127.0.0.1:${FRONTEND_PORT}/"
}

deploy_frontend() {
  if [[ "$ADMIN_TLS_PROXY" != 1 ]]; then remove_nginx_site; fi
  if start_frontend "$FRONTEND_DIR"; then
    save_last_good frontend "$FRONTEND_DIR/dist" "$FRONTEND_DIR/server.js" "$FRONTEND_DIR/package.json"
  else
    [[ -f "$LAST_GOOD/frontend/server.js" ]] || die "$FRONTEND_NAME failed and no earlier version is saved"
    log "Going back to the last working $FRONTEND_NAME"
    start_frontend "$LAST_GOOD/frontend" || die "The last working $FRONTEND_NAME did not start either. Check: pm2 logs $FRONTEND_NAME"
    pm2 save
    die "The new $FRONTEND_NAME failed after the switch. The last working version is running again."
  fi
  if [[ "$ADMIN_TLS_PROXY" != 1 ]]; then open_firewall; fi
}

echo ""
echo "============================================="
echo "   NZBD Admin Deploy  $(date '+%Y-%m-%d %H:%M:%S')"
echo "============================================="

require_cmd curl
require_cmd pm2 "Install it with: sudo npm install -g pm2"
git_pull

if [[ "$DEPLOY_BACKEND" == true ]]; then
  require_cmd python3
  disable_systemd_unit
  deploy_backend
fi

if [[ "$DEPLOY_FRONTEND" == true ]]; then
  require_cmd node
  require_cmd npm
  build_frontend
  deploy_frontend
fi

ensure_logrotate
ensure_pm2_boot

echo ""
echo "============================================="
echo "   Deploy complete"
echo "   API (local):  http://127.0.0.1:${API_PORT}/api/admin/health"
echo "   Admin panel:  http://<server>:${FRONTEND_PORT}/"
echo "   Status:       pm2 status"
echo "============================================="
