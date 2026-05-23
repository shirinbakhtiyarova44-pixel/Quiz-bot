import { Telegraf, Markup } from "telegraf";
import { logger } from "./lib/logger";
import { SUBJECTS, getSubject, shuffleQuestion, type Question } from "./data/tests";

const token = process.env["TELEGRAM_BOT_TOKEN"];
if (!token) throw new Error("TELEGRAM_BOT_TOKEN muhit o'zgaruvchisi ko'rsatilmagan.");

export const bot = new Telegraf(token, {
  telegram: { timeout: 30000 },
  handlerTimeout: 60000,
});

const TIMER_SECONDS = 10;
const BTN_MAX_LEN = 28;

interface UserSession {
  subjectId: string;
  questions: Question[];
  currentIndex: number;
  score: number;
  questionMsgId?: number;
  chatId: number;
  timer?: ReturnType<typeof setTimeout>;
  answered: boolean;
}

const sessions = new Map<number, UserSession>();

function esc(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function btnLabel(letter: string, text: string): string {
  const full = `${letter}. ${text}`;
  return full.length > BTN_MAX_LEN ? full.slice(0, BTN_MAX_LEN - 1) + "…" : full;
}

function optLetter(i: number): string {
  return ["A", "B", "C", "D"][i] ?? String(i);
}

function clearTimer(session: UserSession) {
  if (session.timer) {
    clearTimeout(session.timer);
    session.timer = undefined;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

// ─── Keyboard ────────────────────────────────────────────────────────────────

function buildQuestionKeyboard(q: Question, qIdx: number) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(btnLabel("A", q.options[0]), `ans_${qIdx}_0`),
      Markup.button.callback(btnLabel("B", q.options[1]), `ans_${qIdx}_1`),
    ],
    [
      Markup.button.callback(btnLabel("C", q.options[2]), `ans_${qIdx}_2`),
      Markup.button.callback(btnLabel("D", q.options[3]), `ans_${qIdx}_3`),
    ],
  ]);
}

function subjectMenuKeyboard() {
  return Markup.inlineKeyboard(
    SUBJECTS.map(s => [
      Markup.button.callback(`${s.emoji} ${s.name}`, `subj_${s.id}`),
    ]),
  );
}

// ─── Text builders ────────────────────────────────────────────────────────────

function questionText(session: UserSession): string {
  const subject = getSubject(session.subjectId)!;
  const q = session.questions[session.currentIndex];
  const num = session.currentIndex + 1;
  const total = session.questions.length;

  return (
    `${subject.emoji} <b>${esc(subject.name)}</b>\n` +
    `Savol ${num}/${total}\n\n` +
    `${esc(q.text)}`
  );
}

function subjectInfoText(subjectId: string, total: number): string {
  const subject = getSubject(subjectId)!;
  return (
    `${subject.emoji} <b>${esc(subject.name)}</b>\n\n` +
    `Jami ${total} ta savol.\n` +
    `Har javobdan keyin ${TIMER_SECONDS} soniya kutiladi.\n\n` +
    `Omad! 🚀`
  );
}

// ─── Core quiz flow ───────────────────────────────────────────────────────────

async function sendQuestion(userId: number) {
  const session = sessions.get(userId);
  if (!session) return;

  session.answered = false;
  const q = session.questions[session.currentIndex];
  const text = questionText(session);
  const keyboard = buildQuestionKeyboard(q, session.currentIndex);

  try {
    if (session.questionMsgId) {
      try {
        await bot.telegram.editMessageText(
          session.chatId,
          session.questionMsgId,
          undefined,
          text,
          { parse_mode: "HTML", ...keyboard },
        );
      } catch {
        const msg = await bot.telegram.sendMessage(session.chatId, text, {
          parse_mode: "HTML",
          ...keyboard,
        });
        session.questionMsgId = msg.message_id;
      }
    } else {
      const msg = await bot.telegram.sendMessage(session.chatId, text, {
        parse_mode: "HTML",
        ...keyboard,
      });
      session.questionMsgId = msg.message_id;
    }
  } catch (err) {
    logger.error({ err }, "Savol yuborishda xato");
    return;
  }

  clearTimer(session);
  session.timer = setTimeout(() => void onTimeout(userId), TIMER_SECONDS * 1000);
}

async function onTimeout(userId: number) {
  const session = sessions.get(userId);
  if (!session || session.answered) return;
  session.answered = true;
  clearTimer(session);

  const q = session.questions[session.currentIndex];
  const correct = optLetter(q.correct);
  const correctText = q.options[q.correct];

  const text =
    `⏰ <b>Vaqt tugadi!</b>\n\n` +
    `To'g'ri javob: <b>${correct}. ${esc(correctText)}</b>\n\n` +
    `⏳ Keyingi savol...`;

  try {
    if (session.questionMsgId) {
      await bot.telegram.editMessageText(
        session.chatId,
        session.questionMsgId,
        undefined,
        text,
        { parse_mode: "HTML" },
      );
    }
  } catch { /* ignore edit errors */ }

  await delay(2000);
  session.currentIndex++;
  if (session.currentIndex >= session.questions.length) {
    await showResults(userId);
  } else {
    await sendQuestion(userId);
  }
}

async function onAnswer(userId: number, qIdx: number, ansIdx: number) {
  const session = sessions.get(userId);
  if (!session || session.answered) return;
  if (session.currentIndex !== qIdx) return;

  session.answered = true;
  clearTimer(session);

  const q = session.questions[qIdx];
  const isCorrect = ansIdx === q.correct;
  if (isCorrect) session.score++;

  const chosenLetter = optLetter(ansIdx);
  const chosenText = q.options[ansIdx];
  const correctLetter = optLetter(q.correct);
  const correctText = q.options[q.correct];

  const text = isCorrect
    ? `✅ <b>To'g'ri!</b> ${chosenLetter}. ${esc(chosenText)}\n\n⏳ Keyingi savol...`
    : `❌ <b>Noto'g'ri!</b>\n` +
      `Siz: ${chosenLetter}. ${esc(chosenText)}\n` +
      `To'g'ri: <b>${correctLetter}. ${esc(correctText)}</b>\n\n` +
      `⏳ Keyingi savol...`;

  try {
    if (session.questionMsgId) {
      await bot.telegram.editMessageText(
        session.chatId,
        session.questionMsgId,
        undefined,
        text,
        { parse_mode: "HTML" },
      );
    }
  } catch { /* ignore */ }

  await delay(2000);
  session.currentIndex++;
  if (session.currentIndex >= session.questions.length) {
    await showResults(userId);
  } else {
    await sendQuestion(userId);
  }
}

async function showResults(userId: number) {
  const session = sessions.get(userId);
  if (!session) return;

  const total = session.questions.length;
  const score = session.score;
  const pct = Math.round((score / total) * 100);
  const subject = getSubject(session.subjectId);

  let grade: string;
  if (pct >= 85) grade = "🏆 A'lo!";
  else if (pct >= 70) grade = "👍 Yaxshi!";
  else if (pct >= 55) grade = "📚 Qoniqarli";
  else grade = "😕 Qayta o'qing";

  const text =
    `🎉 <b>Test yakunlandi!</b>\n\n` +
    `${subject?.emoji ?? "📚"} <b>${esc(subject?.name ?? "")}</b>\n` +
    `✅ To'g'ri: <b>${score}/${total}</b>\n` +
    `📊 Natija: <b>${pct}%</b>\n` +
    `${grade}\n\n` +
    `Qayta boshlash uchun /start bosing.`;

  sessions.delete(userId);

  try {
    await bot.telegram.sendMessage(session.chatId, text, {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        [Markup.button.callback("🔄 Qayta boshlash", "restart")],
      ]),
    });
  } catch (err) {
    logger.error({ err }, "Natija yuborishda xato");
  }
}

// ─── Bot commands & actions ───────────────────────────────────────────────────

bot.start(async ctx => {
  const userId = ctx.from.id;
  const existing = sessions.get(userId);
  if (existing) clearTimer(existing);
  sessions.delete(userId);

  const menuText =
    `🎯 <b>Quiz Botiga Xush Kelibsiz!</b>\n\n` +
    `👤 Salom, <b>${esc(ctx.from.first_name)}</b>!\n\n` +
    `📋 <b>Fanlar ro'yxati:</b>\n` +
    SUBJECTS.map((s, i) => `${i + 1}. ${s.emoji} ${esc(s.name)} — ${s.questions.length} ta savol`).join("\n") +
    `\n\n⬇️ Quyidagi fanlardan birini tanlang:`;

  await ctx.reply(menuText, {
    parse_mode: "HTML",
    ...subjectMenuKeyboard(),
  });
});

bot.command("cancel", async ctx => {
  const userId = ctx.from.id;
  const session = sessions.get(userId);
  if (session) {
    clearTimer(session);
    sessions.delete(userId);
    await ctx.reply("⛔ Test bekor qilindi.\n\nQayta boshlash uchun /start bosing.");
  } else {
    await ctx.reply("Faol test yo'q.\n\n/start — Bosh menyu");
  }
});

bot.command("stop", async ctx => {
  const userId = ctx.from.id;
  const session = sessions.get(userId);
  if (session) {
    clearTimer(session);
    sessions.delete(userId);
    await ctx.reply("⛔ Test to'xtatildi.\n\nQayta boshlash uchun /start bosing.");
  } else {
    await ctx.reply("Faol test yo'q.\n\n/start — Bosh menyu");
  }
});

bot.help(async ctx => {
  await ctx.reply(
    `📋 <b>Buyruqlar:</b>\n\n` +
    `/start — Bosh menyu\n` +
    `/cancel — Testni bekor qilish\n` +
    `/stop — Testni to'xtatish\n` +
    `/help — Yordam\n\n` +
    `⏱ Har savol uchun <b>${TIMER_SECONDS} soniya</b> vaqt beriladi.`,
    { parse_mode: "HTML" },
  );
});

bot.action("restart", async ctx => {
  await ctx.answerCbQuery();
  const userId = ctx.from.id;
  const existing = sessions.get(userId);
  if (existing) clearTimer(existing);
  sessions.delete(userId);

  const menuText =
    `🎯 <b>Fan tanlang:</b>\n\n` +
    SUBJECTS.map((s, i) => `${i + 1}. ${s.emoji} ${esc(s.name)} — ${s.questions.length} ta savol`).join("\n");

  await ctx.reply(menuText, {
    parse_mode: "HTML",
    ...subjectMenuKeyboard(),
  });
});

bot.action(/^subj_(.+)$/, async ctx => {
  await ctx.answerCbQuery();
  const userId = ctx.from.id;
  const subjectId = ctx.match[1];
  const subject = getSubject(subjectId);
  if (!subject) return;

  const existing = sessions.get(userId);
  if (existing) clearTimer(existing);

  const shuffled = subject.questions.map(q => shuffleQuestion(q));

  const session: UserSession = {
    subjectId,
    questions: shuffled,
    currentIndex: 0,
    score: 0,
    chatId: ctx.chat?.id ?? ctx.from.id,
    answered: false,
  };
  sessions.set(userId, session);

  await ctx.reply(subjectInfoText(subjectId, shuffled.length), {
    parse_mode: "HTML",
  });

  await delay(1500);
  await sendQuestion(userId);
});

bot.action(/^ans_(\d+)_(\d+)$/, async ctx => {
  await ctx.answerCbQuery();
  const userId = ctx.from.id;
  const qIdx = parseInt(ctx.match[1], 10);
  const ansIdx = parseInt(ctx.match[2], 10) as 0 | 1 | 2 | 3;
  await onAnswer(userId, qIdx, ansIdx);
});

bot.catch((err, ctx) => {
  logger.error({ err, updateType: ctx.updateType }, "Bot xatosi");
});

// ─── Launch with auto-restart ─────────────────────────────────────────────────

export function startBot() {
  const t = process.env["TELEGRAM_BOT_TOKEN"];
  if (!t) {
    logger.warn("TELEGRAM_BOT_TOKEN yo'q — bot ishlamaydi");
    return;
  }

  function launch() {
    bot
      .launch({ dropPendingUpdates: true })
      .catch(err => {
        logger.error({ err }, "Bot polling xatosi — 5s dan keyin qayta urinadi");
        setTimeout(launch, 5000);
      });
  }

  launch();
  logger.info("Telegram bot polling rejimida ishga tushdi");

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}
