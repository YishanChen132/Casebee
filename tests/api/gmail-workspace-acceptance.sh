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
line_workspace=${CASEBEE_FIXTURE_LINE_WORKSPACE:-false}
[[ "$line_workspace" == true || "$line_workspace" == false ]]
db_env=(env -i PATH="$PATH" NODE_ENV=production NODE_EXTRA_CA_CERTS="$fixture_dir/postgres.crt")
database_sql() {
  local role=$1
  shift
  docker exec -i "$container" psql -XqAt -v ON_ERROR_STOP=1 -U "$role" -d "$database" "$@"
}
database_sql postgres <<'SQL'
CREATE ROLE casebee_fixture_owner LOGIN NOSUPERUSER NOBYPASSRLS;
ALTER DATABASE casebee_test_gmail OWNER TO casebee_fixture_owner;
SQL
migrate() {
  "${db_env[@]}" DATABASE_URL="postgresql://casebee_fixture_owner@127.0.0.1:$db_port/$database?sslmode=verify-full" \
    node --conditions=casebee-compiled "$1"
}

if [[ "$line_workspace" == true ]]; then
  baseline="$fixture_dir/baseline"
  mkdir -p "$baseline/apps/api" "$baseline/database/migrations"
  cp -r apps/api/dist "$baseline/apps/api/"
  cp database/migrations/00*.sql database/migrations/01[012]_*.sql "$baseline/database/migrations/"
  cp package.json "$baseline/"
  ln -s "$PWD/node_modules" "$baseline/node_modules"
  migrate "$baseline/apps/api/dist/scripts/migrate.js"
  ledger_sql="SELECT md5(string_agg(filename || checksum || ran_at::text, ',' ORDER BY filename)) FROM schema_migrations WHERE filename < '013' HAVING count(*)=12;"
  baseline_ledger=$(database_sql postgres -c "$ledger_sql")
  [[ "$baseline_ledger" =~ ^[0-9a-f]{32}$ ]]
  database_sql casebee_fixture_owner <<'SQL'
INSERT INTO users (id, identity_provider, provider_subject, display_name) VALUES ('upgrade-user','google','upgrade-user','Upgrade fixture');
INSERT INTO workspaces (id, owner_user_id) VALUES ('upgrade-workspace','upgrade-user');
BEGIN;
SELECT set_config('casebee.workspace_id','upgrade-workspace',true);
INSERT INTO platform_connections (id, platform, provider_account_subject) VALUES ('upgrade-gmail','Gmail','upgrade-provider');
INSERT INTO messages (id, platform, sender_id, sender_name, text, timestamp, thread_id, connection_id)
VALUES ('upgrade-message','Gmail','upgrade-sender','Upgrade fixture','Existing message',now(),'upgrade-thread','upgrade-gmail');
COMMIT;
SQL
fi

migrate apps/api/dist/scripts/migrate.js

if [[ "$line_workspace" == true ]]; then
  migrate apps/api/dist/scripts/migrate.js
  test "$(database_sql postgres -c "$ledger_sql")" = "$baseline_ledger"
  test "$(database_sql postgres -c "SELECT count(*) FROM platform_connections WHERE workspace_id='upgrade-workspace' AND id='upgrade-gmail' AND platform='Gmail';")" = 1
  test "$(database_sql postgres -c "SELECT count(*) FROM messages WHERE workspace_id='upgrade-workspace' AND id='upgrade-message' AND connection_id='upgrade-gmail' AND text='Existing message';")" = 1
  test "$(database_sql postgres -c "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.line_webhook_events'::regclass;")" = t
  test "$(database_sql postgres -c "SELECT count(*) FROM pg_constraint WHERE conrelid='public.line_webhook_events'::regclass AND contype IN ('f','u');")" = 5
  test "$(database_sql postgres -c "SELECT to_regclass('public.idx_line_webhook_retry') IS NOT NULL;")" = t
  test "$(database_sql postgres -c "SELECT count(*) FROM pg_proc WHERE oid IN ('public.lookup_line_webhook_route(text)'::regprocedure,'public.update_line_webhook_route(text,text,text)'::regprocedure) AND prosecdef AND pg_get_userbyid(proowner)='casebee_fixture_owner' AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) WHERE grantee=0 AND privilege_type='EXECUTE');")" = 2
  printf 'Migration 013 upgrade, idempotent replay, preserved ledger and Gmail data, RLS and definer ownership passed\n'
fi

database_sql postgres <<'SQL'
CREATE ROLE casebee_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
GRANT CONNECT ON DATABASE casebee_test_gmail TO casebee_app;
GRANT USAGE ON SCHEMA public TO casebee_app;
GRANT SELECT, INSERT, UPDATE ON public.users, public.workspaces, public.sessions TO casebee_app;
GRANT SELECT, INSERT, DELETE ON public.auth_oauth_states TO casebee_app;
SQL
# Exercise the same grant list that is proposed for production.
sed -n '/^GRANT SELECT, INSERT, DELETE ON public.integration_oauth_states/,/^GRANT SELECT ON public.rag_examples/p' docs/03-deployment.md | database_sql postgres

if [[ "$line_workspace" == true ]]; then
  sed -n '/^GRANT SELECT, INSERT, UPDATE ON public.line_webhook_events/,/^GRANT EXECUTE ON FUNCTION public.update_line_webhook_route/p' docs/03-deployment.md | database_sql casebee_fixture_owner
fi

port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
origin=https://casebee.example.test
"${db_env[@]}" PORT="$port" DATABASE_URL="postgresql://casebee_app@127.0.0.1:$db_port/$database?sslmode=verify-full" \
  CASEBEE_SERVE_WEB=true CASEBEE_AUTH_REQUIRED=true CASEBEE_LOGIN_ONLY=true CASEBEE_GOOGLE_PUBLIC_LOGIN=false \
  CASEBEE_GOOGLE_ALLOWED_EMAILS=A@example.test,B@example.test \
  CASEBEE_WEB_ORIGIN="$origin" FRONTEND_URL="$origin" GOOGLE_OIDC_CLIENT_ID=fixture-login GOOGLE_OIDC_CLIENT_SECRET=fixture \
  GOOGLE_OIDC_REDIRECT_URI="$origin/api/auth/google/callback" CASEBEE_GMAIL_WORKSPACE_ENABLED=true \
  GOOGLE_CLIENT_ID=fixture-gmail GOOGLE_CLIENT_SECRET=fixture GOOGLE_REDIRECT_URI="$origin/api/integrations/gmail/callback" \
  CASEBEE_TOKEN_ENCRYPTION_KEY="$(printf '%064d' 7)" GMAIL_AUTO_POLL_ENABLED=false CASEBEE_LINE_ENABLED=false \
  LINE_WORKER_ENABLED=false CASEBEE_LINE_WORKSPACE_ENABLED="$line_workspace" AI_PROVIDER=rule \
  node --conditions=casebee-compiled --import ./tests/api/fixtures/gmail-workspace-loader.mjs \
  apps/api/dist/server.js > "$fixture_dir/api.log" 2>&1 &
server_pid=$!
for attempt in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$server_pid" 2>/dev/null; then cat "$fixture_dir/api.log"; exit 1; fi
  sleep 1
done
env -i PATH="$PATH" FIXTURE_HTTP="http://127.0.0.1:$port" FIXTURE_DB_PORT="$db_port" \
  NODE_EXTRA_CA_CERTS="$fixture_dir/postgres.crt" FIXTURE_LINE_WORKSPACE="$line_workspace" PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" node tests/api/gmail-workspace-acceptance.mjs
if grep -Eq 'fixture-(access|refresh|page|line-token|line-secret)-|synthetic provider error marker' "$fixture_dir/api.log"; then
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

if [[ "$line_workspace" == true ]]; then
  test "$(database_sql postgres -c 'SELECT count(*) FROM schema_migrations WHERE filename LIKE $$013%$$;')" = 1
  test "$(database_sql casebee_app -c 'SELECT count(*) FROM line_webhook_events;')" = 0
  test "$(database_sql postgres -c "SELECT count(*) FROM integration_connection_routes WHERE provider='LINE' AND NOT active AND channel_secret_encrypted IS NULL;")" = 2
  test "$(database_sql postgres -c "SELECT count(*) FROM platform_connections WHERE platform='LINE' AND disabled_at IS NOT NULL AND channel_secret_encrypted IS NULL AND access_token_encrypted IS NULL;")" = 2
  database_sql postgres <<'SQL'
BEGIN;
SELECT set_config('casebee.workspace_id', workspace_id, true),
       set_config('fixture.line_own_connection', id, true)
FROM platform_connections WHERE platform='LINE' AND provider_account_subject='10001';
SELECT set_config('fixture.line_foreign_connection', id, true)
FROM platform_connections WHERE platform='LINE' AND provider_account_subject='10002';
SELECT set_config('fixture.line_foreign_message', id, true)
FROM messages WHERE connection_id=current_setting('fixture.line_foreign_connection') LIMIT 1;
SET LOCAL ROLE casebee_app;
DO $$
BEGIN
  BEGIN
    INSERT INTO line_webhook_events(connection_id, external_event_id, event_type)
    VALUES (current_setting('fixture.line_foreign_connection'), 'cross-workspace', 'message');
    RAISE EXCEPTION 'RLS allowed a foreign connection';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    INSERT INTO line_webhook_events(connection_id, external_event_id, event_type, message_id)
    VALUES (current_setting('fixture.line_own_connection'), 'cross-message', 'message', current_setting('fixture.line_foreign_message'));
    RAISE EXCEPTION 'RLS allowed a foreign message';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF public.update_line_webhook_route(current_setting('fixture.line_foreign_connection'), 'U' || repeat('b',32), 'register') THEN
    RAISE EXCEPTION 'Cross-workspace routing update succeeded';
  END IF;
END $$;
ROLLBACK;
SQL
  printf 'LINE Workspace ledger, unscoped RLS denial, scoped routing grants and credential cleanup passed\n'
fi
