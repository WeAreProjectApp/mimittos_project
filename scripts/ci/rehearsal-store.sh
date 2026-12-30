#!/usr/bin/env bash
# Throwaway rehearsal, never merged. The store that was already seeded, with its blog emptied and its requests written down.
set -euo pipefail
mkdir -p /tmp/rehearsal
cd "$(dirname "$0")/../../backend"
venv/bin/python manage.py shell -c "from base_feature_app.models import Blog; Blog.objects.all().delete()"
exec venv/bin/python -u manage.py runserver 127.0.0.1:8000 --noreload > /tmp/rehearsal/store.log 2>&1
