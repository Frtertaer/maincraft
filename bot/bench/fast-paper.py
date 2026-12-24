#!/usr/bin/env python3
"""Prepare a Paper copy for accelerated test worlds: fast-paper.py <base dir> <tick rate>

Paper measures digging in wall time (ServerLevel.lagCompensationTick = nanoTime / 50 ms), so under `/tick rate 60` every
block takes three times longer than the rules say. This writes <base>/fast-<rate>/ServerLevel.class where 50 ms became
1000/rate ms. Used only by bench/server.sh with a rate above 20; at 20 the untouched server runs.
"""
import struct, sys, zipfile, glob, os
base, rate = sys.argv[1], int(sys.argv[2])
jar = glob.glob(f"{base}/versions/*/*.jar")[0]
name = "net/minecraft/server/level/ServerLevel.class"
data = bytearray(zipfile.ZipFile(jar).read(name))
n, off, hits = struct.unpack(">H", data[8:10])[0], 10, 0
i = 1
while i < n:
    tag = data[off]
    if tag == 1: off += 3 + struct.unpack(">H", data[off + 1:off + 3])[0]
    elif tag in (3, 4, 9, 10, 11, 12, 17, 18): off += 5
    elif tag in (5, 6):
        if tag == 5 and struct.unpack(">q", data[off + 1:off + 9])[0] == 50:
            data[off + 1:off + 9] = struct.pack(">q", max(1, round(1000 / rate)))
            hits += 1
        off += 9
        i += 1
    elif tag in (7, 8, 16, 19, 20): off += 3
    elif tag == 15: off += 4
    else: raise SystemExit(f"constant pool tag {tag}")
    i += 1
if hits != 1: raise SystemExit(f"expected one 50 ms constant, found {hits}")
out = f"{base}/fast-{rate}/{name}"
os.makedirs(os.path.dirname(out), exist_ok=True)
open(out, "wb").write(data)
print(out)
