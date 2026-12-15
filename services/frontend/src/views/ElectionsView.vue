<template>
  <div class="page">
    <h1 class="page-title">Available Elections</h1>

    <div v-if="loading" class="loading">
      <div class="spinner"></div>
      <p>Loading elections...</p>
    </div>

    <div v-else-if="error" class="alert alert-danger">
      {{ error }}
    </div>

    <div v-else-if="elections.length === 0" class="empty-state card glass">
      <PhArchive :size="48" color="var(--text-muted)" />
      <p>No elections are currently available.</p>
    </div>

    <div v-else class="elections-grid">
      <div
        v-for="election in elections"
        :key="election.id"
        class="election-card card glass"
      >
        <div class="election-header">
          <span class="badge" :class="'badge-' + election.status">
            <PhCheckCircle
              v-if="election.status === 'active'"
              :size="12"
              weight="fill"
            />
            <PhClock
              v-else-if="election.status === 'pending'"
              :size="12"
              weight="fill"
            />
            <PhChecks
              v-else-if="election.status === 'completed'"
              :size="12"
              weight="fill"
            />
            <PhXCircle v-else :size="12" weight="fill" />
            {{ formatStatus(election.status) }}
          </span>
        </div>
        <h2 class="election-title">{{ election.title }}</h2>
        <p class="election-description">{{ election.description }}</p>
        <div class="election-dates">
          <div class="date-item">
            <PhCalendarCheck :size="14" color="var(--text-muted)" />
            <span class="date-label">Start:</span>
            <span class="date-value">{{
              formatDate(election.start_date)
            }}</span>
          </div>
          <div class="date-item">
            <PhCalendarCheck :size="14" color="var(--text-muted)" />
            <span class="date-label">End:</span>
            <span class="date-value">{{ formatDate(election.end_date) }}</span>
          </div>
        </div>
        <div class="election-actions">
          <span
            v-if="isElectionVoted(election.id)"
            class="btn btn-ghost voted-badge"
          >
            <PhChecks :size="16" /> Already Voted
          </span>
          <router-link
            v-else-if="votingWindow(election, now) === 'open'"
            :to="`/elections/${election.id}/vote`"
            class="btn btn-primary"
          >
            <PhCheckSquare :size="16" /> Cast Your Vote
          </router-link>
          <span v-else class="btn btn-ghost" style="cursor: default">
            {{
              votingWindowLabel(election, now) || formatStatus(election.status)
            }}
          </span>
        </div>
      </div>
    </div>

    <div v-if="hasMoreElections && !loading && !error" class="load-more">
      <button
        class="btn btn-secondary"
        :disabled="loadingMore"
        @click="loadMore"
      >
        {{ loadingMore ? "Loading..." : "Load more" }}
      </button>
    </div>
  </div>
</template>

<script>
import { mapGetters } from "vuex";
import api from "@/services/api";
import {
  formatDate,
  formatStatus,
  votingWindow,
  votingWindowLabel,
  nowTicker,
} from "@/utils/electionFormat";
import {
  PhArchive,
  PhCheckCircle,
  PhClock,
  PhChecks,
  PhXCircle,
  PhCalendarCheck,
  PhCheckSquare,
} from "@phosphor-icons/vue";

export default {
  name: "ElectionsView",
  mixins: [nowTicker],
  components: {
    PhArchive,
    PhCheckCircle,
    PhClock,
    PhChecks,
    PhXCircle,
    PhCalendarCheck,
    PhCheckSquare,
  },
  computed: {
    ...mapGetters([
      "getElections",
      "hasMoreElections",
      "isAuthenticated",
      "isLoading",
      "getError",
    ]),
    // The backend already orders the list: active, pending, then the rest
    elections() {
      return this.getElections;
    },
    loading() {
      return this.isLoading;
    },
    error() {
      return this.getError;
    },
  },
  data() {
    return {
      voteStatusMap: {},
      refreshTimer: null,
      loadingMore: false,
    };
  },
  methods: {
    isElectionVoted(electionId) {
      return !!this.voteStatusMap[electionId];
    },
    formatDate,
    formatStatus,
    votingWindow,
    votingWindowLabel,
    async loadMore() {
      this.loadingMore = true;
      try {
        await this.$store.dispatch("loadMoreElections");
        await this.checkVoteStatuses();
      } catch {
        /* the store shows the error */
      } finally {
        this.loadingMore = false;
      }
    },
    async loadElections({ silent = false } = {}) {
      await this.$store.dispatch("fetchElections", { silent });
      await this.checkVoteStatuses();
    },
    async checkVoteStatuses() {
      if (!this.isAuthenticated) return;
      try {
        const { data } = await api.get("/elections/my-votes");
        const votedMap = {};
        for (const id of data.electionIds) votedMap[id] = true;
        this.voteStatusMap = votedMap;
      } catch {
        // Keep the last known statuses: an error must not turn "Already
        // Voted" back into "Cast Your Vote"
      }
    },
    startAutoRefresh() {
      this.stopAutoRefresh();
      this.refreshTimer = setInterval(() => {
        if (document.visibilityState === "visible") {
          this.loadElections({ silent: true }).catch(() => {});
        }
      }, 60000);
    },
    stopAutoRefresh() {
      if (this.refreshTimer) {
        clearInterval(this.refreshTimer);
        this.refreshTimer = null;
      }
    },
  },
  async created() {
    await this.loadElections();
    this.startAutoRefresh();
  },
  beforeUnmount() {
    this.stopAutoRefresh();
  },
};
</script>

<style scoped>
.page-title {
  text-align: center;
  font-size: 1.75rem;
  font-weight: 700;
  margin-bottom: var(--space-8);
}

.loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-12);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-12);
  text-align: center;
}

.elections-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: var(--space-6);
}

.election-card {
  padding: var(--space-6);
}

.election-header {
  margin-bottom: var(--space-3);
}

.election-title {
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: var(--space-2);
}

.election-description {
  color: var(--text-secondary);
  font-size: 0.9rem;
  line-height: 1.5;
  margin-bottom: var(--space-4);
}

.election-dates {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-5);
}

.date-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: 0.85rem;
}

.date-label {
  font-weight: 600;
  color: var(--text-secondary);
}

.date-value {
  color: var(--text-muted);
}

.election-actions {
  display: flex;
  justify-content: center;
}

.load-more {
  display: flex;
  justify-content: center;
  margin-top: var(--space-6);
}

.alert {
  padding: var(--space-4);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-6);
}

.alert-danger {
  background: color-mix(in srgb, var(--error) 10%, transparent);
  color: var(--error);
  border: 1px solid color-mix(in srgb, var(--error) 25%, transparent);
}

.voted-badge {
  color: var(--accent-secondary);
  cursor: default;
}

.voted-badge:hover {
  transform: none;
  box-shadow: none;
}
</style>
