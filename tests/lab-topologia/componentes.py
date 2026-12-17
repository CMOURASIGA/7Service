import http.client
import json
import os
import re
import socket
import socketserver
import sqlite3
import ssl
import sys
from contextlib import closing
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from assinatura import authenticate
from consumidor import consume, Expected

ROOT = Path(os.getenv("LAB_ROOT", "/lab"))
ROUTE = "/webhooks/mercadopago/orders"
OID = "ORDSYNTHETIC000001"
EXPECTED = Expected(OID,"ref-fixture","seller-fixture","app-fixture")
DB = ROOT/"fila"/"local.db"


class LocalHTTP(http.client.HTTPConnection):
    def __init__(self, name):
        super().__init__("localhost", timeout=3)
        self.name = name
        self.path = str(ROOT/name/"service.sock")

    def connect(self):
        if os.getenv("LAB_LOCAL_TCP"):
            self.sock = socket.create_connection(("127.0.0.1", int(os.environ["LAB_"+self.name])),3)
            return
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(3)
        self.sock.connect(self.path)


def process(role, path, headers, body):
    parsed = urlsplit(path)
    if parsed.path != ROUTE:
        return 404
    if role in ("tls","receptor"):
        target = "receptor" if role == "tls" else "verificador"
        with closing(LocalHTTP(target)) as client:
            forwarded = {k: headers.get(k,"") for k in ("x-signature","x-request-id")}
            client.request("POST",path,body,forwarded)
            with closing(client.getresponse()) as result:
                return result.status
    ids = parse_qs(parsed.query).get("data.id",[])
    if len(ids)!=1 or not re.fullmatch(r"ORD[A-Z0-9]{10,64}",ids[0]):
        return 400
    oid = ids[0]
    if not authenticate(oid,headers,(ROOT/"assinatura"/"fixture").read_bytes()):
        return 401
    event = json.loads(body)
    if event.get("type")!="order" or event.get("live_mode") is not False or event.get("data",{}).get("id")!=oid:
        return 400
    with closing(sqlite3.connect(DB)) as db, db:
        added=db.execute("INSERT INTO pending VALUES (?) ON CONFLICT DO NOTHING",(oid,)).rowcount
    return 201 if added else 200


def handler(role):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):
            pass

        def do_POST(self):
            try:
                self.connection.settimeout(3)
                size=int(self.headers.get("Content-Length","0"))
                code=process(role,self.path,self.headers,self.rfile.read(size)) if 0<size<=65536 else 413
            except (ValueError,TypeError,AttributeError):
                code=400
            except (OSError,sqlite3.Error,http.client.HTTPException):
                code=503
            self.send_response(code)
            self.send_header("Content-Length","0")
            self.end_headers()

        def do_GET(self):
            if role!="orders" or self.path!="/v1/orders/"+OID or self.headers.get("Authorization")!="Bearer synthetic":
                self.send_error(403)
                return
            state=dict(status="processed",status_detail="accredited")
            pay=dict(**state,id="PAYSYNTHETIC000001",amount="50.00",paid_amount="50.00",
                     payment_method=dict(id="pix",type="bank_transfer"))
            payload=json.dumps(dict(**state,id=OID,external_reference=EXPECTED.reference,
                user_id=EXPECTED.seller,integration_data=dict(application_id=EXPECTED.application),
                currency="BRL",total_amount="50.00",total_paid_amount="50.00",
                transactions=dict(payments=[pay]))).encode()
            self.send_response(200)
            self.send_header("Content-Length",str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
    return Handler


def fixture_connection(host,port,timeout):
    if (host,port)!=("api.mercadopago.com",443):
        raise ValueError("destination")
    return LocalHTTP("orders")


if __name__=="__main__":
    role=sys.argv[1]
    if role=="worker":
        print(consume(DB,EXPECTED,connection_factory=fixture_connection,test_token="synthetic"))
    elif role=="tls":
        server=HTTPServer(("127.0.0.1",int(os.getenv("LAB_PORT","8443"))),handler(role))
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(ROOT/"tls"/"cert",ROOT/"tls"/"key")
        server.socket=ctx.wrap_socket(server.socket,server_side=True)
        server.serve_forever()
    elif role in ("receptor","verificador","orders"):
        if role=="verificador":
            with closing(sqlite3.connect(DB)) as db:
                db.execute("CREATE TABLE IF NOT EXISTS pending(order_id TEXT PRIMARY KEY)")
        if os.getenv("LAB_LOCAL_TCP"):
            HTTPServer(("127.0.0.1",int(os.environ["LAB_"+role])),handler(role)).serve_forever()
        with socketserver.UnixStreamServer(str(ROOT/role/"service.sock"),handler(role)) as server:
            server.serve_forever()
