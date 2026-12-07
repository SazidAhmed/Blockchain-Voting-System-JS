/**
 * Key Management Service
 *
 * Handles the voter's signing key:
 * - generation during registration or when setting up a new device
 * - password-encrypted storage in this browser and loading after login
 * - building the signed vote package
 */

import cryptoService from "./crypto.js";

class KeyManager {
  constructor() {
    this.currentKeys = null;
  }

  /**
   * Initialize keys for a new user during registration
   *
   * @param {string} userId - User identifier
   * @param {string} password - User password (for key encryption)
   * @returns {Promise<Object>} Generated keypairs with exported public keys
   */
  async initializeUserKeys(userId, password) {
    try {
      console.log("Generating cryptographic keypairs...");

      const keypairs = await cryptoService.generateUserKeypairs();

      console.log("Keypairs generated successfully");

      // Export the public key for server registration
      const publicKeys = {
        signingPublicKey: await cryptoService.exportPublicKey(
          keypairs.signing.publicKey,
        ),
      };

      // Store keys locally (encrypted with password)
      await cryptoService.storeKeypairs(keypairs, password, userId);

      console.log("Keys stored securely");

      // Keep keys in memory for this session
      this.currentKeys = keypairs;

      return {
        keypairs,
        publicKeys,
      };
    } catch (error) {
      console.error("Failed to initialize user keys:", error);
      throw new Error("Key initialization failed: " + error.message);
    }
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
   * @returns {Promise<Object>} Vote package ready for submission
   */
  async generateVote(voteData, electionId, electionPublicKey, serverNullifier) {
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
