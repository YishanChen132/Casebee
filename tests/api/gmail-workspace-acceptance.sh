#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

test -f apps/api/dist/server.js
test -f apps/web/dist/index.html
docker image inspect postgres:16-alpine >/dev/null
fixture_dir=$(mktemp -d)
container=
server_pid=
cleanup() {
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if [[ -n "$container" ]]; then docker rm -f -v "$container" >/dev/null; fi
  rm -rf -- "$fixture_dir"
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=casebee-gmail-fixture \
  -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost' -addext 'basicConstraints=critical,CA:TRUE' \
  -keyout "$fixture_dir/postgres.key" -out "$fixture_dir/postgres.crt" 2>/dev/null
database=casebee_test_gmail
container=$(docker create --pull never -p 127.0.0.1::5432 \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB="$database" postgres:16-alpine \
  sh -c 'chown postgres:postgres /tmp/fixture.key && chmod 600 /tmp/fixture.key &&
    exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/fixture.crt -c ssl_key_file=/tmp/fixture.key')
docker cp "$fixture_dir/postgres.key" "$container:/tmp/fixture.key"
docker cp "$fixture_dir/postgres.crt" "$container:/tmp/fixture.crt"
docker start "$container" >/dev/null
for attempt in $(seq 1 30); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d "$database" >/dev/null 2>&1; then break; fi
  sleep 1
done
db_port=$(docker port "$container" 5432/tcp | sed -En 's/^127\.0\.0\.1:([0-9]+)$/\1/p')
[[ "$db_port" =~ ^[0-9]+$ ]] && (( db_port > 1024 ))
db_env=(env -i PATH="$PATH" NODE_ENV=production NODE_EXTRA_CA_CERTS="$fixture_dir/postgres.crt")
"${db_env[@]}" DATABASE_URL="postgresql://postgres@127.0.0.1:$db_port/$database?sslmode=verify-full" \
  node --conditions=casebee-compiled apps/api/dist/scripts/migrate.js

database_sql() {
  local role=$1
  shift
  docker exec -i "$container" psql -XqAt -v ON_ERROR_STOP=1 -U "$role" -d "$database" "$@"
}
database_sql postgres <<'SQL'
CREATE ROLE casebee_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
GRANT CONNECT ON DATABASE casebee_test_gmail TO casebee_app;
GRANT USAGE ON SCHEMA public TO casebee_app;
GRANT SELECT, INSERT, UPDATE ON public.users, public.workspaces, public.sessions TO casebee_app;
GRANT SELECT, INSERT, DELETE ON public.auth_oauth_states TO casebee_app;
SQL
# Exercise the same grant list that is proposed for production.
sed -n '/^GRANT SELECT, INSERT, DELETE ON public.integration_oauth_states/,/^GRANT SELECT ON public.rag_examples/p' docs/03-deployment.md | database_sql postgres

port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
origin=https://casebee.example.test
"${db_env[@]}" PORT="$port" DATABASE_URL="postgresql://casebee_app@127.0.0.1:$db_port/$database?sslmode=verify-full" \
  CASEBEE_SERVE_WEB=true CASEBEE_AUTH_REQUIRED=true CASEBEE_LOGIN_ONLY=true CASEBEE_GOOGLE_PUBLIC_LOGIN=false \
  CASEBEE_GOOGLE_ALLOWED_EMAILS=A@example.test,B@example.test \
  CASEBEE_WEB_ORIGIN="$origin" FRONTEND_URL="$origin" GOOGLE_OIDC_CLIENT_ID=fixture-login GOOGLE_OIDC_CLIENT_SECRET=fixture \
  GOOGLE_OIDC_REDIRECT_URI="$origin/api/auth/google/callback" CASEBEE_GMAIL_WORKSPACE_ENABLED=true \
  GOOGLE_CLIENT_ID=fixture-gmail GOOGLE_CLIENT_SECRET=fixture GOOGLE_REDIRECT_URI="$origin/api/integrations/gmail/callback" \
  CASEBEE_TOKEN_ENCRYPTION_KEY="$(printf '%064d' 7)" GMAIL_AUTO_POLL_ENABLED=false CASEBEE_LINE_ENABLED=false \
  LINE_WORKER_ENABLED=false AI_PROVIDER=rule \
  node --conditions=casebee-compiled --import ./tests/api/fixtures/gmail-workspace-loader.mjs \
  apps/api/dist/server.js > "$fixture_dir/api.log" 2>&1 &
server_pid=$!
for attempt in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$server_pid" 2>/dev/null; then cat "$fixture_dir/api.log"; exit 1; fi
  sleep 1
done
env -i PATH="$PATH" FIXTURE_HTTP="http://127.0.0.1:$port" FIXTURE_DB_PORT="$db_port" \
  NODE_EXTRA_CA_CERTS="$fixture_dir/postgres.crt" node tests/api/gmail-workspace-acceptance.mjs
if grep -Eq 'fixture-(access|refresh|page)-|synthetic provider error marker' "$fixture_dir/api.log"; then
  printf '%s\n' 'API log leaked provider details' >&2
  exit 1
fi

test "$(database_sql postgres -c 'SELECT count(*) FROM schema_migrations WHERE filename LIKE $$012%$$;')" = 1
test "$(database_sql casebee_app -c 'SELECT count(*) FROM messages;')" = 0
test "$(database_sql casebee_app -c 'SELECT count(*) FROM integration_oauth_states;')" = 0
test "$(database_sql postgres -c 'SELECT count(*) FROM platform_connections WHERE access_token IS NOT NULL OR refresh_token IS NOT NULL;')" = 0
test "$(database_sql postgres -c 'SELECT count(*) FROM platform_connections WHERE disabled_at IS NOT NULL AND (access_token_encrypted IS NOT NULL OR refresh_token_encrypted IS NOT NULL OR gmail_sync_cursor IS NOT NULL);')" = 0
test "$(database_sql postgres -c 'SELECT count(*) FROM platform_connections WHERE disabled_at IS NULL AND access_token_encrypted IS NOT NULL AND refresh_token_encrypted IS NOT NULL AND gmail_sync_cursor IS NOT NULL;')" = 1
for table in integration_connection_routes integration_sync_jobs schema_migrations; do
  if database_sql casebee_app -c "SELECT count(*) FROM $table;" >/dev/null 2>"$fixture_dir/denial.log"; then
    printf 'Unexpected casebee_app permission on %s\n' "$table" >&2
    exit 1
  fi
  grep -q 'permission denied' "$fixture_dir/denial.log"
done
printf 'Gmail Workspace grants, RLS, credential cleanup, and Migration 012 passed\n'
