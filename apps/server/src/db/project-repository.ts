import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "./index.js";
import { type ProjectRow, personProjectMemberships, projects } from "./schema.js";

export function findProject(projectId: string) {
  return db.select().from(projects).where(eq(projects.id, projectId)).get();
}

export function projectsByUpdate() {
  return db.select().from(projects).orderBy(desc(projects.updatedAt), asc(projects.code)).all();
}

export function listProjectCodes() {
  return db.select({ code: projects.code }).from(projects).all();
}

export function insertProject(project: ProjectRow) {
  db.insert(projects).values(project).run();
}

export function updateProjectStage(projectId: string, currentStage: string, updatedAt: number) {
  db.update(projects).set({ currentStage, updatedAt }).where(eq(projects.id, projectId)).run();
}

export function findProjectMembership(projectId: string, personId: string) {
  return db
    .select()
    .from(personProjectMemberships)
    .where(
      and(
        eq(personProjectMemberships.projectId, projectId),
        eq(personProjectMemberships.personId, personId),
      ),
    )
    .get();
}
