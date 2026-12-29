#!/usr/bin/env bash
# Throwaway rehearsal, never merged. The seeded store, with 65 products, at a port that the site does not know.
set -euo pipefail
cd "$(dirname "$0")/../../backend"
venv/bin/python manage.py create_fake_data --peluches 65 --blogs 6 --orders 5 --users 3 > /dev/null
exec venv/bin/python manage.py runserver 127.0.0.1:8001 --noreload
