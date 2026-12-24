<template>
  <!-- Unlock: keys are on this device, only the password is needed -->
  <form v-if="mode === 'unlock'" class="key-unlock" @submit.prevent="unlock">
    <p class="key-unlock-text">
      <PhLock :size="16" weight="fill" />
      <span>Enter your password to unlock your voting keys on this device.</span>
    </p>

    <div class="key-unlock-row">
      <input
        v-model="password"
        type="password"
        class="form-input"
        autocomplete="current-password"
        placeholder="Password"
        aria-label="Password"
        :disabled="busy"
      />
      <button
        type="submit"
        class="btn btn-primary"
        :disabled="busy || !password"
      >
        {{ busy ? "Unlocking..." : "Unlock" }}
      </button>
    </div>

    <p v-if="error" class="key-unlock-error" role="alert">{{ error }}</p>
    <button type="button" class="key-unlock-link" @click="mode = 'setup'">
      Keys not working? Set up this device again
    </button>
  </form>

  <!-- Setup: no usable keys here, so create new ones and register them -->
  <form v-else class="key-unlock" @submit.prevent="setupDevice">
    <p class="key-unlock-text">
      <PhLock :size="16" weight="fill" />
      <span>
        This device has no voting keys for your account. To vote from here,
        confirm it is you with a code sent to your institutional email.
      </span>
    </p>

    <div v-if="!codeSent" class="key-unlock-row">
      <button
        type="button"
        class="btn btn-primary"
        :disabled="busy"
        @click="sendCode"
      >
        {{ busy ? "Sending..." : "Send code to my email" }}
      </button>
    </div>

    <template v-else>
      <p class="key-unlock-note">Code sent to {{ maskedEmail }}.</p>
      <div class="key-unlock-row">
        <input
          v-model="code"
          type="text"
          inputmode="numeric"
          maxlength="8"
          class="form-input"
          autocomplete="one-time-code"
          placeholder="8-digit code"
          aria-label="Verification code"
          :disabled="busy"
        />
        <input
          v-model="password"
          type="password"
          class="form-input"
          autocomplete="current-password"
          placeholder="Password"
          aria-label="Password"
          :disabled="busy"
        />
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="busy || !password || code.length !== 8"
        >
          {{ busy ? "Setting up..." : "Set up this device" }}
        </button>
      </div>
    </template>

    <p v-if="error" class="key-unlock-error" role="alert">{{ error }}</p>
  </form>
</template>

<script>
import api, { getErrorMessage } from "@/services/api";
import cryptoService from "@/services/crypto";
import keyManager from "@/services/keyManager";
import { PhLock } from "@phosphor-icons/vue";

// Voting keys live in this browser, encrypted with the account password.
// - After a page refresh they must be unlocked with the password again.
// - On a new device (or after browser storage was cleared) there are none, so
//   a new signing key is created and registered with the backend, which
//   requires the password and an emailed code.
export default {
  name: "KeyUnlock",
  components: { PhLock },
  props: {
    institutionId: { type: String, required: true },
    hasStoredKeys: { type: Boolean, required: true },
  },
  emits: ["unlocked"],
  data() {
    return {
      mode: this.hasStoredKeys ? "unlock" : "setup",
      password: "",
      code: "",
      codeSent: false,
      maskedEmail: "",
      busy: false,
      error: null,
    };
  },
  watch: {
    // The parent finds out whether keys exist after an async storage check
    hasStoredKeys(value) {
      this.mode = value ? "unlock" : "setup";
    },
  },
  methods: {
    async unlock() {
      this.busy = true;
      this.error = null;
      try {
        await keyManager.loadUserKeys(this.institutionId, this.password);
        this.password = "";
        this.$emit("unlocked");
      } catch {
        this.error =
          "Could not unlock your keys. Check your password. If you reset your password, set up this device again.";
      } finally {
        this.busy = false;
      }
    },
    async sendCode() {
      this.busy = true;
      this.error = null;
      try {
        const { data } = await api.post("/users/me/signing-key/code");
        this.maskedEmail = data.maskedEmail;
        this.codeSent = true;
      } catch (error) {
        this.error = getErrorMessage(error, "Could not send the code.");
      } finally {
        this.busy = false;
      }
    },
    async setupDevice() {
      this.busy = true;
      this.error = null;
      try {
        const keypairs = await cryptoService.generateUserKeypairs();
        const publicKey = await cryptoService.exportPublicKey(
          keypairs.signing.publicKey,
        );
        // Register first: keys are stored locally only once the server
        // accepted them, so a failed attempt leaves nothing mismatched behind
        await api.put("/users/me/signing-key", {
          password: this.password,
          code: this.code,
          publicKey,
        });
        await keyManager.adoptKeys(keypairs, this.institutionId, this.password);
        this.password = "";
        this.code = "";
        this.$emit("unlocked");
      } catch (error) {
        this.error = getErrorMessage(error, "Could not set up this device.");
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<style scoped>
.key-unlock {
  padding: var(--space-4);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--warning) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--warning) 25%, transparent);
  font-size: 0.9rem;
  text-align: left;
}

.key-unlock-text {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  color: var(--warning);
}

.key-unlock-note {
  margin-top: var(--space-3);
}

.key-unlock-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-top: var(--space-3);
}

.key-unlock-row .form-input {
  flex: 1;
  min-width: 140px;
}

.key-unlock-error {
  margin-top: var(--space-3);
  color: var(--error);
}

.key-unlock-link {
  margin-top: var(--space-3);
  padding: 0;
  border: none;
  background: none;
  color: var(--accent);
  font-size: 0.85rem;
  cursor: pointer;
  text-decoration: underline;
}
</style>
