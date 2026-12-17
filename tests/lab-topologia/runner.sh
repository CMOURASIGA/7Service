#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
d=$(mktemp -d)
prefix=cfiscal-$(basename "$d" | tr -cd '[:alnum:]')
image=python:3.12-slim
cleanup(){
  for r in tls receptor verificador orders; do docker rm -f "$prefix-$r" >/dev/null 2>&1 || true; done
  rm -rf "$d"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
python3 -B -c 'import sys; from pathlib import Path; from prova import prepare; prepare(Path(sys.argv[1]))' "$d"
docker image inspect "$image" >/dev/null # preload approved image on runner
common=(--network none --read-only --cap-drop ALL --security-opt no-new-privileges --user "$(id -u):$(id -g)" -v "$PWD:/app:ro" -w /app)
for r in orders verificador receptor tls; do
  case $r in
  orders) vols=(-v "$d/orders:/lab/orders");;
  verificador) vols=(-v "$d/verificador:/lab/verificador" -v "$d/assinatura:/lab/assinatura:ro" -v "$d/fila:/lab/fila");;
  receptor) vols=(-v "$d/receptor:/lab/receptor" -v "$d/verificador:/lab/verificador:ro");;
  tls) vols=(-v "$d/tls:/lab/tls:ro" -v "$d/receptor:/lab/receptor:ro");;
  esac
  docker run -d --name "$prefix-$r" "${common[@]}" "${vols[@]}" "$image" python -B componentes.py "$r" >/dev/null
  test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$prefix-$r")" = none
  docker exec "$prefix-$r" python -c 'import os;assert os.listdir("/sys/class/net")==["lo"]'
done
docker exec "$prefix-receptor" python -c 'from pathlib import Path;assert not any(Path("/lab",n).exists() for n in ("assinatura","tls","fila","orders"))'
# Test sender shares only TLS loopback. Fixture signer exists only in the test driver.
for i in {1..50}; do test -S "$d/verificador/service.sock" && test -S "$d/orders/service.sock" && test -S "$d/receptor/service.sock" && docker exec "$prefix-tls" python -c 'import socket;socket.create_connection(("127.0.0.1",8443),1).close()' 2>/dev/null && break; sleep .2; done
send(){
 docker run --rm --network "container:$prefix-tls" --read-only --cap-drop ALL --user "$(id -u):$(id -g)" -v "$PWD:/app:ro" -w /app -v "$d/tls/cert:/lab/tls/cert:ro" -v "$d/assinatura:/lab/assinatura:ro" "$image" python -B -c 'from prova import send;from pathlib import Path;import sys;print(send(Path("/lab"),8443,sys.argv[1]=="ok"))' "$1"
}
worker(){
 docker run --rm "${common[@]}" -v "$d/orders:/lab/orders:ro" -v "$d/fila:/lab/fila" "$image" python -B componentes.py worker
}
test "$(send invalid)" = 401
test "$(send ok)" = 201
test "$(send ok)" = 200
test "$(worker)" = confirmed
test "$(send ok)" = 201
test "$(worker)" = duplicate
cleanup
test ! -e "$d"
test -z "$(docker ps -aq --filter "name=$prefix-")"
echo PASS
