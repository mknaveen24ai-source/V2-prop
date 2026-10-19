"""Install only reviewed lock entries; never execute downloaded installer scripts."""
import pathlib,json,urllib.request,hashlib,tarfile,io
base=pathlib.Path(__file__).resolve().parent;root=base.parents[2];dest=root/'output/devtools-001/bin';dest.mkdir(parents=True,exist_ok=True)
for entry in json.loads((base/'binary-lock.json').read_text()):
 target=dest/entry['name']
 if target.exists():
  print(entry['name'],'already exists; preserved');continue
 data=urllib.request.urlopen(entry['url'],timeout=90).read()
 if hashlib.sha256(data).hexdigest()!=entry['sha256']:raise RuntimeError('checksum mismatch: '+entry['name'])
 if entry['archive']:
  with tarfile.open(fileobj=io.BytesIO(data)) as tf:
   member=next(m for m in tf.getmembers() if pathlib.PurePosixPath(m.name).name==entry['name'] and m.isfile());data=tf.extractfile(member).read()
 target.write_bytes(data);target.chmod(0o700);print(entry['name'],'installed checksum verified')
