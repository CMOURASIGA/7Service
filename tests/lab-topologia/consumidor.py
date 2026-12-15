"""One queued sandbox order per call. Transport is injected; no network default."""
import json
import re
import sqlite3
from contextlib import closing
from dataclasses import dataclass

HOST = "api.mercadopago.com"


@dataclass(frozen=True)
class Expected:
    order_id: str
    reference: str
    seller: str
    application: str


def consume(queue, expected, *, connection_factory=None, test_token=None):
    if connection_factory is None or not test_token:
        return "disabled"
    oid = expected.order_id
    if not re.fullmatch(r"ORD[A-Z0-9]{10,64}", oid):
        return "invalid_id"
    with closing(sqlite3.connect(queue)) as db, db:
        # Serialize the single-order lab worker, including concurrent consumers.
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS confirmations (order_id TEXT PRIMARY KEY, payment_id TEXT UNIQUE NOT NULL)")
        if not db.execute("SELECT 1 FROM pending WHERE order_id=?", (oid,)).fetchone():
            return "idle"
        if db.execute("SELECT 1 FROM confirmations WHERE order_id=?", (oid,)).fetchone():
            db.execute("DELETE FROM pending WHERE order_id=?", (oid,))
            return "duplicate"
        # HTTPSConnection-compatible interface: one explicit GET; no redirect machinery.
        with closing(connection_factory(HOST, 443, timeout=3)) as conn:
            conn.request("GET", "/v1/orders/" + oid, headers={"Authorization": "Bearer " + test_token})
            with closing(conn.getresponse()) as response:
                if response.status != 200:
                    return "redirect_refused" if 300 <= response.status < 400 else "retry"
                raw = response.read(65537)
        if len(raw) > 65536:
            return "invalid_response"
        try:
            order = json.loads(raw)
            payments = order["transactions"]["payments"]
            if not isinstance(payments, list) or len(payments) != 1:
                return "mismatch"
            payment = payments[0]
            if (order["id"] != oid or order["external_reference"] != expected.reference
                    or str(order["user_id"]) != expected.seller
                    or str(order["integration_data"]["application_id"]) != expected.application
                    or order.get("live_mode", False) is not False or order["currency"] != "BRL"
                    or payment["payment_method"]["id"] != "pix"
                    or payment["payment_method"]["type"] != "bank_transfer"):
                return "mismatch"
            if not all(item["status"] == "processed" and item["status_detail"] == "accredited"
                       for item in (order, payment)):
                return "unconfirmed"
            if any(amount != "50.00" for amount in (order["total_amount"], order["total_paid_amount"],
                                                     payment["amount"], payment["paid_amount"])):
                return "mismatch"
            pid = payment["id"]
            if not re.fullmatch(r"PAY[A-Z0-9]{10,64}", pid):
                return "mismatch"
        except (ValueError, TypeError, KeyError, UnicodeError):
            return "invalid_response"
        if not db.execute("INSERT INTO confirmations VALUES (?,?) ON CONFLICT DO NOTHING",
                          (oid, pid)).rowcount:
            return "duplicate_payment"
        db.execute("DELETE FROM pending WHERE order_id=?", (oid,))
        return "confirmed"
