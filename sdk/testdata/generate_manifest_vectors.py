#!/usr/bin/env python3
# Regenerates manifest-vectors.json with an implementation independent of the Gateway, the API,
# and the SDKs. Run from the repo root: python3 sdk/testdata/generate_manifest_vectors.py
#
# The manifest hash binds an upload ticket to one commit. It is the lowercase hex SHA-256 of this
# UTF-8 JSON, with these keys in this order and no spaces:
#   {"size":<size_bytes>,"chunk":<chunk_size_bytes>,"thumb":"<thumbnail hash or empty>","chunks":["<hash>",...]}
# Sizes are plain decimal integers and every hash is 64 lowercase hex characters.
import hashlib
import json
import os

MIB = 1024 * 1024


def h(label):
    return hashlib.sha256(label.encode("utf-8")).hexdigest()


def canonical(size, chunk, thumb, chunks):
    ordered = {"size": size, "chunk": chunk, "thumb": thumb, "chunks": chunks}
    return json.dumps(ordered, separators=(",", ":"))


def vector(name, size, chunk, thumb, chunks):
    text = canonical(size, chunk, thumb, chunks)
    return {
        "name": name,
        "sizeBytes": size,
        "chunkSizeBytes": chunk,
        "thumbnailChunkHash": thumb,
        "chunkHashes": chunks,
        "canonical": text,
        "manifestHash": hashlib.sha256(text.encode("utf-8")).hexdigest(),
    }


three = [h("chunk-0"), h("chunk-1"), h("chunk-2")]

vectors = [
    vector("one chunk, no thumbnail", 1000, 4 * MIB, "", [h("chunk-0")]),
    vector("three chunks with a thumbnail", 8 * MIB + 1, 4 * MIB, h("thumbnail"), three),
    vector("chunks reordered", 8 * MIB + 1, 4 * MIB, h("thumbnail"), [three[1], three[0], three[2]]),
    vector("two chunks, size an exact multiple", 8 * MIB, 4 * MIB, h("thumbnail"), three[:2]),
    # The hash does not check manifest math, so this needs only one chunk to keep every digit.
    vector("size above 2^53 keeps every digit", 2**53 + 1, 64 * MIB, "", [h("chunk-0")]),
]

path = os.path.join(os.path.dirname(__file__), "manifest-vectors.json")
with open(path, "w") as f:
    json.dump({"vectors": vectors}, f, indent=2)
    f.write("\n")
