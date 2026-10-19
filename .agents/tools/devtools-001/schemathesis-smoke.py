import http.server,threading,json,subprocess,pathlib
root=pathlib.Path(__file__).resolve().parents[3];e=root/'output/devtools-001'
schema={'openapi':'3.0.3','info':{'title':'SYNTHETIC TOOL SMOKE ONLY','version':'1'},'paths':{'/health':{'get':{'responses':{'200':{'description':'synthetic health','content':{'application/json':{'schema':{'type':'object','required':['ok'],'properties':{'ok':{'type':'boolean'}}}}}}}}}}}
(e/'synthetic-openapi.json').write_text(json.dumps(schema))
class H(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(b'{"ok":true}')
 def log_message(self,*args):pass
s=http.server.ThreadingHTTPServer(('127.0.0.1',18653),H);threading.Thread(target=s.serve_forever,daemon=True).start()
try:
 cmd=[str(e/'python-tools/bin/schemathesis'),'run',str(e/'synthetic-openapi.json'),'--url','http://127.0.0.1:18653','--include-method','GET','--phases','examples,coverage','--checks','status_code_conformance,content_type_conformance,response_schema_conformance','--max-time','15','--workers','1']
 p=subprocess.run(cmd,capture_output=True,text=True,timeout=30,cwd=e);(e/'schemathesis.log').write_text(p.stdout+p.stderr);(e/'schemathesis.exit').write_text(str(p.returncode));print('synthetic contract exit',p.returncode)
 if p.returncode:raise SystemExit(p.returncode)
finally:s.shutdown();s.server_close()
