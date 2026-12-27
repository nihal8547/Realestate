#!/bin/sh
# Runs once, when the database volume is new. The erp database is made by the image itself.
# n8n and Evolution API get their own users, which cannot open the ERP's data.
set -e
make() {
  psql -v ON_ERROR_STOP=1 -v name="$1" -v password="$2" -U "$POSTGRES_USER" -d postgres <<'SQL'
CREATE ROLE :"name" LOGIN PASSWORD :'password';
CREATE DATABASE :"name" OWNER :"name";
REVOKE CONNECT ON DATABASE :"name" FROM PUBLIC;
SQL
}
make n8n "$N8N_DB_PASSWORD"
make evolution "$EVOLUTION_DB_PASSWORD"
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "REVOKE CONNECT ON DATABASE $POSTGRES_DB FROM PUBLIC" -c "REVOKE CONNECT ON DATABASE postgres FROM PUBLIC"
