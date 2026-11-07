// TEST-ONLY deterministic voter signing keys.
//
// The backend now requires votes to be signed with the key registered for the
// account. Seeded test voters have no browser, so their key pair is derived
// from the institution ID: the seed scripts store the public key, and the
// vote-package helper signs with the matching private key.
//
// These keys are public by construction. Never use them outside the
// isolated test stack.
const crypto = require("crypto");

// P-256 group order
const N = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
);

function b64url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function testVoterKeyPair(institutionId) {
  let counter = 0;
  let d;
  // Re-hash until the scalar is in [1, n-1] (practically always first try)
  do {
    d = crypto
      .createHash("sha256")
      .update(`test-voter-key:v1:${String(institutionId).toUpperCase()}:${counter++}`)
      .digest();
  } while (BigInt("0x" + d.toString("hex")) === 0n || BigInt("0x" + d.toString("hex")) >= N);

  const ecdh = crypto.createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey(null, "uncompressed"); // 0x04 || X || Y
  const jwk = {
    kty: "EC",
    crv: "P-256",
    d: b64url(d),
    x: b64url(pub.subarray(1, 33)),
    y: b64url(pub.subarray(33, 65)),
  };
  const privateKey = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  const publicKey = crypto.createPublicKey(privateKey);
  return {
    privateKey,
    publicKeyB64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

module.exports = { testVoterKeyPair };
