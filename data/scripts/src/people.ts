import type { NonEmptyArray } from "./random.js";
import type { Team } from "./schema.js";

export interface Person {
  readonly name: string;
  readonly team: Team;
}

export const TEAMS: NonEmptyArray<Team> = [
  "Sales",
  "Finance",
  "Operations",
  "People",
  "Engineering",
  "Marketing"
];

export const PEOPLE: NonEmptyArray<Person> = [
  // Sales (8)
  { name: "Maya Patel", team: "Sales" },
  { name: "Liam O'Connor", team: "Sales" },
  { name: "Sofia Alvarez", team: "Sales" },
  { name: "Noah Kim", team: "Sales" },
  { name: "Hannah Brooks", team: "Sales" },
  { name: "Ethan Rivera", team: "Sales" },
  { name: "Chloe Bennett", team: "Sales" },
  { name: "Marcus Reed", team: "Sales" },
  // Finance (6)
  { name: "Priya Nair", team: "Finance" },
  { name: "Daniel Cho", team: "Finance" },
  { name: "Rachel Foster", team: "Finance" },
  { name: "Owen Murphy", team: "Finance" },
  { name: "Tessa Lindqvist", team: "Finance" },
  { name: "Victor Mensah", team: "Finance" },
  // Operations (7)
  { name: "Elena Volkov", team: "Operations" },
  { name: "Jordan Hayes", team: "Operations" },
  { name: "Samira Haddad", team: "Operations" },
  { name: "Caleb Ortiz", team: "Operations" },
  { name: "Nadia Kowalski", team: "Operations" },
  { name: "Gavin Price", team: "Operations" },
  { name: "Claire Dubois", team: "Operations" },
  // People (5)
  { name: "Amara Okafor", team: "People" },
  { name: "Benny Morales", team: "People" },
  { name: "Grace Chen", team: "People" },
  { name: "Sienna Gallagher", team: "People" },
  { name: "Lucas Meyer", team: "People" },
  // Engineering (9)
  { name: "Arjun Mehta", team: "Engineering" },
  { name: "Kira Takahashi", team: "Engineering" },
  { name: "Devon Walsh", team: "Engineering" },
  { name: "Zoe Papadopoulos", team: "Engineering" },
  { name: "Tariq Hassan", team: "Engineering" },
  { name: "Ruby Lind", team: "Engineering" },
  { name: "Isaac Romero", team: "Engineering" },
  { name: "Freya Nielsen", team: "Engineering" },
  { name: "Leo Vasquez", team: "Engineering" },
  // Marketing (5)
  { name: "Camille Laurent", team: "Marketing" },
  { name: "Tyler Grant", team: "Marketing" },
  { name: "Meera Krishnan", team: "Marketing" },
  { name: "Julian Park", team: "Marketing" },
  { name: "Nora Fitzgerald", team: "Marketing" }
];
