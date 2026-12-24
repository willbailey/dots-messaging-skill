"""Verify the published skill payloads against fresh local builds without extracting files."""
from hashlib import sha256
import json
from pathlib import Path
from zipfile import ZipFile

root = Path(__file__).resolve().parent.parent
version = json.loads((root / 'package.json').read_text())['version']
downloads = root / 'downloads'
checksums = {name: digest for digest, name in
             (line.split() for line in (downloads / 'SHA256SUMS').read_text().splitlines())}

skill = 'dot-messaging'

filename = f'{skill}-{version}.zip'
artifact = downloads / filename
if set(checksums) != {path.name for path in downloads.glob('*.zip')}:
    raise SystemExit('Mismatched download list')
for name, digest in checksums.items():
    if sha256((downloads / name).read_bytes()).hexdigest() != digest:
        raise SystemExit(f'Checksum mismatch for {name}')
if not artifact.exists() and json.loads((root/'package.json').read_text()).get('publishedVersion',version) != version:
    # The candidate stays outside the published download directory. Compare
    # each packaged file to the reviewed skill tree in this checkout.
    with ZipFile(root/'release'/filename) as build:
        files = {str(p.relative_to(root)) for p in (root/skill).rglob('*') if p.is_file()}
        names = [p.filename for p in build.infolist() if not p.is_dir()]
        if len(names) != len(files) or set(names) != files or any(build.read(f) != (root/f).read_bytes() for f in files):
            raise SystemExit('Candidate ZIP does not match the skill')
        print(f'{filename} matches {len(files)} source files. Public downloads verified separately.')
    raise SystemExit(0)
with ZipFile(root / 'release' / filename) as build, ZipFile(artifact) as shipped:
    expected = set(build.namelist())
    if set(shipped.namelist()) != expected or len(shipped.infolist()) != len(expected):
        raise SystemExit(f'Unexpected files in {filename}')
    for name in expected:
        source, dest = build.getinfo(name), shipped.getinfo(name)
        if source.file_size != dest.file_size or source.external_attr != dest.external_attr or build.read(name) != shipped.read(name):
            raise SystemExit(f'File mismatch in {filename} for {name}')
    print(f'{filename} matches all {len(expected)} build entries')
