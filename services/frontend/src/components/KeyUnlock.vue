<template>
  <form class="key-unlock" @submit.prevent="unlock">
    <p class="key-unlock-text">
      <PhLock :size="16" weight="fill" />
      <span v-if="hasStoredKeys">
        Enter your password to unlock your voting keys on this device.
      </span>
      <span v-else>
        This device has no voting keys for your account. Please log in on the
        device you registered with.
      </span>
    </p>

    <div v-if="hasStoredKeys" class="key-unlock-row">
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
  </form>
</template>

<script>
import keyManager from "@/services/keyManager";
import { PhLock } from "@phosphor-icons/vue";

// Voting keys are stored in this browser encrypted with the account password,
// so they cannot be reloaded after a page refresh without asking for it.
export default {
  name: "KeyUnlock",
  components: { PhLock },
  props: {
    institutionId: { type: String, required: true },
    hasStoredKeys: { type: Boolean, required: true },
  },
  emits: ["unlocked"],
  data() {
    return { password: "", busy: false, error: null };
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
        this.error = "Could not unlock your keys. Check your password.";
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

.key-unlock-row {
  margin-top: var(--space-3);
}

.key-unlock-row {
  display: flex;
  gap: var(--space-3);
}

.key-unlock-row .form-input {
  flex: 1;
}

.key-unlock-error {
  margin-top: var(--space-3);
  color: var(--error);
}
</style>
