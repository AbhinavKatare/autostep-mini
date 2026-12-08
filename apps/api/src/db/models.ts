import {
  ANALYSIS_RUN_STATUSES,
  AUTOMATION_RUN_STATUSES,
  CLUSTER_STATUSES,
  ROI_PERIODS,
  TOOL_SOURCES
} from "./schema.js";
import type {
  activities,
  analysisRuns,
  automationRuns,
  automations,
  clusters,
  leads,
  opportunities,
  roiSnapshots,
  webhookEvents
} from "./schema.js";

export {
  ANALYSIS_RUN_STATUSES,
  AUTOMATION_RUN_STATUSES,
  CLUSTER_STATUSES,
  ROI_PERIODS,
  TOOL_SOURCES
};

export type AnalysisRunStatus = (typeof ANALYSIS_RUN_STATUSES)[number];
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];
export type ClusterStatus = (typeof CLUSTER_STATUSES)[number];
export type ToolSource = (typeof TOOL_SOURCES)[number];
export type RoiPeriod = (typeof ROI_PERIODS)[number];

export type AnalysisRun = typeof analysisRuns.$inferSelect;
export type NewAnalysisRun = typeof analysisRuns.$inferInsert;

export type Cluster = typeof clusters.$inferSelect;
export type NewCluster = typeof clusters.$inferInsert;

export type Activity = typeof activities.$inferSelect;
export type NewActivity = typeof activities.$inferInsert;

export type Opportunity = typeof opportunities.$inferSelect;
export type NewOpportunity = typeof opportunities.$inferInsert;

export type Automation = typeof automations.$inferSelect;
export type NewAutomation = typeof automations.$inferInsert;

export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type NewWebhookEvent = typeof webhookEvents.$inferInsert;

export type RoiSnapshot = typeof roiSnapshots.$inferSelect;
export type NewRoiSnapshot = typeof roiSnapshots.$inferInsert;

export type Lead = typeof leads.$inferSelect;
export type NewLead = typeof leads.$inferInsert;

export type AutomationRun = typeof automationRuns.$inferSelect;
export type NewAutomationRun = typeof automationRuns.$inferInsert;
