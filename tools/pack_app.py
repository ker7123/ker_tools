# SPDX-License-Identifier: GPL-3.0-or-later
# Packs a "build": "unit" app for the MGU Store: <id>@<version>.src.tgz and the <id>.src.tgz alias, the same layout
# as carplay_map_toggle / ker_drive_log_usb: mgu-app.json, release.json, src/*, and the <id>@<version>/ tree.
# ustar, owner 0/0, fixed time, LF text without BOM, no macOS resource forks.
#
#   python3 tools/pack_app.py app/ker_log
import io, json, os, sys, tarfile, gzip

MTIME = 1765270800  # 2025-12-09 09:00 UTC, fixed so a rebuild gives the same bytes
TEXT = ('.js', '.json', '.xml', '.txt', '.md')

def add(tar, path, arc):
    ti = tarfile.TarInfo(arc)
    ti.uid = ti.gid = 0; ti.uname = ti.gname = ''; ti.mtime = MTIME
    if os.path.isdir(path):
        ti.type = tarfile.DIRTYPE; ti.mode = 0o755
        tar.addfile(ti)
        for n in sorted(os.listdir(path)):
            if n.startswith('._') or n == '.DS_Store':
                continue
            add(tar, os.path.join(path, n), arc + '/' + n)
        return
    data = open(path, 'rb').read()
    if path.endswith(TEXT):
        if data.startswith(b'\xef\xbb\xbf'):
            data = data[3:]
        if b'\r\n' in data:
            raise SystemExit('CRLF in ' + path)
    ti.mode = 0o644; ti.size = len(data)
    tar.addfile(ti, io.BytesIO(data))

def main(d):
    m = json.load(open(os.path.join(d, 'mgu-app.json')))
    app_id, ver, tree = m['id'], m['version'], m['tree']
    assert tree == app_id + '@' + ver, 'tree name must be id@version'
    pkg = json.load(open(os.path.join(d, tree, 'package.json')))
    assert pkg['version'] == ver, 'package.json version differs'
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w', format=tarfile.USTAR_FORMAT) as tar:
        for f in ['mgu-app.json', 'release.json'] + m['modules']:
            add(tar, os.path.join(d, f), f)
        add(tar, os.path.join(d, tree), tree)
    gz = io.BytesIO()
    with gzip.GzipFile(fileobj=gz, mode='wb', mtime=MTIME, filename='') as g:
        g.write(raw.getvalue())
    for name in (app_id + '@' + ver + '.src.tgz', app_id + '.src.tgz'):
        open(os.path.join(d, name), 'wb').write(gz.getvalue())
    print(app_id, ver, len(gz.getvalue()), 'bytes')

if __name__ == '__main__':
    main(sys.argv[1])
