// Lets fake gateways keep upload bodies in memory whichever form the caller sent.
export async function toBytes(body: Uint8Array | Blob): Promise<Uint8Array> {
  return body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body
}
