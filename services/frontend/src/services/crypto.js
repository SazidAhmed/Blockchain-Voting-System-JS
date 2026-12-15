/**
 * Client-Side Cryptography Service
 *
 * Implements secure cryptographic operations using the Web Crypto API
 * for the blockchain voting system. This module handles:
 * - ECDSA P-256 keypair generation (the voter's signing key)
 * - Ballot encryption with the election's RSA-OAEP public key
 * - Digital signatures
 * - Key export/import and password-encrypted storage in IndexedDB
 */

class CryptoService {
  constructor() {
    this.crypto = window.crypto.subtle;
    this.encoder = new TextEncoder();
    this._idb = null;
  }

  // ===== IndexedDB key storage (H-05: never store keys in localStorage) =====
  idb() {
    if (this._idb) return this._idb;
    this._idb = new Promise((resolve, reject) => {
      const req = indexedDB.open("voting-keys", 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("keys");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this._idb;
  }

  async idbPut(key, value) {
    const db = await this.idb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("keys", "readwrite");
      tx.objectStore("keys").put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async idbGet(key) {
    const db = await this.idb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("keys", "readonly");
      const req = tx.objectStore("keys").get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Generate an ECDSA P-256 keypair for digital signatures
   * This is used for signing votes to ensure authenticity
   *
   * @returns {Promise<{publicKey: CryptoKey, privateKey: CryptoKey}>}
   */
  async generateSigningKeypair() {
    try {
      const keypair = await this.crypto.generateKey(
        {
          name: "ECDSA",
          namedCurve: "P-256",
        },
        true, // extractable
        ["sign", "verify"],
      );

      return keypair;
    } catch (error) {
      console.error("Failed to generate signing keypair:", error);
      throw new Error("Keypair generation failed");
    }
  }

  /**
   * Generate the keys a voter needs: one signing keypair.
   *
   * @returns {Promise<{signing: Object}>}
   */
  async generateUserKeypairs() {
    return { signing: await this.generateSigningKeypair() };
  }

  /**
   * Export a public key to base64 format for transmission
   *
   * @param {CryptoKey} key - The public key to export
   * @returns {Promise<string>} Base64-encoded public key
   */
  async exportPublicKey(key) {
    try {
      const exported = await this.crypto.exportKey("spki", key);
      const exportedAsBase64 = this.arrayBufferToBase64(exported);
      return exportedAsBase64;
    } catch (error) {
      console.error("Failed to export public key:", error);
      throw new Error("Public key export failed");
    }
  }

  /**
   * Export a private key to base64 format (encrypted storage)
   * WARNING: Handle private keys with extreme care
   *
   * @param {CryptoKey} key - The private key to export
   * @returns {Promise<string>} Base64-encoded private key
   */
  async exportPrivateKey(key) {
    try {
      const exported = await this.crypto.exportKey("pkcs8", key);
      const exportedAsBase64 = this.arrayBufferToBase64(exported);
      return exportedAsBase64;
    } catch (error) {
      console.error("Failed to export private key:", error);
      throw new Error("Private key export failed");
    }
  }

  /**
   * Import a public key from base64 format
   *
   * @param {string} keyData - Base64-encoded public key
   * @param {string} algorithm - 'ECDSA' or 'RSA-OAEP'
   * @param {Array<string>} keyUsages - Key usage array
   * @returns {Promise<CryptoKey>}
   */
  async importPublicKey(keyData, algorithm = "ECDSA", keyUsages = ["verify"]) {
    try {
      let binaryKey;
      if (keyData.startsWith("-----BEGIN")) {
        const b64 = keyData
          .replace(/-----BEGIN [^-]+-----/g, "")
          .replace(/-----END [^-]+-----/g, "")
          .replace(/\s+/g, "");
        binaryKey = this.base64ToArrayBuffer(b64);
      } else {
        binaryKey = this.base64ToArrayBuffer(keyData);
      }

      const algorithmParams =
        algorithm === "ECDSA"
          ? { name: "ECDSA", namedCurve: "P-256" }
          : { name: "RSA-OAEP", hash: "SHA-256" };

      const key = await this.crypto.importKey(
        "spki",
        binaryKey,
        algorithmParams,
        true,
        keyUsages,
      );

      return key;
    } catch (error) {
      console.error("Failed to import public key:", error);
      throw new Error("Public key import failed");
    }
  }

  /**
   * Import a private key from base64 format
   *
   * @param {string} keyData - Base64-encoded private key
   * @param {string} algorithm - 'ECDSA' or 'RSA-OAEP'
   * @param {Array<string>} keyUsages - Key usage array
   * @returns {Promise<CryptoKey>}
   */
  async importPrivateKey(keyData, algorithm = "ECDSA", keyUsages = ["sign"]) {
    try {
      const binaryKey = this.base64ToArrayBuffer(keyData);

      const algorithmParams =
        algorithm === "ECDSA"
          ? { name: "ECDSA", namedCurve: "P-256" }
          : { name: "RSA-OAEP", hash: "SHA-256" };

      const key = await this.crypto.importKey(
        "pkcs8",
        binaryKey,
        algorithmParams,
        true,
        keyUsages,
      );

      return key;
    } catch (error) {
      console.error("Failed to import private key:", error);
      throw new Error("Private key import failed");
    }
  }

  /**
   * Encrypt ballot data using the election's public key
   *
   * @param {Object} ballotData - The ballot data to encrypt
   * @param {CryptoKey|string} electionPublicKey - Election's RSA public key
   * @returns {Promise<string>} Base64-encoded encrypted ballot
   */
  async encryptBallot(ballotData, electionPublicKey) {
    try {
      // If the key is a string, import it first
      if (typeof electionPublicKey === "string") {
        electionPublicKey = await this.importPublicKey(
          electionPublicKey,
          "RSA-OAEP",
          ["encrypt"],
        );
      }

      // Convert ballot data to JSON string
      const ballotJson = JSON.stringify(ballotData);
      const ballotBytes = this.encoder.encode(ballotJson);

      // Encrypt using RSA-OAEP
      const encrypted = await this.crypto.encrypt(
        {
          name: "RSA-OAEP",
        },
        electionPublicKey,
        ballotBytes,
      );

      return this.arrayBufferToBase64(encrypted);
    } catch (error) {
      console.error("Failed to encrypt ballot:", error);
      throw new Error("Ballot encryption failed");
    }
  }

  /**
   * Sign data using a private key
   *
   * @param {string|Object} data - Data to sign
   * @param {CryptoKey|string} privateKey - Private signing key
   * @returns {Promise<string>} Base64-encoded signature
   */
  async signData(data, privateKey) {
    try {
      // If the key is a string, import it first
      if (typeof privateKey === "string") {
        privateKey = await this.importPrivateKey(privateKey, "ECDSA", ["sign"]);
      }

      // Convert data to bytes (canonical JSON: sorted keys for deterministic signing)
      const dataString =
        typeof data === "string" ? data : this.canonicalStringify(data);
      const dataBytes = this.encoder.encode(dataString);

      // Sign using ECDSA
      const signature = await this.crypto.sign(
        {
          name: "ECDSA",
          hash: { name: "SHA-256" },
        },
        privateKey,
        dataBytes,
      );

      return this.arrayBufferToBase64(signature);
    } catch (error) {
      console.error("Failed to sign data:", error);
      throw new Error("Data signing failed");
    }
  }

  /**
   * Store keypair in IndexedDB (encrypted with password)
   *
   * @param {Object} keypairs - User keypairs
   * @param {string} password - User password for encryption
   * @param {string} userId - User identifier
   */
  async storeKeypairs(keypairs, password, userId) {
    try {
      if (!password) {
        throw new Error("Password required to encrypt keys for storage");
      }

      const encoded = new TextEncoder();
      const keyMaterial = await crypto.subtle.importKey(
        "raw",
        encoded.encode(password),
        "PBKDF2",
        false,
        ["deriveKey"],
      );

      // Random salt per encryption (H-05: never derive salt from known values)
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const aesKey = await crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          salt,
          iterations: 100000,
          hash: "SHA-256",
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );

      const exported = {
        signing: {
          publicKey: await this.exportPublicKey(keypairs.signing.publicKey),
          privateKey: await this.exportPrivateKey(keypairs.signing.privateKey),
        },
      };

      const iv = crypto.getRandomValues(new Uint8Array(12));
      const payload = encoded.encode(JSON.stringify(exported));
      const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        aesKey,
        payload,
      );
      const combined = new Uint8Array(
        salt.length + iv.length + encrypted.byteLength,
      );
      combined.set(salt, 0);
      combined.set(iv, salt.length);
      combined.set(new Uint8Array(encrypted), salt.length + iv.length);

      await this.idbPut(
        `voting_keys_${userId}`,
        btoa(String.fromCharCode(...combined)),
      );

      return true;
    } catch (error) {
      console.error("Failed to store keypairs:", error);
      throw new Error("Keypair storage failed");
    }
  }

  /**
   * Retrieve keypair from IndexedDB
   *
   * @param {string} userId - User identifier
   * @returns {Promise<Object>} Keypairs object
   */
  async retrieveKeypairs(userId, password) {
    try {
      const keyData = await this.idbGet(`voting_keys_${userId}`);
      if (!keyData) {
        throw new Error("No keys found for user");
      }

      if (!password) {
        throw new Error("Password required to decrypt keys");
      }

      const encoded = new TextEncoder();
      const keyMaterial = await crypto.subtle.importKey(
        "raw",
        encoded.encode(password),
        "PBKDF2",
        false,
        ["deriveKey"],
      );

      const binary = atob(keyData);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }

      // Salt (16 bytes) + IV (12 bytes) + ciphertext
      const salt = bytes.slice(0, 16);
      const aesKey = await crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          salt,
          iterations: 100000,
          hash: "SHA-256",
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );

      const iv = bytes.slice(16, 28);
      const encrypted = bytes.slice(28);
      const decrypted = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv },
        aesKey,
        encrypted,
      );
      const exported = JSON.parse(new TextDecoder().decode(decrypted));

      // Re-import keys. Blobs stored by older versions also hold an unused
      // "encryption" keypair; it is ignored.
      const keypairs = {
        signing: {
          publicKey: await this.importPublicKey(
            exported.signing.publicKey,
            "ECDSA",
            ["verify"],
          ),
          privateKey: await this.importPrivateKey(
            exported.signing.privateKey,
            "ECDSA",
            ["sign"],
          ),
        },
      };

      return keypairs;
    } catch (error) {
      console.error("Failed to retrieve keypairs:", error);
      throw new Error("Keypair retrieval failed");
    }
  }

  /**
   * Create a vote package with encryption and signature
   *
   * @param {Object} voteData - The vote data (candidateId, etc.)
   * @param {string} electionId - Election identifier
   * @param {Object} voterKeys - Voter's keypairs
   * @param {CryptoKey|string} electionPublicKey - Election's public encryption key
   * @param {string} serverNullifier - Nullifier issued by the backend for this voter/election
   * @param {number} serverTime - Server time (ms) from the same response; the package is timestamped
   *   with it, never with the device clock, which may be wrong
   * @returns {Promise<Object>} Complete vote package
   */
  async createVotePackage(
    voteData,
    electionId,
    voterKeys,
    electionPublicKey,
    serverNullifier,
    serverTime,
  ) {
    try {
      // 1. Nullifier is derived by the server (GET /elections/:id/nullifier);
      //    the backend rejects any other value
      if (!/^[0-9a-f]{64}$/.test(serverNullifier || "")) {
        throw new Error("Missing or invalid nullifier from server");
      }
      const nullifier = serverNullifier;
      if (!Number.isSafeInteger(serverTime)) {
        throw new Error("Missing server time");
      }

      // 2. Create ballot data
      const ballot = {
        candidateId: voteData.candidateId,
        timestamp: serverTime,
        electionId: electionId,
      };

      // 3. Encrypt ballot (or send as JSON if no valid election key)
      let encryptedBallot;
      if (electionPublicKey && this.isValidPublicKey(electionPublicKey)) {
        console.log("Encrypting ballot with election public key...");
        encryptedBallot = await this.encryptBallot(ballot, electionPublicKey);
      } else {
        throw new Error(
          "No valid election public key available — cannot encrypt ballot",
        );
      }

      // 4. Create vote package
      const votePackage = {
        encryptedBallot,
        nullifier,
        electionId,
        timestamp: ballot.timestamp,
      };

      // 5. Sign the vote package
      const signature = await this.signData(
        votePackage,
        voterKeys.signing.privateKey,
      );

      // 6. Get public key for verification
      const publicKey = await this.exportPublicKey(voterKeys.signing.publicKey);

      return {
        ...votePackage,
        signature,
        publicKey,
      };
    } catch (error) {
      console.error("Failed to create vote package:", error);
      throw new Error("Vote package creation failed");
    }
  }

  // Check if a string looks like a valid Base64-encoded public key
  isValidPublicKey(key) {
    if (!key || typeof key !== "string") return false;
    if (key.startsWith("-----BEGIN PUBLIC KEY-----")) return true;
    // Valid RSA/EC public keys in raw Base64 start with 'eyJ' (Base64 of '{"')
    return key.startsWith("eyJ") || key.length > 200;
  }

  // Canonical JSON serialization: keys sorted for deterministic output
  canonicalStringify(obj) {
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      return JSON.stringify(obj);
    }
    const sorted = {};
    Object.keys(obj)
      .sort()
      .forEach((key) => {
        sorted[key] = obj[key];
      });
    return JSON.stringify(sorted);
  }

  // ===== Utility Functions =====

  arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  base64ToArrayBuffer(base64) {
    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }

}

// Export singleton instance
export default new CryptoService();
