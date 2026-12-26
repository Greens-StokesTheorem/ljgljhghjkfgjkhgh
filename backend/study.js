// 2357 study method — pure date math + the teaching block for the model.
//
// The 2357 method is spaced repetition with fixed gaps of 2, 3, 5, 7 days
// between review sessions, so material is revisited just before the
// forgetting curve drops it:
//
//   Forward (from first learning, day 0): +2, +5 (+3), +10 (+5), +17 (+7)
//   Reverse (exam countdown, day E):      E-18, E-11, E-6, E-3, E-1
//     (gaps compress toward the exam: 7, 5, 3, 2, then the exam itself)
//
// Session dates are ALWAYS computed here, never by the model — the prompt
// block below teaches the model the method and forbids inventing dates.

export const GAPS = [2, 3, 5, 7];

export function isValidDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s || "");
}

export function addDaysISO(iso, delta) {
  const d = new Date(`${iso}T00:00:00`);
  if (isNaN(d.getTime())) return iso;
  d.setDate(d.getDate() + delta);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function sessionsFromOffsets(anchorISO, offsets) {
  return offsets.map((offset, i) => ({
    n: i + 1,
    date: addDaysISO(anchorISO, offset),
  }));
}

// Five review sessions counting down to an exam date (exam itself excluded).
export function plan2357FromExam(examISO) {
  if (!isValidDate(examISO)) throw new Error("exam date must be YYYY-MM-DD");
  return sessionsFromOffsets(examISO, [-18, -11, -6, -3, -1]);
}

// Four review sessions after first learning a topic (day 0 = learn date).
export function plan2357FromLearn(learnISO) {
  if (!isValidDate(learnISO)) throw new Error("learn date must be YYYY-MM-DD");
  return sessionsFromOffsets(learnISO, [2, 5, 10, 17]);
}

// Which 2357 session (1..5) falls on `dateISO` for the given exam, or null.
// Past sessions are still numbered — the caller decides what to show.
export function sessionIndexForDate(examISO, dateISO) {
  if (!isValidDate(examISO) || !isValidDate(dateISO)) return null;
  const idx = plan2357FromExam(examISO).findIndex((s) => s.date === dateISO);
  return idx === -1 ? null : idx + 1;
}

// Teaching block injected into AI system prompts that plan study work.
// States the gap math in both directions and binds the model to dates the
// backend computed — never dates it invents.
export const STUDY_2357_PROMPT =
  `You know the 2357 study method: spaced repetition with fixed gaps of ` +
  `2, 3, 5, and 7 days between review sessions, revisiting material just ` +
  `before it would be forgotten. Forward from first learning (day 0), ` +
  `reviews fall on days +2, +5, +10, +17. Counting down to an exam on day ` +
  `E, the five sessions fall on E-18, E-11, E-6, E-3, and E-1 (gaps ` +
  `compress toward the exam). When a workspace snapshot names 2357 ` +
  `sessions, those dates were computed deterministically — use them ` +
  `exactly as given and never invent, shift, or recompute session dates. ` +
  `Treat the intervals as a starting proposal: harder material deserves ` +
  `earlier/shifted sessions, easier material can stretch.`;
