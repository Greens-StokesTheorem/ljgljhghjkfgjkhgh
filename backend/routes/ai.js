import { Router } from "express";
import db from "../db/database.js";
import { extractSearchText } from "../search-text.js";
import { loadConfig, saveConfig, isConfigured, chat, chatJson } from "../ai.js";
import {
  plan2357FromExam,
  sessionIndexForDate,
  STUDY_2357_PROMPT,
} from "../study.js";

const router = Router();

// Daily notes have YYYY-MM-DD titles and are noisy for retrieval — skip them.
const NOT_DAILY =
  "e.title NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'";

// Never expose the API key to the client.
function publicConfig() {
  const cfg = loadConfig();
  return {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    configured: isConfigured(cfg),
  };
}

router.get("/config", (_req, res) => {
  res.json(publicConfig());
});

router.post("/config", (req, res) => {
  try {
    const baseUrl = String(req.body?.baseUrl || "").trim();
    const apiKey = String(req.body?.apiKey || "").trim();
    const model = String(req.body?.model || "").trim();
    const cfg = loadConfig();
    if (baseUrl) cfg.baseUrl = baseUrl;
    if (apiKey) cfg.apiKey = apiKey;
    if (model) cfg.model = model;
    saveConfig(cfg);
    res.json(publicConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/status", (_req, res) => {
  res.json({ configured: isConfigured() });
});

router.post("/flashcards", async (req, res) => {
  try {
    const { entity_id } = req.body || {};
    const count = Math.max(1, Math.min(50, Number(req.body?.count) || 10));
    if (!entity_id) {
      return res.status(400).json({ error: "entity_id is required" });
    }
    const entity = db
      .prepare("SELECT * FROM entities WHERE id = ? AND deleted_at IS NULL")
      .get(entity_id);
    if (!entity) return res.status(404).json({ error: "Entity not found" });

    if (!isConfigured()) {
      return res.status(400).json({ error: "AI not configured" });
    }

    const body = extractSearchText(entity.content);
    const content = `Title: ${entity.title}\n\n${body}`.trim();

    // An empty note has no studyable facts by definition — return the empty
    // set deterministically instead of spending a model call that can only
    // ramble (and intermittently fail parsing) on zero input.
    if (!body.trim()) {
      return res.json({ cards: [] });
    }

    const parsed = await chatJson(
      [
        {
          role: "system",
          content:
            `You create spaced-repetition flashcards from a user's note. ` +
            `Return strict JSON of the shape {"cards":[{"front":"...","back":"..."}]}. ` +
            `Output ONLY the JSON object, no other text. ` +
            `Produce at most ${count} cards. Each card must test one atomic fact, ` +
            `with a concise question or prompt on the front and a short, self-contained ` +
            `answer on the back. Do not duplicate cards. If the note has no studyable ` +
            `facts, return an empty cards array.`,
        },
        { role: "user", content },
      ],
      { temperature: 0.2 },
    );

    const rawCards = Array.isArray(parsed?.cards) ? parsed.cards : [];
    const cards = rawCards
      .map((c) => ({
        front: String(c?.front ?? "").trim(),
        back: String(c?.back ?? "").trim(),
      }))
      .filter((c) => c.front && c.back)
      .slice(0, count);

    res.json({ cards });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Build FTS tokens from the question; alphanumeric runs keep the query safe.
function questionTokens(question) {
  return (
    String(question)
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  ).filter((t) => t.length > 1);
}

function retrieveCandidates(question) {
  const tokens = questionTokens(question);
  const cols = "e.id, e.title, e.type, e.search_text";

  if (tokens.length) {
    try {
      const ftsQuery = tokens
        .map((t) => `"${t.replace(/"/g, '""')}"*`)
        .join(" ");
      const rows = db
        .prepare(
          `SELECT ${cols} FROM entities_fts f
					 JOIN entities e ON e.rowid = f.rowid
					 WHERE entities_fts MATCH ?
					   AND e.deleted_at IS NULL
					   AND ${NOT_DAILY}
					 ORDER BY bm25(entities_fts) LIMIT 6`,
        )
        .all(ftsQuery);
      if (rows.length) return rows;
    } catch {
      // Fall through to the LIKE search below.
    }
  }

  const terms = tokens.length
    ? tokens
    : [String(question).trim()].filter(Boolean);
  if (!terms.length) return [];
  const clauses = terms
    .map(() => "(e.title LIKE ? OR e.search_text LIKE ?)")
    .join(" OR ");
  const params = terms.flatMap((t) => [`%${t}%`, `%${t}%`]);
  return db
    .prepare(
      `SELECT ${cols} FROM entities e
			 WHERE e.deleted_at IS NULL
			   AND ${NOT_DAILY}
			   AND (${clauses})
			 ORDER BY e.updated_at DESC LIMIT 6`,
    )
    .all(...params);
}

router.post("/ask", async (req, res) => {
  try {
    const question = String(req.body?.question || "").trim();
    if (!question) {
      return res.status(400).json({ error: "question is required" });
    }
    if (!isConfigured()) {
      return res.status(400).json({ error: "AI not configured" });
    }

    const candidates = retrieveCandidates(question).map((r) => ({
      id: r.id,
      title: r.title,
      type: r.type,
      text: String(r.search_text || "").slice(0, 1200),
    }));

    const context = candidates.length
      ? candidates
          .map((c, i) => `[${i + 1}] ${c.title} (${c.type})\n${c.text}`)
          .join("\n\n")
      : "No matching notes were found in the workspace.";

    const answer = await chat(
      [
        {
          role: "system",
          content:
            "You answer questions about a user's personal workspace using ONLY " +
            "the notes provided below. Cite the notes you rely on with bracketed " +
            "numbers like [1] that match the note numbers. If the notes do not " +
            "contain the answer, say plainly that you could not find it in the " +
            "workspace — do not invent facts. Answer in plain prose; do not return " +
            `JSON.\n\n${STUDY_2357_PROMPT}\n\nNotes:\n` +
            context,
        },
        { role: "user", content: question },
      ],
      { json: false, temperature: 0.2 },
    );

    res.json({
      answer,
      sources: candidates.map((c) => ({
        id: c.id,
        title: c.title,
        type: c.type,
      })),
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

function isValidDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s || "");
}

function addDaysISO(iso, delta) {
  const d = new Date(`${iso}T00:00:00`);
  if (isNaN(d.getTime())) return iso;
  d.setDate(d.getDate() + delta);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// Daily Prep: one read-only AI pass over yesterday's note, today's dues,
// open tasks, due flashcards, and upcoming exams. Returns a recap, a review
// nudge, schedule notes, and one concrete suggested plan item. Nothing is
// written — the client adds the suggestion to the timeline on user action.
router.post("/prep", async (req, res) => {
  try {
    const date = String(
      req.body?.date || new Date().toISOString().slice(0, 10),
    ).slice(0, 10);
    if (!isValidDate(date)) {
      return res.status(400).json({ error: "date must be YYYY-MM-DD" });
    }
    if (!isConfigured()) {
      return res.status(400).json({ error: "AI not configured" });
    }

    const yesterday = addDaysISO(date, -1);

    const yesterdayRow = db
      .prepare(
        "SELECT search_text FROM entities WHERE title = ? AND type = 'note' AND deleted_at IS NULL LIMIT 1",
      )
      .get(yesterday);
    const yesterdayText = String(yesterdayRow?.search_text || "")
      .replace(yesterday, "")
      .trim()
      .slice(0, 1500);

    const todayRow = db
      .prepare(
        "SELECT search_text FROM entities WHERE title = ? AND type = 'note' AND deleted_at IS NULL LIMIT 1",
      )
      .get(date);
    const todayText = String(todayRow?.search_text || "")
      .replace(date, "")
      .trim()
      .slice(0, 800);

    const dueToday = db
      .prepare(
        `SELECT id, title, type, due_date, completed FROM entities
         WHERE deleted_at IS NULL AND due_date IS NOT NULL
           AND substr(due_date, 1, 10) = ?
         ORDER BY due_date ASC LIMIT 12`,
      )
      .all(date);

    const overdue = db
      .prepare(
        `SELECT id, title, type, due_date FROM entities
         WHERE deleted_at IS NULL AND completed = 0 AND due_date IS NOT NULL
           AND substr(due_date, 1, 10) < ?
         ORDER BY due_date DESC LIMIT 8`,
      )
      .all(date);

    const openTasks = db
      .prepare(
        `SELECT id, title FROM entities
         WHERE deleted_at IS NULL AND completed = 0 AND type = 'task'
         ORDER BY updated_at DESC LIMIT 8`,
      )
      .all();

    const cardsDueRow = db
      .prepare(
        `SELECT COUNT(*) as c FROM cards c
         JOIN entities e ON e.id = c.entity_id
         WHERE c.due <= ? AND e.deleted_at IS NULL`,
      )
      .get(date);
    const cardsDue = cardsDueRow?.c ?? 0;
    const cardsByDeck = db
      .prepare(
        `SELECT e.title as deck, COUNT(*) as c FROM cards c
         JOIN entities e ON e.id = c.entity_id
         WHERE c.due <= ? AND e.deleted_at IS NULL
         GROUP BY c.entity_id ORDER BY c DESC LIMIT 3`,
      )
      .all(date);

    const exams = db
      .prepare(
        `SELECT e.title as title, substr(p.value, 1, 10) as exam_date
         FROM entity_props p JOIN entities e ON e.id = p.entity_id
         WHERE p.key IN ('Exam', 'exam') AND e.deleted_at IS NULL
           AND substr(p.value, 1, 10) >= ?
         ORDER BY exam_date ASC LIMIT 3`,
      )
      .all(date);

    const fmtDue = (e) =>
      `- ${e.title} (${e.type}${e.due_date ? `, due ${e.due_date.slice(0, 16)}` : ""}${e.completed ? ", done" : ""})`;
    const context = [
      `Today is ${date}.`,
      yesterdayText
        ? `Yesterday's note (${yesterday}):\n${yesterdayText}`
        : `No note was written yesterday (${yesterday}).`,
      todayText ? `Today's note so far:\n${todayText}` : null,
      dueToday.length
        ? `Due today (${dueToday.length}):\n${dueToday.map(fmtDue).join("\n")}`
        : "Nothing is due today.",
      overdue.length
        ? `Overdue and still open (${overdue.length}):\n${overdue.map(fmtDue).join("\n")}`
        : "Nothing overdue.",
      openTasks.length
        ? `Open tasks (recent): ${openTasks.map((t) => t.title).join("; ")}`
        : "No open tasks.",
      cardsDue > 0
        ? `Flashcards due for review: ${cardsDue}${cardsByDeck.length ? ` (top decks: ${cardsByDeck.map((d) => `${d.deck} ×${d.c}`).join("; ")})` : ""}`
        : "No flashcards due.",
      exams.length
        ? `Upcoming exams: ${exams.map((x) => `${x.title} on ${x.exam_date}`).join("; ")}`
        : "No upcoming exams tracked.",
      ...exams.flatMap((x) => {
        const lines = [];
        const idx = sessionIndexForDate(x.exam_date, date);
        if (idx !== null) {
          lines.push(
            `2357: today (${date}) is review #${idx} of 5 for "${x.title}" (exam ${x.exam_date}). Name this session explicitly in your review section.`,
          );
        }
        return lines;
      }),
      exams.length
        ? `2357 plans (computed, use exactly): ${exams
            .map(
              (x) =>
                `"${x.title}" (exam ${x.exam_date}): ${plan2357FromExam(
                  x.exam_date,
                )
                  .map((s) => `#${s.n} ${s.date}`)
                  .join(", ")}`,
            )
            .join(" | ")}`
        : null,
    ]
      .filter(Boolean)
      .join("\n\n");

    const parsed = await chatJson(
      [
        {
          role: "system",
          content:
            `You are a concise morning-prep assistant for a student's personal workspace. ` +
            `Use ONLY the workspace snapshot below. Return strict JSON of the shape ` +
            `{"recap":"...","review":"...","schedule":"...","suggestion":{"text":"...","t":"HH:MM or empty","kind":"timed or ordered"}}. ` +
            `Output ONLY the JSON object, no other text. ` +
            `Rules: recap is at most 3 sentences picking up yesterday's thread (or one line saying yesterday was blank); ` +
            `review ties the due-card count to the nearest exam if one is listed, else gives a plain nudge; ` +
            `schedule compresses today's dues/overdues into 2 sentences, flagging conflicts; ` +
            `suggestion is ONE concrete next action as short plan-item text (no emoji), with t set to a real HH:MM only when the snapshot names a specific time, otherwise t empty and kind "ordered". ` +
            `${STUDY_2357_PROMPT} ` +
            `Never invent items, dates, or counts not in the snapshot.`,
        },
        { role: "user", content: context },
      ],
      { temperature: 0.3 },
    );

    const suggestionRaw = parsed?.suggestion || {};
    const t = /^\d{2}:\d{2}$/.test(String(suggestionRaw.t || ""))
      ? String(suggestionRaw.t)
      : "";
    const prep = {
      recap: String(parsed?.recap || "").trim(),
      review: String(parsed?.review || "").trim(),
      schedule: String(parsed?.schedule || "").trim(),
      suggestion: {
        text: String(suggestionRaw.text || "").trim(),
        t,
        kind: t ? "timed" : "ordered",
      },
    };

    res.json({
      date,
      prep,
      counts: {
        dueToday: dueToday.length,
        overdue: overdue.length,
        openTasks: openTasks.length,
        cardsDue,
        exams: exams.length,
      },
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// 2357 study plan: deterministic session dates for an entity's Exam prop.
// No model call — dates are computed in backend/study.js so they can never
// be hallucinated. The client creates the actual review tasks.
router.post("/study-plan", async (req, res) => {
  try {
    const { entity_id } = req.body || {};
    if (!entity_id) {
      return res.status(400).json({ error: "entity_id is required" });
    }
    const entity = db
      .prepare("SELECT * FROM entities WHERE id = ? AND deleted_at IS NULL")
      .get(entity_id);
    if (!entity) return res.status(404).json({ error: "Entity not found" });
    const prop = db
      .prepare(
        "SELECT value FROM entity_props WHERE entity_id = ? AND key IN ('Exam', 'exam')",
      )
      .get(entity_id);
    const examDate = String(prop?.value || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
      return res
        .status(400)
        .json({ error: "Entity needs an Exam property (YYYY-MM-DD)" });
    }
    const today = new Date().toISOString().slice(0, 10);
    const sessions = plan2357FromExam(examDate).map((s) => ({
      ...s,
      past: s.date < today,
    }));
    res.json({
      entity_id,
      title: entity.title,
      exam_date: examDate,
      sessions,
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

export default router;
