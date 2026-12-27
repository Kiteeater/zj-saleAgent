import type { ChatPersonAlertChange, PersonProjectLink } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { peopleProfiles, personProjectMemberships } from "../../../db/schema.js";
import type { CommitContext } from "./context.js";

export function commitPeople({ candidate, revisionId, now, project }: CommitContext) {
  const affectedPeople: ChatPersonAlertChange[] = [];
  for (const person of candidate.people) {
    const existingPerson = db
      .select()
      .from(peopleProfiles)
      .where(eq(peopleProfiles.id, person.id))
      .get();
    const linkedProjects: PersonProjectLink[] = [
      ...(existingPerson?.linkedProjects.filter((lp) => lp.projectId !== candidate.projectId) ??
        []),
      {
        projectId: candidate.projectId,
        projectCode: project.code || project.id,
        projectName: project.name,
        relationLabel: person.relationLabel,
        isCrossProject: false,
      },
    ];

    if (!existingPerson) {
      db.insert(peopleProfiles)
        .values({
          id: person.id,
          slug: person.slug,
          name: person.name,
          aliases: person.aliases,
          org: person.org,
          roleType: person.roleType,
          stance: person.stance,
          coreConcerns: person.coreConcerns,
          redlines: person.redlines,
          mustNotMention: person.mustNotMention,
          linkedProjects,
          notePath: person.notePath,
          hasUnreadUpdate: true,
          hasRedlineAlert: person.redlines.length > 0,
          unreadSummary: person.unreadSummary,
          updatedAt: now,
        })
        .run();
    } else {
      db.update(peopleProfiles)
        .set({
          aliases: [...new Set([...existingPerson.aliases, ...person.aliases])],
          org: person.org || existingPerson.org,
          stance: person.stance || existingPerson.stance,
          coreConcerns: [...new Set([...existingPerson.coreConcerns, ...person.coreConcerns])],
          redlines: [...new Set([...existingPerson.redlines, ...person.redlines])],
          mustNotMention: [
            ...new Set([...existingPerson.mustNotMention, ...person.mustNotMention]),
          ],
          linkedProjects,
          hasUnreadUpdate: true,
          hasRedlineAlert: existingPerson.hasRedlineAlert || person.redlines.length > 0,
          unreadSummary: person.unreadSummary,
          updatedAt: now,
        })
        .where(eq(peopleProfiles.id, person.id))
        .run();
    }

    const membershipId = `mem-${person.id}-${candidate.projectId}`;
    const existingMem = db
      .select()
      .from(personProjectMemberships)
      .where(eq(personProjectMemberships.id, membershipId))
      .get();
    if (!existingMem) {
      db.insert(personProjectMemberships)
        .values({
          id: membershipId,
          personId: person.id,
          projectId: candidate.projectId,
          roleType: person.roleType,
          relationLabel: person.relationLabel,
          revisionId,
          hasUnreadUpdate: true,
          unreadSummary: person.unreadSummary,
          hasRedlineAlert: person.redlines.length > 0,
          evidenceJson: person.anchors,
          updatedAt: now,
        })
        .run();
    } else {
      db.update(personProjectMemberships)
        .set({
          roleType: person.roleType,
          relationLabel: person.relationLabel,
          revisionId,
          hasUnreadUpdate: true,
          unreadSummary: person.unreadSummary,
          hasRedlineAlert: existingMem.hasRedlineAlert || person.redlines.length > 0,
          evidenceJson: person.anchors,
          updatedAt: now,
        })
        .where(eq(personProjectMemberships.id, membershipId))
        .run();
    }

    affectedPeople.push({
      personId: person.id,
      name: person.name,
      hasUnreadUpdate: true,
      hasRedlineAlert: person.redlines.length > 0,
      summary: person.unreadSummary,
    });
  }

  return affectedPeople;
}
