const STATUS_LABELS = {
  pending: "Upcoming",
  active: "Active",
  completed: "Completed",
  cancelled: "Cancelled",
};

export function formatStatus(status) {
  return STATUS_LABELS[status] || status;
}

export function formatDate(dateString) {
  return new Date(dateString).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const isCount = (n) => typeof n === "number";

// null when the backend withheld the counts (not released or tally failed)
export function electionTotalVotes(election) {
  if (!election) return null;
  if (isCount(election.totalVotes)) return election.totalVotes;
  const candidates = election.candidates || [];
  if (!candidates.every((c) => isCount(c.votes_count))) return null;
  return candidates.reduce((sum, c) => sum + c.votes_count, 0);
}

export function sortCandidates(election) {
  if (!election || !election.candidates) return [];
  return [...election.candidates].sort(
    (a, b) => (b.votes_count || 0) - (a.votes_count || 0),
  );
}

// Number to show for a count, or "--" when it is not a number
export function displayCount(count) {
  return isCount(count) ? count : "--";
}

export function candidatePercent(candidate, total) {
  if (!total || !isCount(candidate.votes_count)) return 0;
  return Math.round((candidate.votes_count / total) * 100);
}

// Warning text when the backend's tally does not match its records, else null
export function integrityWarning(election) {
  if (election?.integrity?.consistent !== false) return null;
  return "Warning: these results failed the integrity check. The votes on the blockchain ledger do not match the election records, so treat these totals as unverified.";
}

// Ballot rule shared by the list, detail and vote pages: an active election
// only takes votes between its start and end date. Returns "open", "upcoming"
// or "closed" for an active election, null for any other status.
export function votingWindow(election, now = Date.now()) {
  if (!election || election.status !== "active") return null;
  if (now < new Date(election.start_date).getTime()) return "upcoming";
  if (now > new Date(election.end_date).getTime()) return "closed";
  return "open";
}

export function votingWindowLabel(election, now = Date.now()) {
  const window = votingWindow(election, now);
  if (window === "upcoming") return `Opens ${formatDate(election.start_date)}`;
  if (window === "closed") return "Voting closed";
  return null;
}

// Mixin: re-evaluates `now` so an open page notices the start or end date
export const nowTicker = {
  data() {
    return { now: Date.now() };
  },
  created() {
    this.nowTimer = setInterval(() => {
      this.now = Date.now();
    }, 15000);
  },
  beforeUnmount() {
    clearInterval(this.nowTimer);
  },
};
