import re, time, hmac, hashlib

def authenticate(order, headers, key):
    request_id = headers.get("x-request-id", "")
    if not re.fullmatch(r"[a-zA-Z0-9-]{1,128}", request_id):
        return False
    signature = headers.get("x-signature", "")
    fields = [part.strip().partition("=") for part in signature.split(",")]
    values = {name: value for name, _, value in fields}
    if len(fields) != 2 or set(values) != {"ts", "v1"}:
        return False
    ts = values["ts"]
    if not re.fullmatch(r"(?:[0-9]{10}|[0-9]{13})", ts):
        return False
    if abs(time.time() - int(ts) / (1000 if len(ts) == 13 else 1)) > 600:
        return False
    manifest = f"id:{order.lower()};request-id:{request_id};ts:{ts};"
    expected = hmac.new(key, manifest.encode(), hashlib.sha256).hexdigest()
    return bool(re.fullmatch(r"[a-fA-F0-9]{64}", values["v1"])) and hmac.compare_digest(expected, values["v1"].lower())
