// TODO (ARCH-016): Migrate from Vuex to Pinia. Pinia is the official Vue 3 state management library.
// Vuex is in maintenance mode. Migration involves: replacing createStore with defineStore,
// replacing mutations with actions, and converting getters to computed properties.
import api from "@/services/api";
import keyManager from "@/services/keyManager";
import { createStore } from "vuex";

export default createStore({
  state: {
    user: (() => {
      try {
        return JSON.parse(localStorage.getItem("voter_user"));
      } catch {
        return null;
      }
    })(),
    elections: [],
    currentElection: null,
    loading: false,
    error: null,
  },
  getters: {
    isAuthenticated: (state) => !!state.user,
    currentUser: (state) => state.user,
    getElections: (state) => state.elections,
    getCurrentElection: (state) => state.currentElection,
    isLoading: (state) => state.loading,
    getError: (state) => state.error,
  },
  mutations: {
    SET_USER(state, user) {
      state.user = user;
      if (user) {
        localStorage.setItem("voter_user", JSON.stringify(user));
      } else {
        localStorage.removeItem("voter_user");
      }
    },
    CLEAR_AUTH(state) {
      state.user = null;
      localStorage.removeItem("voter_user");
    },
    SET_ELECTIONS(state, elections) {
      state.elections = elections;
    },
    SET_CURRENT_ELECTION(state, election) {
      state.currentElection = election;
    },
    SET_LOADING(state, status) {
      state.loading = status;
    },
    SET_ERROR(state, error) {
      state.error = error;
    },
    CLEAR_ERROR(state) {
      state.error = null;
    },
  },
  actions: {
    // Auth actions
    async register({ commit }, userData) {
      commit("SET_LOADING", true);
      commit("CLEAR_ERROR");
      try {
        const response = await api.post("/users/register", userData);
        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Registration failed. Please try again.",
        );
        throw error;
      } finally {
        commit("SET_LOADING", false);
      }
    },

    async login({ commit }, credentials) {
      commit("SET_LOADING", true);
      commit("CLEAR_ERROR");
      try {
        const response = await api.post("/users/login", {
          ...credentials,
          loginType: "voter",
        });
        commit("SET_USER", response.data.user);

        // Keys may be missing on this device; login still succeeds and the
        // vote page (KeyUnlock) handles it
        try {
          await keyManager.loadUserKeys(
            response.data.user.institutionId,
            credentials.password,
          );
        } catch (keyError) {
          console.warn("Voting keys not loaded:", keyError.message);
        }

        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Login failed. Please check your ID and password.",
        );
        throw error;
      } finally {
        commit("SET_LOADING", false);
      }
    },

    async fetchCurrentUser({ commit, state }) {
      if (!state.user) return;

      commit("SET_LOADING", true);
      try {
        const response = await api.get("/users/me");
        commit("SET_USER", response.data);
        return response.data;
      } catch (error) {
        commit("CLEAR_AUTH");
        commit(
          "SET_ERROR",
          error.displayMessage || "Session expired. Please login again.",
        );
      } finally {
        commit("SET_LOADING", false);
      }
    },

    async logout({ commit }) {
      // Revoke the session server-side (blacklists the JWT and clears the
      // httpOnly cookie); clearing local state alone left the cookie valid
      try {
        await api.post("/users/logout");
      } catch {
        // Already expired or offline: still clear local state
      }
      commit("CLEAR_AUTH");
      // Clear cryptographic keys from memory
      keyManager.clearKeys();
    },

    // Election actions
    async fetchElections({ commit }, options = {}) {
      const { silent = false } = options;
      if (!silent) {
        commit("SET_LOADING", true);
      }
      commit("CLEAR_ERROR");
      try {
        const response = await api.get("/elections");
        commit("SET_ELECTIONS", response.data);
        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Failed to fetch elections. Please try again.",
        );
        throw error;
      } finally {
        if (!silent) {
          commit("SET_LOADING", false);
        }
      }
    },

    async fetchElection({ commit }, electionId) {
      commit("SET_LOADING", true);
      commit("CLEAR_ERROR");
      try {
        const response = await api.get(`/elections/${electionId}`);
        commit("SET_CURRENT_ELECTION", response.data);
        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Failed to fetch election details. Please try again.",
        );
        throw error;
      } finally {
        commit("SET_LOADING", false);
      }
    },

    async createElection({ commit }, electionData) {
      commit("SET_LOADING", true);
      commit("CLEAR_ERROR");
      try {
        const response = await api.post("/elections", electionData);
        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Failed to create election. Please try again.",
        );
        throw error;
      } finally {
        commit("SET_LOADING", false);
      }
    },

    async registerForElection({ commit }, electionId) {
      commit("SET_LOADING", true);
      commit("CLEAR_ERROR");
      try {
        const response = await api.post(`/elections/${electionId}/register`);
        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Failed to register for election. Please try again.",
        );
        throw error;
      } finally {
        commit("SET_LOADING", false);
      }
    },

    async castVote({ commit }, { electionId, voteData }) {
      commit("SET_LOADING", true);
      commit("CLEAR_ERROR");
      try {
        const response = await api.post(
          `/elections/${electionId}/vote`,
          voteData,
        );
        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Failed to cast vote. Please try again.",
        );
        throw error;
      } finally {
        commit("SET_LOADING", false);
      }
    },

    async updateElectionStatus({ commit }, { electionId, status }) {
      commit("SET_LOADING", true);
      commit("CLEAR_ERROR");
      try {
        const response = await api.patch(`/elections/${electionId}/status`, {
          status,
        });
        return response.data;
      } catch (error) {
        commit(
          "SET_ERROR",
          error.displayMessage ||
            error.response?.data?.message ||
            "Failed to update election status. Please try again.",
        );
        throw error;
      } finally {
        commit("SET_LOADING", false);
      }
    },
  },
});
