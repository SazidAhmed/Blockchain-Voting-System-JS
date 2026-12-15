// TODO (ARCH-016): Migrate from Vuex to Pinia. Pinia is the official Vue 3 state management library.
// Vuex is in maintenance mode. Migration involves: replacing createStore with defineStore,
// replacing mutations with actions, and converting getters to computed properties.
import api from "@/services/api";
import keyManager from "@/services/keyManager";
import { createStore } from "vuex";

const ELECTIONS_PAGE = 20;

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
    electionsLimit: ELECTIONS_PAGE,
    electionsHasMore: false,
    currentElection: null,
    loading: false,
    error: null,
  },
  getters: {
    isAuthenticated: (state) => !!state.user,
    currentUser: (state) => state.user,
    getElections: (state) => state.elections,
    hasMoreElections: (state) => state.electionsHasMore,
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
    SET_ELECTIONS(state, { elections, limit }) {
      state.elections = elections;
      state.electionsLimit = limit;
      state.electionsHasMore = elections.length === limit;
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
      keyManager.clearKeys();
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
    // Keeps the number already loaded, so a background refresh does not
    // shrink the list; loadMoreElections grows it by one page
    async fetchElections({ commit, state }, options = {}) {
      const { silent = false, limit = state.electionsLimit } = options;
      if (!silent) {
        commit("SET_LOADING", true);
      }
      commit("CLEAR_ERROR");
      try {
        const response = await api.get("/elections", { params: { limit } });
        commit("SET_ELECTIONS", { elections: response.data, limit });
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

    loadMoreElections({ dispatch, state }) {
      return dispatch("fetchElections", {
        silent: true,
        limit: state.electionsLimit + ELECTIONS_PAGE,
      });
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

    // Errors are shown by the caller; the global error would replace the vote form
    async castVote(_, { electionId, voteData }) {
      const response = await api.post(
        `/elections/${electionId}/vote`,
        voteData,
      );
      return response.data;
    },
  },
});
