import concurrent.futures, hashlib, hmac, http.client, json, os, socket, sqlite3, ssl, subprocess, sys, tempfile, time
from contextlib import closing
from pathlib import Path
from componentes import OID, ROUTE

def prepare(root):
    for name in ("tls","assinatura","receptor","verificador","orders","fila"):
        (root/name).mkdir()
    (root/"assinatura"/"fixture").write_bytes(os.urandom(32))
    subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
        "-addext","subjectAltName=IP:127.0.0.1","-keyout",root/"tls/key","-out",root/"tls/cert"],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

def send(root,port,valid=True):
    ts=str(int(time.time()))
    key=(root/"assinatura/fixture").read_bytes() if valid else b"wrong"
    sig=hmac.new(key,f"id:{OID.lower()};request-id:fixture;ts:{ts};".encode(),hashlib.sha256).hexdigest()
    ctx=ssl.create_default_context(cafile=root/"tls/cert")
    with closing(http.client.HTTPSConnection("127.0.0.1",port,timeout=4,context=ctx)) as c:
        c.request("POST",ROUTE+"?data.id="+OID,json.dumps(dict(type="order",live_mode=False,data=dict(id=OID))),
                  {"x-signature":f"ts={ts},v1={sig}","x-request-id":"fixture"})
        return c.getresponse().status

def check(root,port,worker):
    assert send(root,port,False)==401
    with concurrent.futures.ThreadPoolExecutor(2) as w:
        assert sorted(w.map(lambda _:send(root,port),range(2)))==[200,201]
    assert worker()=="confirmed"
    assert send(root,port)==201
    assert worker()=="duplicate"
    with closing(sqlite3.connect(root/"fila/local.db")) as db:
        assert db.execute("select count(*) from confirmations").fetchone()==(1,)
    print("PASS TLS / signature / durable enqueue / duplicate / controlled GET")

if __name__=="__main__":
    with tempfile.TemporaryDirectory() as folder:
        root=Path(folder)
        prepare(root)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1",0))
            port=probe.getsockname()[1]
        env=dict(PATH=os.defpath,LAB_ROOT=folder,LAB_PORT=str(port))
        if "--tcp" in sys.argv:
            env["LAB_LOCAL_TCP"]="1"
            for name in ("orders","verificador","receptor"):
                with socket.socket() as probe:
                    probe.bind(("127.0.0.1",0))
                    env["LAB_"+name]=str(probe.getsockname()[1])
        cmd=[sys.executable,"-B","componentes.py"]
        processes=[]
        try:
            for role in ("orders","verificador","receptor","tls"):
                processes.append(subprocess.Popen(cmd+[role],env=env))
            for _ in range(100):
                try:
                    with socket.create_connection(("127.0.0.1",port),timeout=.1): pass
                    if env.get("LAB_LOCAL_TCP") or all((root/x/"service.sock").exists() for x in ("orders","verificador","receptor")): break
                except OSError: pass
                time.sleep(.05)
            check(root,port,lambda: subprocess.check_output(cmd+["worker"],env=env,text=True).strip())
        finally:
            for p in processes: p.terminate()
            for p in processes: p.wait(timeout=5)
    assert not root.exists()
    try: socket.create_connection(("127.0.0.1",port),timeout=1).close()
    except ConnectionRefusedError: print("PASS cleanup")
    else: raise RuntimeError("listener still open")
