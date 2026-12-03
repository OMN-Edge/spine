#!/bin/sh
# An invented PDF signed by one person and then, in a later revision that covers the whole file, by another, for signatures-cms.test.ts. Run from this directory: ./make-twice-fixture.sh
# Needs OpenSSL 3.4+ and python3. Names and keys are made up; nothing here is real.
set -e
HERE=$PWD; work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cp make-signed-pdf.py "$work/make.py"; cd "$work"
ec() { openssl ecparam -name prime256v1 -genkey -noout -out "$1.key"; }
ec root; openssl req -new -x509 -key root.key -subj "/CN=Example Twice Root CA/O=Example Trust" -days 3650 -out root.pem -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
leaf() { ec "$1"; openssl req -new -key "$1.key" -subj "$2" -out "$1.csr"; openssl x509 -req -in "$1.csr" -CA root.pem -CAkey root.key -CAcreateserial -out "$1.pem" -days 3650; }
leaf first "/GN=Ana/SN=Prima/CN=Ana Prima"
leaf second "/GN=Dan/SN=Secund/CN=Dan Secund"
python3 make.py once.pdf first.pem first.key root.pem
cat > again.py <<'PY'
import subprocess, sys
pdf = open("once.pdf", "rb").read(); size = 8192
prev = int(pdf.rsplit(b"startxref\n", 1)[1].split(b"\n")[0])
head = b"7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /ETSI.CAdES.detached /ByteRange [0 0000000000 0000000000 0000000000] /M (D:20260302101500+02'00') /Contents <"
at = len(pdf)
tail = b"> >>\nendobj\n"
xref = at + len(head) + size + len(tail)
tail += b"xref\n7 1\n%010d 00000 n \ntrailer\n<< /Size 8 /Root 1 0 R /Prev %d >>\nstartxref\n%d\n%%%%EOF\n" % (at, prev, xref)
c = at + len(head) - 1; end = c + size + 2
head = head.replace(b"[0 0000000000 0000000000 0000000000]", b"[0 %010d %010d %010d]" % (c, end, len(tail) - 1))
open("signed.bin", "wb").write(pdf + head[:-1] + tail[1:])
der = subprocess.run(["openssl", "cms", "-sign", "-binary", "-outform", "DER", "-signer", "second.pem", "-inkey", "second.key", "-md", "sha256", "-in", "signed.bin", "-certfile", "root.pem"], check=True, capture_output=True).stdout
open(sys.argv[1], "wb").write(pdf + head + der.hex().encode().ljust(size, b"0") + tail)
PY
python3 again.py "$HERE/signed-twice.pdf"
openssl x509 -in root.pem -outform DER -out "$HERE/chain-root-twice.der"
