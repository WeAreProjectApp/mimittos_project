#!/usr/bin/env bash
# Throwaway rehearsal, never merged. The public name of the site on this runner: a web server with its own certificate
# in front of the store and the site, that refuses too many requests. A file named busy, down or slow in the folder
# makes the store refuse, fail or never finish.
set -euo pipefail
D=/tmp/rehearsal
mkdir -p "$D"
[ -x /usr/sbin/nginx ] || bash "$(dirname "$0")/install-system-packages.sh" nginx
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=mimittos.com -addext subjectAltName=DNS:mimittos.com \
  -keyout "$D/key.pem" -out "$D/cert.pem" 2> /dev/null
echo '127.0.0.1 mimittos.com' | sudo tee -a /etc/hosts > /dev/null
# Without root the test runner can stop it at the end.
sudo sysctl -q -w net.ipv4.ip_unprivileged_port_start=443
cat > "$D/nginx.conf" <<'CONF'
pid /tmp/rehearsal/nginx.pid;
error_log /tmp/rehearsal/error.log;
events { worker_connections 1024; }
http {
  client_body_temp_path /tmp/rehearsal/body; proxy_temp_path /tmp/rehearsal/proxy; fastcgi_temp_path /tmp/rehearsal/fastcgi;
  uwsgi_temp_path /tmp/rehearsal/uwsgi; scgi_temp_path /tmp/rehearsal/scgi;
  log_format who '$request_method $request_uri $status $http_user_agent';
  access_log /tmp/rehearsal/access.log who;
  limit_req_zone $binary_remote_addr zone=store:1m rate=4r/s;
  limit_req_status 429;
  server {
    listen 443 ssl;
    server_name mimittos.com;
    ssl_certificate /tmp/rehearsal/cert.pem;
    ssl_certificate_key /tmp/rehearsal/key.pem;
    location /api/ {
      limit_req zone=store burst=8 nodelay;
      if (-f /tmp/rehearsal/busy) { return 429; }
      if (-f /tmp/rehearsal/down) { return 503; }
      if (-f /tmp/rehearsal/slow) { proxy_pass http://127.0.0.1:8009; }
      proxy_pass http://127.0.0.1:8001;
    }
    location / { proxy_pass http://127.0.0.1:3001; }
  }
}
CONF
# Some runners come with another web server already there.
sudo ss -ltnp 'sport = :443' >&2 || true
sudo systemctl stop nginx apache2 2> /dev/null || true
sudo fuser -k 443/tcp > /dev/null 2>&1 || true
node -e 'require("net").createServer(() => {}).listen(8009, "127.0.0.1")' &
echo ready > "$D/ready"
exec /usr/sbin/nginx -e "$D/error.log" -c "$D/nginx.conf" -g 'daemon off;'
