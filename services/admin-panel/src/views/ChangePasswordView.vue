<template>
  <div>
    <AdminNavBar />
    <div class="page-centered">
      <div class="login-card glass">
        <div class="login-header">
          <PhKey :size="36" weight="fill" color="var(--accent)" />
          <h1>Change password</h1>
          <p class="login-subtitle">You will be signed out afterwards</p>
        </div>

        <div v-if="error" class="alert alert-danger">
          <PhWarning :size="16" weight="fill" />
          <span>{{ error }}</span>
        </div>

        <form @submit.prevent="handleSubmit">
          <div class="form-group">
            <label class="form-label" for="currentPassword">Current password</label>
            <input
              v-model="currentPassword"
              type="password"
              id="currentPassword"
              class="form-input"
              autocomplete="current-password"
              required
            />
          </div>

          <div class="form-group">
            <label class="form-label" for="newPassword">New password</label>
            <input
              v-model="newPassword"
              type="password"
              id="newPassword"
              class="form-input"
              autocomplete="new-password"
              required
            />
            <p class="hint">{{ PASSWORD_RULE }}</p>
          </div>

          <div class="form-group">
            <label class="form-label" for="confirmPassword">Confirm new password</label>
            <input
              v-model="confirmPassword"
              type="password"
              id="confirmPassword"
              class="form-input"
              autocomplete="new-password"
              required
            />
          </div>

          <button type="submit" class="btn btn-primary btn-block" :disabled="loading || !formValid">
            <PhSpinner v-if="loading" :size="18" class="spinning" />
            {{ loading ? "Saving..." : "Change password" }}
          </button>
          <router-link to="/dashboard" class="back-link">Back to dashboard</router-link>
        </form>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from "vue";
import { useRouter } from "vue-router";
import { PhKey, PhSpinner, PhWarning } from "@phosphor-icons/vue";
import AdminNavBar from "../components/AdminNavBar.vue";
import api from "../services/api";
import { useAuthStore } from "../store/auth";

const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;
const PASSWORD_RULE =
  "At least 8 characters with an uppercase letter, a lowercase letter and a number.";

const router = useRouter();
const authStore = useAuthStore();

const currentPassword = ref("");
const newPassword = ref("");
const confirmPassword = ref("");
const loading = ref(false);
const error = ref("");

const formValid = computed(
  () =>
    newPassword.value.length >= 8 &&
    PASSWORD_PATTERN.test(newPassword.value) &&
    newPassword.value === confirmPassword.value,
);

async function handleSubmit() {
  loading.value = true;
  error.value = "";
  try {
    await api.post("/users/change-password", {
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    });
    // The server ended every session, this one included
    await authStore.logout();
    router.push("/login");
  } catch (err) {
    error.value =
      err.displayMessage || "Could not change the password. Please try again.";
  } finally {
    loading.value = false;
  }
}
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
}

.login-subtitle {
  font-size: 0.9rem;
  color: var(--text-secondary);
  margin-top: 4px;
}

.hint {
  margin-top: 6px;
  font-size: 0.8rem;
  color: var(--text-muted);
}

.btn-block {
  width: 100%;
  margin-top: 8px;
}

.back-link {
  display: block;
  margin-top: 16px;
  text-align: center;
  font-size: 0.85rem;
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
  border: 1px solid transparent;
}

.alert-danger {
  background: color-mix(in srgb, var(--error) 10%, transparent);
  color: var(--error);
  border-color: color-mix(in srgb, var(--error) 25%, transparent);
}
</style>
