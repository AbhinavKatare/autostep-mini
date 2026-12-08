import { expect, test } from "@playwright/test";

test("end-to-end flow: load sample data -> run analysis -> ranked opportunities -> deploy -> ROI", async ({
  page
}) => {
  await page.goto("/");
  await expect(page.getByText("API connected")).toBeVisible();

  // 1. Empty state on Overview -> Load sample data
  const loadSampleButton = page.getByRole("button", { name: "Load sample data" });
  await expect(loadSampleButton).toBeVisible();
  await loadSampleButton.click();

  await expect(page.getByText(/\d+ activities ready for clustering/i)).toBeVisible();

  // 2. Run analysis from the top bar and wait for completion
  const runAnalysisButton = page.getByRole("button", { name: "Run analysis" });
  await expect(runAnalysisButton).toBeVisible();
  await runAnalysisButton.click();

  await expect(page.getByText(/Run #\d+ ready/i)).toBeVisible({ timeout: 45_000 });

  // 3. Navigate to Opportunities and inspect ranked workflows
  await page.getByRole("link", { name: "Opportunities" }).click();
  await expect(page).toHaveURL(/\/opportunities$/);

  const rankOneBadge = page.getByText("#1", { exact: true }).first();
  await expect(rankOneBadge).toBeVisible();

  const firstOpportunityRow = page.locator("tbody tr").first();
  await expect(firstOpportunityRow).toContainText(/Candidate/i);

  // 4. Open side drawer for #1 opportunity and deploy automation
  await firstOpportunityRow.click();

  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("heading", { name: /Why it ranked #/i })).toBeVisible();

  const deployButton = drawer.getByRole("button", { name: "Deploy automation" });
  await expect(deployButton).toBeVisible();
  await deployButton.click();

  const confirmDialog = page.getByRole("alertdialog");
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog.getByText("Deploy automation?")).toBeVisible();

  await confirmDialog.getByRole("button", { name: "Deploy automation" }).click();

  const deployedButton = drawer.getByRole("button", { name: "Automation deployed" });
  await expect(deployedButton).toBeVisible();
  await expect(deployedButton).toBeDisabled();

  // Close drawer so navigation is unobstructed
  await page.keyboard.press("Escape");
  await expect(firstOpportunityRow).toContainText(/Automated/i);

  // 5. Navigate to ROI page and verify deployed automation metrics & charts
  await page.getByRole("link", { name: "ROI" }).click();
  await expect(page).toHaveURL(/\/roi$/);

  await expect(page.getByText("Hours saved / week")).toBeVisible();
  await expect(page.getByText("Annualized value")).toBeVisible();
  await expect(page.getByText("Tasks automated")).toBeVisible();
  await expect(page.getByText("ROI multiple")).toBeVisible();

  await expect(page.getByRole("heading", { name: "Before and after weekly hours" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Deployed workflows" })).toBeVisible();
  await expect(page.locator(".recharts-responsive-container svg").first()).toBeVisible();
});
