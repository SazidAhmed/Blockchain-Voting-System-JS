/**
 * Key Management Service
 *
 * Handles the voter's signing key:
 * - storing freshly generated keys after registration or device setup
 * - password-encrypted storage in this browser and loading after login
 * - building the signed vote package
 */

import cryptoService from "./crypto.js";

class KeyManager {
  constructor() {
    this.currentKeys = null;
  }

  /**
   * Load existing keys for a user (during login)
   *
   * @param {string} userId - User identifier
   * @param {string} password - User password (for key decryption)
   * @returns {Promise<Object>} Loaded keypairs
   */
  async loadUserKeys(userId, password) {
    try {
      console.log("Loading user keys...");

      const keypairs = await cryptoService.retrieveKeypairs(
        (userId || "").toUpperCase(),
        password,
      );

      // Keep keys in memory for this session
      this.currentKeys = keypairs;

      console.log("Keys loaded successfully");

      return keypairs;
    } catch (error) {
      console.error("Failed to load user keys:", error);
      throw new Error("Key loading failed: " + error.message);
    }
  }

  /**
   * Store freshly generated keypairs on this device and make them current.
   * Called only after the server has accepted the new signing key.
   */
  async adoptKeys(keypairs, userId, password) {
    await cryptoService.storeKeypairs(
      keypairs,
      password,
      (userId || "").toUpperCase(),
    );
    this.currentKeys = keypairs;
  }

  /**
   * Get current session keys
   *
   * @returns {Object|null} Current keypairs or null if not loaded
   */
  getCurrentKeys() {
    return this.currentKeys;
  }

  /**
   * Clear keys from memory (during logout)
   */
  clearKeys() {
    this.currentKeys = null;
    console.log("Keys cleared from memory");
  }

  /**
   * Check if keys exist for a user (IndexedDB, async)
   *
   * @param {string} userId - User identifier
   * @returns {Promise<boolean>} True if keys exist
   */
  async hasStoredKeys(userId) {
    const keyData = await cryptoService.idbGet(
      `voting_keys_${(userId || "").toUpperCase()}`,
    );
    return keyData !== undefined && keyData !== null;
  }

  /**
   * Generate a vote with current keys
   *
   * @param {Object} voteData - Vote data
   * @param {string} electionId - Election ID
   * @param {string} electionPublicKey - Election's encryption public key
   * @param {string} serverNullifier - Nullifier issued by the backend
   * @param {number} serverTime - Server time (ms) issued with the nullifier
   * @returns {Promise<Object>} Vote package ready for submission
   */
  async generateVote(
    voteData,
    electionId,
    electionPublicKey,
    serverNullifier,
    serverTime,
  ) {
    try {
      if (!this.currentKeys) {
        throw new Error("No keys loaded. Please login first.");
      }

      console.log("Creating encrypted vote package...");

      const votePackage = await cryptoService.createVotePackage(
        voteData,
        electionId,
        this.currentKeys,
        electionPublicKey,
        serverNullifier,
        serverTime,
      );

      console.log("Vote package created successfully");

      return votePackage;
    } catch (error) {
      console.error("Failed to generate vote:", error);
      throw new Error("Vote generation failed: " + error.message);
    }
  }

}

// Export singleton instance
export default new KeyManager();
