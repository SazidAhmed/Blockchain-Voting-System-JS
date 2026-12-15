<template>
  <div class="page-centered">
    <div class="login-card glass">
      <div class="login-header">
        <PhShieldCheck :size="36" weight="fill" color="var(--accent)" />
        <h1>CryptoPoll</h1>
        <p class="login-subtitle">Reset your password</p>
      </div>

      <div v-if="error" class="alert alert-danger">{{ error }}</div>

      <!-- Done -->
      <div v-if="done">
        <div class="alert alert-success">
          <PhChecks :size="16" weight="fill" /> Your password was changed.
        </div>
        <p class="hint">
          Your voting key in this browser is locked with the old password. After
          you log in, open the vote page and choose "Set up this device again":
          you confirm it with a code sent to your email before you can vote.
        </p>
        <router-link to="/login" class="btn btn-primary btn-block mt-8">
          Go to login
        </router-link>
      </div>

      <!-- Step 1: ask for a code -->
      <form v-else-if="step === 1" @submit.prevent="requestCode">
        <div class="form-group">
          <label class="form-label" for="studentId">Student / Staff ID</label>
          <div class="input-with-icon">
            <PhUser :size="18" class="input-icon" />
            <input
              type="text"
              id="studentId"
              v-model="studentId"
              required
              class="form-input"
              placeholder="e.g. CRYPTO2025"
            />
          </div>
          <p class="hint">
            We send an 8-digit code to the email address of your account.
          </p>
        </div>

        <button
          type="submit"
          class="btn btn-primary btn-block"
          :disabled="busy || !studentId.trim()"
        >
          <PhSpinner v-if="busy" :size="18" class="spinning" />
          <PhEnvelope v-else :size="18" />
          {{ busy ? "Sending..." : "Send reset code" }}
        </button>
      </form>

      <!-- Step 2: code and new password -->
      <form v-else @submit.prevent="resetPassword">
        <div class="alert alert-info">{{ notice }}</div>

        <div class="form-group">
          <label class="form-label" for="code">Verification code</label>
          <input
            type="text"
            id="code"
            v-model="code"
            class="form-input"
            placeholder="8-digit code"
            maxlength="8"
            autocomplete="one-time-code"
            inputmode="numeric"
          />
        </div>

        <div class="form-group">
          <label class="form-label" for="newPassword">New password</label>
          <div class="input-with-icon">
            <PhLock :size="18" class="input-icon" />
            <input
              type="password"
              id="newPassword"
              v-model="newPassword"
              required
              class="form-input"
              autocomplete="new-password"
            />
          </div>
          <p v-if="newPassword && !passwordValid" class="field-error">
            {{ PASSWORD_RULE }}
          </p>
          <p v-else class="hint">{{ PASSWORD_RULE }}</p>
        </div>

        <div class="form-group">
          <label class="form-label" for="confirmPassword"
            >Confirm password</label
          >
          <div class="input-with-icon">
            <PhLockKey :size="18" class="input-icon" />
            <input
              type="password"
              id="confirmPassword"
              v-model="confirmPassword"
              required
              class="form-input"
              autocomplete="new-password"
            />
          </div>
          <p
            v-if="confirmPassword && newPassword !== confirmPassword"
            class="field-error"
          >
            Passwords do not match
          </p>
        </div>

        <button
          type="submit"
          class="btn btn-primary btn-block"
          :disabled="busy || !formValid"
        >
          <PhSpinner v-if="busy" :size="18" class="spinning" />
          {{ busy ? "Saving..." : "Change password" }}
        </button>
        <button
          type="button"
          class="btn-link mt-8"
          :disabled="busy"
          @click="step = 1"
        >
          Send a new code
        </button>
      </form>

      <div class="login-footer">
        <router-link to="/login">Back to login</router-link>
      </div>
    </div>
  </div>
</template>

<script>
import api, { getErrorMessage } from "@/services/api";
import {
  PhShieldCheck,
  PhUser,
  PhLock,
  PhLockKey,
  PhEnvelope,
  PhChecks,
  PhSpinner,
} from "@phosphor-icons/vue";

const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;
const PASSWORD_RULE =
  "At least 8 characters with an uppercase letter, a lowercase letter and a number.";

export default {
  name: "ResetPasswordView",
  components: {
    PhShieldCheck,
    PhUser,
    PhLock,
    PhLockKey,
    PhEnvelope,
    PhChecks,
    PhSpinner,
  },
  data() {
    return {
      PASSWORD_RULE,
      step: 1,
      studentId: "",
      code: "",
      newPassword: "",
      confirmPassword: "",
      notice: "",
      error: "",
      busy: false,
      done: false,
    };
  },
  computed: {
    passwordValid() {
      return (
        PASSWORD_PATTERN.test(this.newPassword) && this.newPassword.length >= 8
      );
    },
    formValid() {
      return (
        /^\d{8}$/.test(this.code) &&
        this.passwordValid &&
        this.newPassword === this.confirmPassword
      );
    },
  },
  methods: {
    async requestCode() {
      this.busy = true;
      this.error = "";
      try {
        const { data } = await api.post("/users/password-reset/code", {
          institutionId: this.studentId.trim().toUpperCase(),
        });
        this.notice = data.message;
        this.step = 2;
      } catch (err) {
        this.error = getErrorMessage(err, "Could not send the code.");
      } finally {
        this.busy = false;
      }
    },
    async resetPassword() {
      this.busy = true;
      this.error = "";
      try {
        await api.post("/users/password-reset", {
          institutionId: this.studentId.trim().toUpperCase(),
          code: this.code,
          newPassword: this.newPassword,
        });
        this.newPassword = "";
        this.confirmPassword = "";
        this.done = true;
      } catch (err) {
        this.error = getErrorMessage(err, "Could not reset the password.");
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<style scoped>
.login-card {
  width: 100%;
  max-width: 400px;
  padding: 40px 32px 32px;
  border-radius: var(--radius-xl);
}

.login-header {
  text-align: center;
  margin-bottom: 32px;
}

.login-header h1 {
  font-size: 1.5rem;
  font-weight: 700;
  margin-top: 12px;
  background: var(--accent-gradient);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}

.login-subtitle {
  font-size: 0.9rem;
  color: var(--text-secondary);
  margin-top: 4px;
}

.input-with-icon {
  position: relative;
}

.input-with-icon .input-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-muted);
  pointer-events: none;
}

.input-with-icon .form-input {
  padding-left: 40px;
}

.btn-block {
  width: 100%;
  margin-top: 8px;
}

.hint {
  margin-top: 6px;
  font-size: 0.82rem;
  color: var(--text-muted);
}

.field-error {
  color: var(--error);
  font-size: 0.82rem;
  margin-top: 4px;
}

.btn-link {
  background: none;
  border: none;
  color: var(--accent);
  cursor: pointer;
  font-size: 0.9rem;
  padding: 0;
  text-decoration: underline;
  font-family: var(--font-sans);
}

.btn-link:disabled {
  color: var(--text-muted);
  cursor: not-allowed;
  text-decoration: none;
}

.mt-8 {
  margin-top: 8px;
}

.spinning {
  animation: spin 0.7s linear infinite;
}

.alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  margin-bottom: 20px;
  border-radius: var(--radius-md);
  font-size: 0.9rem;
}

.alert-danger {
  background: color-mix(in srgb, var(--error) 10%, transparent);
  color: var(--error);
  border: 1px solid color-mix(in srgb, var(--error) 25%, transparent);
}

.alert-success {
  background: color-mix(in srgb, var(--success) 15%, transparent);
  color: var(--success);
  border: 1px solid color-mix(in srgb, var(--success) 30%, transparent);
}

.alert-info {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--accent) 25%, transparent);
}

.login-footer {
  text-align: center;
  margin-top: 24px;
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.login-footer a {
  font-weight: 600;
}
</style>
