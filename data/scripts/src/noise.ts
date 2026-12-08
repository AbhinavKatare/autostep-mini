import { fillTemplate } from "./patterns.js";
import type { NonEmptyArray, Rng, WeightedItem } from "./random.js";
import type { Person } from "./people.js";
import type { Team, ToolSource } from "./schema.js";

interface NoiseTemplate {
  readonly title: string;
  readonly description: string;
  readonly tools: NonEmptyArray<WeightedItem<ToolSource>>;
  readonly minutesRange: readonly [number, number];
}

const SLOTS: Readonly<Record<string, NonEmptyArray<string>>> = {
  quarter: ["Q3", "Q4"],
  repo: ["checkout-service", "billing-worker", "web-portal", "ml-pipeline", "auth-gateway"],
  service: ["search-api", "ingest-worker", "cache-cluster", "webhook-relay"],
  vendor: ["Figma", "Datadog", "Snowflake", "Okta", "Notion", "Zoom"],
  topic: ["customer retention", "API reliability", "remote collaboration", "Q4 roadmap"],
  partner: ["Northbridge", "Kestrel Group", "Summit Labs", "Harborline"],
  feature: ["SSO login", "CSV export", "dark mode", "audit trail", "role permissions"],
  office: ["Austin", "Toronto", "London", "Seattle"],
  peer: ["Marcus", "Priya", "Arjun", "Camille", "Elena", "Amara", "Noah", "Kira"],
  campaign_name: ["Winter Summit", "Partner Spotlight", "Product Tour", "Community AMA"],
  metric: ["NRR", "churn rate", "pipeline velocity", "CAC payback", "CSAT"]
};

const TEAM_TEMPLATES: Readonly<Record<Team, NonEmptyArray<NoiseTemplate>>> = {
  Sales: [
    {
      title: "Discovery call prep with {partner}",
      description:
        "Reviewed account notes, prior call recordings, and tailored product demo flow ahead of meeting {partner}.",
      tools: [
        { value: "Email", weight: 60 },
        { value: "Slack", weight: 40 }
      ],
      minutesRange: [20, 60]
    },
    {
      title: "Draft custom pricing proposal for {partner}",
      description:
        "Built tiered seat calculation and multi-year discount options for {partner} procurement review.",
      tools: [
        { value: "Google Sheets", weight: 55 },
        { value: "Email", weight: 45 }
      ],
      minutesRange: [45, 120]
    },
    {
      title: "Territory planning sync with {peer}",
      description: "Balanced named enterprise accounts across reps for {quarter} coverage.",
      tools: [
        { value: "Slack", weight: 50 },
        { value: "Google Sheets", weight: 50 }
      ],
      minutesRange: [30, 60]
    },
    {
      title: "Call recording review & objection notes",
      description:
        "Tagged key buyer questions from two enterprise demos to share with product marketing.",
      tools: [
        { value: "Slack", weight: 70 },
        { value: "Email", weight: 30 }
      ],
      minutesRange: [25, 50]
    },
    {
      title: "Prepare {quarter} territory kickoff deck",
      description:
        "Put together win-loss highlights and target vertical slides for the team kickoff.",
      tools: [
        { value: "Google Sheets", weight: 40 },
        { value: "Email", weight: 60 }
      ],
      minutesRange: [60, 150]
    },
    {
      title: "Executive sponsor intro email to {partner}",
      description:
        "Coordinated calendar availability and drafted background brief for leadership outreach.",
      tools: [
        { value: "Email", weight: 80 },
        { value: "Slack", weight: 20 }
      ],
      minutesRange: [15, 35]
    },
    {
      title: "Competitive battlecard update ({topic})",
      description: "Added recent field feedback and pricing differentiators from lost deals.",
      tools: [
        { value: "Slack", weight: 55 },
        { value: "Google Sheets", weight: 45 }
      ],
      minutesRange: [30, 75]
    },
    {
      title: "Customer renewal health check with {partner}",
      description:
        "Reviewed seat utilization and open support threads ahead of renewal conversation.",
      tools: [
        { value: "Email", weight: 50 },
        { value: "Slack", weight: 50 }
      ],
      minutesRange: [25, 55]
    },
    {
      title: "Cold outreach sequence rewrite for {quarter}",
      description:
        "Tested three new subject lines and shortened value-prop paragraphs for outbound.",
      tools: [
        { value: "Email", weight: 85 },
        { value: "Slack", weight: 15 }
      ],
      minutesRange: [35, 80]
    },
    {
      title: "Debrief deal strategy with {peer}",
      description:
        "Walked through security questionnaire blockers and mutual action plan timeline.",
      tools: [
        { value: "Slack", weight: 75 },
        { value: "Email", weight: 25 }
      ],
      minutesRange: [20, 45]
    }
  ],
  Finance: [
    {
      title: "Prep slides for {quarter} board offsite",
      description:
        "Assembled runway, burn multiple, and cash flow charts for the upcoming board packet.",
      tools: [
        { value: "Google Sheets", weight: 70 },
        { value: "Email", weight: 30 }
      ],
      minutesRange: [60, 180]
    },
    {
      title: "Review {vendor} contract renewal terms",
      description: "Checked auto-renewal notice window, seat commitments, and price cap language.",
      tools: [
        { value: "Email", weight: 70 },
        { value: "Slack", weight: 30 }
      ],
      minutesRange: [30, 75]
    },
    {
      title: "Model {quarter} hiring plan sensitivity",
      description:
        "Updated headcount timing scenarios and payroll tax assumptions in the annual budget model.",
      tools: [
        { value: "Google Sheets", weight: 90 },
        { value: "Email", weight: 10 }
      ],
      minutesRange: [60, 150]
    },
    {
      title: "External audit documentation request",
      description:
        "Pulled bank statements and board minutes requested by auditors for year-end prep.",
      tools: [
        { value: "Email", weight: 75 },
        { value: "Google Sheets", weight: 25 }
      ],
      minutesRange: [40, 110]
    },
    {
      title: "Analyze {metric} variance vs forecast",
      description:
        "Investigated month-over-month SaaS cohort retention shifts and documented drivers.",
      tools: [
        { value: "Google Sheets", weight: 85 },
        { value: "Slack", weight: 15 }
      ],
      minutesRange: [45, 95]
    },
    {
      title: "Treasury yield & cash sweep review",
      description:
        "Compared money-market rates across banking partners and summarized allocation options.",
      tools: [
        { value: "Email", weight: 60 },
        { value: "Google Sheets", weight: 40 }
      ],
      minutesRange: [25, 60]
    },
    {
      title: "Tax nexus filing check with advisor",
      description:
        "Exchanged state headcount breakdown with external CPA firm for quarterly nexus review.",
      tools: [
        { value: "Email", weight: 90 },
        { value: "Slack", weight: 10 }
      ],
      minutesRange: [20, 50]
    },
    {
      title: "Department budget review with {peer}",
      description:
        "Walked through software spend and travel forecast adjustments for next quarter.",
      tools: [
        { value: "Slack", weight: 50 },
        { value: "Google Sheets", weight: 50 }
      ],
      minutesRange: [30, 60]
    },
    {
      title: "Update SaaS cap-table scenario sheet",
      description: "Modeled option pool refresh impact for upcoming compensation planning.",
      tools: [
        { value: "Google Sheets", weight: 90 },
        { value: "Email", weight: 10 }
      ],
      minutesRange: [40, 90]
    },
    {
      title: "Insurance policy coverage comparison",
      description: "Reviewed cyber and D&O broker quotes ahead of annual policy binding.",
      tools: [
        { value: "Email", weight: 80 },
        { value: "Google Sheets", weight: 20 }
      ],
      minutesRange: [30, 70]
    }
  ],
  Operations: [
    {
      title: "Plan {office} team offsite logistics",
      description:
        "Shortlisted venues, catering menus, and travel window options for the regional meetup.",
      tools: [
        { value: "Email", weight: 55 },
        { value: "Slack", weight: 45 }
      ],
      minutesRange: [45, 120]
    },
    {
      title: "Audit {vendor} seat licenses",
      description: "Identified inactive accounts over 90 days to reclaim unused software licenses.",
      tools: [
        { value: "Google Sheets", weight: 65 },
        { value: "Slack", weight: 35 }
      ],
      minutesRange: [25, 65]
    },
    {
      title: "Coordinate {office} office badge & access refresh",
      description: "Updated building security roster with facilities management for hybrid staff.",
      tools: [
        { value: "Email", weight: 70 },
        { value: "Slack", weight: 30 }
      ],
      minutesRange: [15, 40]
    },
    {
      title: "SOC 2 evidence collection for {vendor}",
      description: "Downloaded vendor security attestations and logged control review dates.",
      tools: [
        { value: "Jira", weight: 50 },
        { value: "Google Sheets", weight: 50 }
      ],
      minutesRange: [35, 90]
    },
    {
      title: "Draft business continuity tabletop exercise",
      description:
        "Outlined incident communication tree and backup contact list for leadership drill.",
      tools: [
        { value: "Slack", weight: 45 },
        { value: "Email", weight: 55 }
      ],
      minutesRange: [45, 105]
    },
    {
      title: "Compare courier & shipping rates",
      description:
        "Evaluated two hardware fulfillment vendors for international laptop deliveries.",
      tools: [
        { value: "Email", weight: 60 },
        { value: "Google Sheets", weight: 40 }
      ],
      minutesRange: [30, 70]
    },
    {
      title: "Cross-functional handoff retro with {peer}",
      description:
        "Documented bottlenecks in customer implementation handoffs and proposed two quick fixes.",
      tools: [
        { value: "Slack", weight: 65 },
        { value: "Jira", weight: 35 }
      ],
      minutesRange: [30, 60]
    },
    {
      title: "Equipment inventory reconciliation ({office})",
      description:
        "Matched serial numbers of returned monitors and laptops against asset register.",
      tools: [
        { value: "Google Sheets", weight: 80 },
        { value: "Slack", weight: 20 }
      ],
      minutesRange: [35, 80]
    },
    {
      title: "Quarterly OKR scoring wrap-up",
      description: "Collected final confidence notes from ops owners ahead of all-hands summary.",
      tools: [
        { value: "Slack", weight: 60 },
        { value: "Google Sheets", weight: 40 }
      ],
      minutesRange: [25, 55]
    },
    {
      title: "Evaluate {vendor} SSO migration plan",
      description:
        "Scoped timeline with IT and vendor support for migrating workspace auth to SAML.",
      tools: [
        { value: "Jira", weight: 55 },
        { value: "Email", weight: 45 }
      ],
      minutesRange: [30, 65]
    }
  ],
  People: [
    {
      title: "Interview panel debrief for Senior Engineer",
      description:
        "Consolidated scorecard feedback and scheduled final decision call with hiring lead.",
      tools: [
        { value: "Slack", weight: 60 },
        { value: "Email", weight: 40 }
      ],
      minutesRange: [25, 55]
    },
    {
      title: "Plan team lunch & culture survey readout",
      description: "Reserved restaurant table and summarized top three themes from pulse feedback.",
      tools: [
        { value: "Slack", weight: 70 },
        { value: "Email", weight: 30 }
      ],
      minutesRange: [20, 50]
    },
    {
      title: "1:1 with {peer} on career progression",
      description:
        "Reviewed competency rubric goals and set learning budget milestones for next half.",
      tools: [
        { value: "Slack", weight: 80 },
        { value: "Email", weight: 20 }
      ],
      minutesRange: [30, 45]
    },
    {
      title: "Refresh job description for Product Designer",
      description:
        "Updated scope, compensation band wording, and interview loop stages with design lead.",
      tools: [
        { value: "Email", weight: 55 },
        { value: "Slack", weight: 45 }
      ],
      minutesRange: [30, 70]
    },
    {
      title: "Annual benefits open-enrollment FAQ",
      description: "Drafted clear summary of dental, health, and commuter plan changes for staff.",
      tools: [
        { value: "Email", weight: 75 },
        { value: "Slack", weight: 25 }
      ],
      minutesRange: [45, 110]
    },
    {
      title: "Benchmark compensation bands for {quarter}",
      description: "Compared market percentile data across engineering and GTM roles in worksheet.",
      tools: [
        { value: "Google Sheets", weight: 85 },
        { value: "Email", weight: 15 }
      ],
      minutesRange: [50, 120]
    },
    {
      title: "Source passive candidates on LinkedIn",
      description:
        "Reviewed 25 profiles and sent tailored outreach notes for open ML infrastructure role.",
      tools: [
        { value: "Email", weight: 80 },
        { value: "Slack", weight: 20 }
      ],
      minutesRange: [40, 90]
    },
    {
      title: "Coordinate manager training workshop",
      description:
        "Confirmed facilitator agenda and sent calendar invites for feedback coaching session.",
      tools: [
        { value: "Email", weight: 65 },
        { value: "Slack", weight: 35 }
      ],
      minutesRange: [25, 60]
    },
    {
      title: "Update employee handbook parental leave section",
      description:
        "Clarified eligibility timelines and state benefit coordination steps with legal.",
      tools: [
        { value: "Email", weight: 60 },
        { value: "Slack", weight: 40 }
      ],
      minutesRange: [35, 85]
    },
    {
      title: "Exit interview synthesis for {quarter}",
      description:
        "Anonymized themes from recent departures to share privately with executive team.",
      tools: [
        { value: "Google Sheets", weight: 45 },
        { value: "Email", weight: 55 }
      ],
      minutesRange: [35, 75]
    }
  ],
  Engineering: [
    {
      title: "Debug flaky CI job in {repo}",
      description:
        "Isolated race condition in integration test setup and pinned container startup wait.",
      tools: [
        { value: "Jira", weight: 65 },
        { value: "Slack", weight: 35 }
      ],
      minutesRange: [30, 120]
    },
    {
      title: "Investigate {service} latency spike",
      description:
        "Traced p99 regression to missing database index and verified query plan in staging.",
      tools: [
        { value: "Slack", weight: 50 },
        { value: "Jira", weight: 50 }
      ],
      minutesRange: [40, 150]
    },
    {
      title: "Architecture RFC for {feature}",
      description:
        "Wrote API contract options, migration notes, and trade-offs for team design review.",
      tools: [
        { value: "Jira", weight: 55 },
        { value: "Slack", weight: 45 }
      ],
      minutesRange: [60, 180]
    },
    {
      title: "Code review & pairing on {repo}",
      description: "Walked through edge cases in retry backoff PR and verified unit test coverage.",
      tools: [
        { value: "Slack", weight: 70 },
        { value: "Jira", weight: 30 }
      ],
      minutesRange: [20, 55]
    },
    {
      title: "Upgrade Node & TypeScript deps in {repo}",
      description:
        "Bumped minor dependencies, fixed breaking type checks, and ran regression suite.",
      tools: [
        { value: "Jira", weight: 80 },
        { value: "Slack", weight: 20 }
      ],
      minutesRange: [35, 90]
    },
    {
      title: "Postmortem write-up for {service} alert",
      description: "Documented timeline, root cause, and three follow-up reliability action items.",
      tools: [
        { value: "Jira", weight: 60 },
        { value: "Slack", weight: 40 }
      ],
      minutesRange: [45, 95]
    },
    {
      title: "Implement {feature} backend endpoint",
      description: "Added zod request validation, service handler, and integration test cases.",
      tools: [
        { value: "Jira", weight: 85 },
        { value: "Slack", weight: 15 }
      ],
      minutesRange: [60, 180]
    },
    {
      title: "1:1 with {peer} on technical roadmap",
      description: "Discussed tech-debt priorities for {service} and upcoming on-call rotation.",
      tools: [
        { value: "Slack", weight: 85 },
        { value: "Jira", weight: 15 }
      ],
      minutesRange: [25, 45]
    },
    {
      title: "Optimize Docker build cache in {repo}",
      description: "Reordered layer copy steps to cut CI image build duration by four minutes.",
      tools: [
        { value: "Jira", weight: 75 },
        { value: "Slack", weight: 25 }
      ],
      minutesRange: [30, 80]
    },
    {
      title: "Triage incoming customer bug reports",
      description: "Reproduced two UI edge cases from support escalations and filed Jira tickets.",
      tools: [
        { value: "Jira", weight: 70 },
        { value: "Slack", weight: 30 }
      ],
      minutesRange: [25, 60]
    }
  ],
  Marketing: [
    {
      title: "Draft blog post on {topic}",
      description:
        "Outlined customer story hooks, added benchmark quotes, and sent draft for editorial review.",
      tools: [
        { value: "Email", weight: 55 },
        { value: "Slack", weight: 45 }
      ],
      minutesRange: [60, 160]
    },
    {
      title: "Coordinate {campaign_name} webinar assets",
      description: "Reviewed speaker slide deck, landing page copy, and reminder email timing.",
      tools: [
        { value: "Slack", weight: 55 },
        { value: "Email", weight: 45 }
      ],
      minutesRange: [40, 100]
    },
    {
      title: "Analyze {metric} attribution by channel",
      description:
        "Pulled UTM campaign performance breakdown across organic search and paid social.",
      tools: [
        { value: "Google Sheets", weight: 80 },
        { value: "Slack", weight: 20 }
      ],
      minutesRange: [35, 90]
    },
    {
      title: "Customer case study interview with {partner}",
      description: "Hosted 30-minute Q&A call and captured quotes on workflow time savings.",
      tools: [
        { value: "Email", weight: 60 },
        { value: "Slack", weight: 40 }
      ],
      minutesRange: [35, 75]
    },
    {
      title: "Refresh homepage hero copy for {feature}",
      description: "Collaborated with design on two headline variants and updated Figma mockups.",
      tools: [
        { value: "Slack", weight: 70 },
        { value: "Email", weight: 30 }
      ],
      minutesRange: [30, 80]
    },
    {
      title: "Plan {quarter} event sponsorship booth",
      description: "Submitted swag order quantities, banner artwork specs, and staff schedule.",
      tools: [
        { value: "Email", weight: 65 },
        { value: "Google Sheets", weight: 35 }
      ],
      minutesRange: [40, 95]
    },
    {
      title: "SEO keyword gap research ({topic})",
      description: "Audited top-20 ranking terms and mapped content briefs for upcoming month.",
      tools: [
        { value: "Google Sheets", weight: 85 },
        { value: "Slack", weight: 15 }
      ],
      minutesRange: [45, 110]
    },
    {
      title: "Review {vendor} ad spend pacing",
      description: "Adjusted daily campaign caps and paused underperforming keyword ad groups.",
      tools: [
        { value: "Google Sheets", weight: 70 },
        { value: "Slack", weight: 30 }
      ],
      minutesRange: [20, 50]
    },
    {
      title: "Draft release newsletter for {feature}",
      description:
        "Wrote product changelog highlights, GIF captions, and CTA links for subscriber list.",
      tools: [
        { value: "Email", weight: 75 },
        { value: "Slack", weight: 25 }
      ],
      minutesRange: [35, 85]
    },
    {
      title: "Creative sync with {peer} on {campaign_name}",
      description:
        "Aligned on visual direction, social cutdowns, and launch-day publishing checklist.",
      tools: [
        { value: "Slack", weight: 80 },
        { value: "Email", weight: 20 }
      ],
      minutesRange: [25, 50]
    }
  ]
};

function pickSlotValues(rng: Rng): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, choices] of Object.entries(SLOTS)) {
    result[key] = rng.pick(choices);
  }
  return result;
}

export interface GeneratedNoise {
  readonly team: Team;
  readonly person: string;
  readonly tool_source: ToolSource;
  readonly title: string;
  readonly description: string;
  readonly minutes_spent: number;
}

const MAX_DUPLICATE_RETRIES = 12;

export function generateNoiseTask(
  person: Person,
  rng: Rng,
  usedTitles: Set<string>
): GeneratedNoise {
  const pool = TEAM_TEMPLATES[person.team];

  let chosenTemplate = rng.pick(pool);
  let title = fillTemplate(chosenTemplate.title, pickSlotValues(rng));
  let slots = pickSlotValues(rng);

  for (let attempt = 0; attempt < MAX_DUPLICATE_RETRIES; attempt++) {
    chosenTemplate = rng.pick(pool);
    slots = pickSlotValues(rng);
    title = fillTemplate(chosenTemplate.title, slots);
    if (!usedTitles.has(title)) {
      break;
    }
  }

  usedTitles.add(title);

  const [minMinutes, maxMinutes] = chosenTemplate.minutesRange;
  const minutes_spent = rng.int(minMinutes, maxMinutes);
  const tool_source = rng.weighted(chosenTemplate.tools);
  const description = fillTemplate(chosenTemplate.description, slots);

  return {
    team: person.team,
    person: person.name,
    tool_source,
    title,
    description,
    minutes_spent
  };
}
