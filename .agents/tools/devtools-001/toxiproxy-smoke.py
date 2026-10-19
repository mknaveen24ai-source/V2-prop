import subprocess,threading,http.server,urllib.request,json,time,pathlib,socket
root=pathlib.Path(__file__).resolve().parents[3]; evidence=root/'output/devtools-001'
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.end_headers();self.wfile.write(b'synthetic-ok')
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',18651),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
log=open(evidence/'toxiproxy.log','w');process=subprocess.Popen([str(evidence/'bin/toxiproxy-server'),'-host','127.0.0.1','-port','18650'],stdout=log,stderr=log)
def api(path,data=None,method=None):
 req=urllib.request.Request('http://127.0.0.1:18650'+path,data=json.dumps(data).encode() if data is not None else None,headers={'Content-Type':'application/json'},method=method)
 with urllib.request.urlopen(req,timeout=2) as r:return r.read()
def fetch():
 with urllib.request.urlopen('http://127.0.0.1:18652',timeout=2) as r:return r.read()
results=[]
try:
 for i in range(30):
  try:api('/version');break
  except OSError:time.sleep(.1)
 api('/proxies',{'name':'synthetic','listen':'127.0.0.1:18652','upstream':'127.0.0.1:18651','enabled':True});assert fetch()==b'synthetic-ok';results.append('forwarding')
 api('/proxies/synthetic/toxics',{'name':'delay','type':'latency','stream':'downstream','toxicity':1,'attributes':{'latency':150,'jitter':0}});start=time.monotonic();assert fetch()==b'synthetic-ok';assert time.monotonic()-start>=.12;results.append('delay')
 api('/proxies/synthetic/toxics/delay',method='DELETE');api('/proxies/synthetic',{'enabled':False})
 try:fetch();raise AssertionError('disabled proxy unexpectedly responded')
 except (OSError,TimeoutError):results.append('disconnection')
 api('/proxies/synthetic',{'enabled':True});assert fetch()==b'synthetic-ok';results.append('restoration')
 (evidence/'toxiproxy-smoke.json').write_text(json.dumps({'result':'PASS','assertions':len(results),'checks':results,'scope':'synthetic HTTP; real Redis/PostgreSQL/Engine fail-closed recovery NOT VERIFIED'},indent=2));print(results)
finally:
 process.terminate();process.wait(timeout=5);server.shutdown();server.server_close();log.close()
