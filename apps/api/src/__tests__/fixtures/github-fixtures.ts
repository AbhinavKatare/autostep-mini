import type {
  GitHubCommitItem,
  GitHubIssueItem,
  GitHubPullRequestItem,
  GitHubReviewCommentItem
} from "../../connectors/github.js";

export const FIXTURE_REPO = "acme/ops-automation";
export const FIXTURE_SECOND_REPO = "acme/billing-sync";

export const ISSUES_PAGE_1: readonly GitHubIssueItem[] = [
  {
    id: 1001,
    number: 101,
    title: "CSV export breaks on quoted commas",
    body: "Regional ops exports drop columns whenever customer notes contain commas.",
    state: "closed",
    html_url: "https://github.com/acme/ops-automation/issues/101",
    created_at: "2026-10-01T09:00:00Z",
    updated_at: "2026-10-01T15:00:00Z",
    closed_at: "2026-10-01T15:00:00Z",
    user: { login: "maya-patel" },
    labels: [{ name: "bug" }, { name: "data-pipeline" }]
  },
  {
    id: 1002,
    number: 102,
    title: "Automate weekly Salesforce digest",
    body: "Pull request item returned inside GitHub /issues endpoint; must be excluded here.",
    state: "open",
    html_url: "https://github.com/acme/ops-automation/pull/102",
    created_at: "2026-10-02T10:00:00Z",
    updated_at: "2026-10-02T12:00:00Z",
    closed_at: null,
    user: { login: "liam-oconnor" },
    labels: [{ name: "automation" }],
    pull_request: {
      url: "https://api.github.com/repos/acme/ops-automation/pulls/102"
    }
  }
];

export const ISSUES_PAGE_2: readonly GitHubIssueItem[] = [
  {
    id: 1003,
    number: 99,
    title: "Rotate staging webhook secret",
    body: "Need manual secret rotation checklist before release.",
    state: "open",
    html_url: "https://github.com/acme/ops-automation/issues/99",
    created_at: "2026-10-01T08:00:00Z",
    updated_at: "2026-10-01T08:30:00Z",
    closed_at: null,
    user: { login: "priya-nair" },
    labels: ["security"]
  }
];

export const PULL_REQUESTS_PAGE_1: readonly GitHubPullRequestItem[] = [
  {
    id: 2001,
    number: 102,
    title: "Automate weekly Salesforce digest",
    body: "Adds scheduled CRM reconciliation workflow and Slack summary.",
    state: "closed",
    html_url: "https://github.com/acme/ops-automation/pull/102",
    created_at: "2026-10-02T09:00:00Z",
    updated_at: "2026-10-02T17:00:00Z",
    closed_at: "2026-10-02T17:00:00Z",
    merged_at: "2026-10-02T17:00:00Z",
    user: { login: "liam-oconnor" },
    labels: [{ name: "automation" }, { name: "crm" }]
  },
  {
    id: 2002,
    number: 88,
    title: "Legacy manual sheet importer cleanup",
    body: "Older PR updated before incremental cutoff.",
    state: "closed",
    html_url: "https://github.com/acme/ops-automation/pull/88",
    created_at: "2026-09-10T10:00:00Z",
    updated_at: "2026-09-10T12:00:00Z",
    closed_at: "2026-09-10T12:00:00Z",
    merged_at: "2026-09-10T12:00:00Z",
    user: { login: "maya-patel" },
    labels: []
  }
];

export const REVIEW_COMMENTS_PAGE_1: readonly GitHubReviewCommentItem[] = [
  {
    id: 3001,
    body: "Please extract the retry jitter calculation into a shared helper so webhook workers can reuse it cleanly without duplicating backoff logic.",
    path: "src/sync/retry.ts",
    html_url: "https://github.com/acme/ops-automation/pull/102#discussion_r3001",
    pull_request_url: "https://api.github.com/repos/acme/ops-automation/pulls/102",
    created_at: "2026-10-02T14:20:00Z",
    updated_at: "2026-10-02T14:20:00Z",
    user: { login: "priya-nair" }
  }
];

export const COMMITS_PAGE_1: readonly GitHubCommitItem[] = [
  {
    sha: "a1b2c3d4e5f678901234567890abcdef12345678",
    html_url:
      "https://github.com/acme/ops-automation/commit/a1b2c3d4e5f678901234567890abcdef12345678",
    author: null,
    commit: {
      message:
        "fix: normalize quote escaping in ops CSV export\n\nAdds regression fixture for embedded commas.",
      author: {
        name: "Maya Patel",
        date: "2026-10-01T14:30:00Z"
      }
    }
  }
];

export const SECOND_REPO_COMMITS: readonly GitHubCommitItem[] = [
  {
    sha: "ff00ee11dd22cc33bb44aa559988776655443322",
    html_url:
      "https://github.com/acme/billing-sync/commit/ff00ee11dd22cc33bb44aa559988776655443322",
    author: { login: "dev-bot" },
    commit: {
      message: "chore: reconcile invoice line-item rounding",
      author: {
        name: "Dev Bot",
        date: "2026-10-03T11:00:00Z"
      }
    }
  }
];
