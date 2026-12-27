#!/bin/sh
# Runs once, when the database volume is new. The erp database is made by the image itself.
set -e
for name in n8n evolution; do
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE $name"
done
