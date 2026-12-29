#!/usr/bin/env bash
# Throwaway rehearsal, never merged. The MySQL of this runner with the tables of the store, made by the code of this
# branch, and a second copy of the code, at the commit of the first argument, that will read the same tables.
set -euo pipefail
OTHER="${1:?commit of the second copy}"
cd "$(dirname "$0")/../.."
sudo systemctl start mysql.service
for _ in $(seq 60); do mysql -uroot -proot -e 'SELECT 1' > /dev/null 2>&1 && break; sleep 1; done
mysql -uroot -proot -e 'CREATE DATABASE rehearsal CHARACTER SET utf8mb4' 2> /dev/null
(cd backend && venv/bin/python manage.py migrate --no-input > /dev/null)
git fetch --quiet --depth 1 origin "$OTHER"
git worktree add --quiet --detach /tmp/second-copy "$OTHER"
