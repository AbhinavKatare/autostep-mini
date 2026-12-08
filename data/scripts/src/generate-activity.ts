import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { toCsv } from "./csv.js";
import { generateNoiseTask } from "./noise.js";
import { fillTemplate, PATTERNS, pickSlots, type PatternDef } from "./patterns.js";
import { PEOPLE, type Person } from "./people.js";
import { createRng, type NonEmptyArray, type Rng, type WeightedItem } from "./random.js";
import { err, ok, type Result } from "./result.js";
import {
  ActivityLabelRecordSchema,
  ActivityRecordSchema,
  type ActivityLabelRecord,
  type ActivityRecord,
  type DraftActivity,
  type PatternId
} from "./schema.js";

const DEFAULT_SEED = 42;
const WEEKS_COUNT = 12;
const RECORDS_PER_PATTERN_PER_WEEK = 5;
const NOISE_PER_WEEK = 20;
const START_YEAR = 2026;
const START_MONTH_ZERO_INDEXED = 8; // September
const START_DAY = 7; // Monday 2026-09-07
const EARLIEST_MINUTE_OF_DAY = 8 * 60 + 30;
const LATEST_MINUTE_OF_DAY = 18 * 60 + 30;

const SeedSchema = z.coerce.number().int().nonnegative();

function parseSeedArg(argv: readonly string[]): Result<number, string> {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--seed") {
      const nextArg = argv[i + 1];
      if (nextArg === undefined) {
        return err("Missing integer value after --seed");
      }
      const parsed = SeedSchema.safeParse(nextArg);
      return parsed.success
        ? ok(parsed.data)
        : err(`Invalid --seed value "${nextArg}": must be a non-negative integer`);
    }
    if (arg.startsWith("--seed=")) {
      const rawValue = arg.slice("--seed=".length);
      const parsed = SeedSchema.safeParse(rawValue);
      return parsed.success
        ? ok(parsed.data)
        : err(`Invalid --seed value "${rawValue}": must be a non-negative integer`);
    }
  }
  return ok(DEFAULT_SEED);
}

function buildPersonLookup(people: NonEmptyArray<Person>): ReadonlyMap<string, Person> {
  const map = new Map<string, Person>();
  for (const person of people) {
    map.set(person.name, person);
  }
  return map;
}

function pickWeekdayTimestamp(
  weekIndex: number,
  weekdayWeights: readonly [number, number, number, number, number],
  hourRange: readonly [number, number],
  rng: Rng
): string {
  const dayOptions: NonEmptyArray<WeightedItem<number>> = [
    { value: 0, weight: weekdayWeights[0] },
    { value: 1, weight: weekdayWeights[1] },
    { value: 2, weight: weekdayWeights[2] },
    { value: 3, weight: weekdayWeights[3] },
    { value: 4, weight: weekdayWeights[4] }
  ];
  const weekdayOffset = rng.weighted(dayOptions);
  const [minHour, maxHour] = hourRange;
  const minMinute = Math.max(EARLIEST_MINUTE_OF_DAY, minHour * 60);
  const maxMinute = Math.min(LATEST_MINUTE_OF_DAY, maxHour * 60 + 55);
  const minuteStep = rng.int(Math.ceil(minMinute / 5), Math.floor(maxMinute / 5));
  const minuteOfDay = minuteStep * 5;
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;

  const utcMs = Date.UTC(
    START_YEAR,
    START_MONTH_ZERO_INDEXED,
    START_DAY + weekIndex * 7 + weekdayOffset,
    hour,
    minute,
    0,
    0
  );
  return new Date(utcMs).toISOString();
}

function createPatternActivity(
  pattern: PatternDef,
  weekIndex: number,
  peopleByName: ReadonlyMap<string, Person>,
  rng: Rng
): Result<DraftActivity, string> {
  const performerName = rng.pick(pattern.performers);
  const performer = peopleByName.get(performerName);
  if (performer === undefined) {
    return err(`Unknown performer "${performerName}" in pattern "${pattern.id}"`);
  }

  const slots = pickSlots(pattern.slots, rng, weekIndex + 1);
  const title = fillTemplate(rng.pick(pattern.titles), slots);
  const description = fillTemplate(rng.pick(pattern.descriptions), slots);
  const tool_source = rng.weighted(pattern.tools);
  const [minMinutes, maxMinutes] = pattern.minutesRange;
  const minutes_spent = rng.int(minMinutes, maxMinutes);
  const timestamp = pickWeekdayTimestamp(weekIndex, pattern.weekdayWeights, pattern.hourRange, rng);

  return ok({
    timestamp,
    team: performer.team,
    person: performer.name,
    tool_source,
    title,
    description,
    minutes_spent,
    pattern: pattern.id
  });
}

function generateAllDrafts(seed: number): Result<DraftActivity[], string> {
  const rng = createRng(seed);
  const peopleByName = buildPersonLookup(PEOPLE);
  const usedNoiseTitles = new Set<string>();
  const guaranteedPeople = rng.shuffle(PEOPLE);
  let noiseCounter = 0;

  const drafts: DraftActivity[] = [];

  for (let weekIndex = 0; weekIndex < WEEKS_COUNT; weekIndex++) {
    for (const pattern of PATTERNS) {
      for (let count = 0; count < RECORDS_PER_PATTERN_PER_WEEK; count++) {
        const created = createPatternActivity(pattern, weekIndex, peopleByName, rng);
        if (!created.ok) {
          return created;
        }
        drafts.push(created.value);
      }
    }

    for (let count = 0; count < NOISE_PER_WEEK; count++) {
      const guaranteed = guaranteedPeople[noiseCounter];
      const person = guaranteed !== undefined ? guaranteed : rng.pick(PEOPLE);
      noiseCounter += 1;

      const noise = generateNoiseTask(person, rng, usedNoiseTitles);
      const timestamp = pickWeekdayTimestamp(weekIndex, [20, 20, 20, 20, 20], [8, 18], rng);
      drafts.push({
        timestamp,
        team: noise.team,
        person: noise.person,
        tool_source: noise.tool_source,
        title: noise.title,
        description: noise.description,
        minutes_spent: noise.minutes_spent,
        pattern: null
      });
    }
  }

  return ok(drafts);
}

interface FinalizedDataset {
  readonly records: readonly ActivityRecord[];
  readonly labels: readonly ActivityLabelRecord[];
}

function finalizeDataset(drafts: readonly DraftActivity[]): Result<FinalizedDataset, string> {
  const sorted = [...drafts].sort((a, b) => {
    if (a.timestamp < b.timestamp) return -1;
    if (a.timestamp > b.timestamp) return 1;
    if (a.title < b.title) return -1;
    if (a.title > b.title) return 1;
    return 0;
  });

  const records: ActivityRecord[] = [];
  const labels: ActivityLabelRecord[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    if (item === undefined) {
      continue;
    }
    const id = `act_${String(i + 1).padStart(4, "0")}`;

    const recordCandidate = ActivityRecordSchema.safeParse({
      id,
      timestamp: item.timestamp,
      team: item.team,
      person: item.person,
      tool_source: item.tool_source,
      title: item.title,
      description: item.description,
      minutes_spent: item.minutes_spent
    });
    if (!recordCandidate.success) {
      return err(`Validation failed for record ${id}: ${recordCandidate.error.message}`);
    }

    const labelCandidate = ActivityLabelRecordSchema.safeParse({
      id,
      pattern: item.pattern
    });
    if (!labelCandidate.success) {
      return err(`Validation failed for label ${id}: ${labelCandidate.error.message}`);
    }

    records.push(recordCandidate.data);
    labels.push(labelCandidate.data);
  }

  return ok({ records, labels });
}

async function writeTextFile(path: string, content: string): Promise<Result<void, string>> {
  try {
    await writeFile(path, content, "utf8");
    return ok(undefined);
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return err(`Failed to write ${path}: ${message}`);
  }
}

function formatSummary(seed: number, labels: readonly ActivityLabelRecord[]): string {
  const counts = new Map<PatternId | "noise", number>();
  for (const entry of labels) {
    const key = entry.pattern ?? "noise";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const lines = [
    `Generated ${labels.length} activity records (seed=${seed})`,
    ...PATTERNS.map((p) => `  - ${p.id}: ${counts.get(p.id) ?? 0}`),
    `  - noise: ${counts.get("noise") ?? 0}`
  ];
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const seedResult = parseSeedArg(process.argv.slice(2));
  if (!seedResult.ok) {
    process.stderr.write(`${seedResult.error}\n`);
    process.exit(1);
  }

  const draftsResult = generateAllDrafts(seedResult.value);
  if (!draftsResult.ok) {
    process.stderr.write(`${draftsResult.error}\n`);
    process.exit(1);
  }

  const datasetResult = finalizeDataset(draftsResult.value);
  if (!datasetResult.ok) {
    process.stderr.write(`${datasetResult.error}\n`);
    process.exit(1);
  }

  const dataDir = resolve(import.meta.dirname, "../..");
  const writes = await Promise.all([
    writeTextFile(
      resolve(dataDir, "activity.json"),
      `${JSON.stringify(datasetResult.value.records, null, 2)}\n`
    ),
    writeTextFile(resolve(dataDir, "activity.csv"), toCsv(datasetResult.value.records)),
    writeTextFile(
      resolve(dataDir, "activity.labels.json"),
      `${JSON.stringify(datasetResult.value.labels, null, 2)}\n`
    )
  ]);

  for (const writeResult of writes) {
    if (!writeResult.ok) {
      process.stderr.write(`${writeResult.error}\n`);
      process.exit(1);
    }
  }

  process.stdout.write(formatSummary(seedResult.value, datasetResult.value.labels));
}

void main();
