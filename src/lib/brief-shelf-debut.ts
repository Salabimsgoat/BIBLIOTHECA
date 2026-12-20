import { localBriefDate } from "./brief";

type DebutBrief = {
  date: string;
  artifact: { id: string };
};

type DebutBriefingMeta = {
  brief_id: string | null;
  acknowledgement_action: "opened" | "dismissed" | null;
} | null | undefined;

/**
 * Pick which brief is "today," and whether this visit should open it
 * immediately (generated but not yet acknowledged as opened).
 */
export function resolveDebutBriefIndex(
  briefs: DebutBrief[],
  briefing: DebutBriefingMeta,
  todayIso = localBriefDate(),
): { index: number; shouldDebut: boolean } {
  if (briefs.length === 0) {
    return { index: 0, shouldDebut: false };
  }

  let index = briefing?.brief_id
    ? briefs.findIndex((brief) => brief.artifact.id === briefing.brief_id)
    : -1;
  if (index < 0) {
    index = briefs.findIndex((brief) => brief.date === todayIso);
  }
  if (index < 0) index = 0;

  const focused = briefs[index];
  const matchesMeta =
    !!briefing?.brief_id && focused?.artifact.id === briefing.brief_id;
  const shouldDebut =
    matchesMeta && briefing.acknowledgement_action !== "opened";

  return { index, shouldDebut };
}
