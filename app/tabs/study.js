// 学習タブ: スコア出題(案G・案E・案C。1 問ずつ優先度の順)・復習ミックス・出題順を選んだ語を、2 段階クイズかカードで解く。
// 途中で中断し、続きから再開できる。スコア出題は回の区切りを持たず、1 問ごとに次の語を選ぶ(Docs/21_Quiz.md §8)。
// 2 段階クイズは既存アプリと同じ: 第 1 段階で「わかる / わからない」を自己申告し、第 2 段階で 4 択 +
// 「思い浮かべた訳が選択肢に無い」から選ぶ。判定と記録は core の stage1Record / stage2Judge(Docs/21_Quiz.md §6)。

import { esc, actionOf } from '../dom.js';
import { posLine, jaHtml, stripeStyle } from '../wordForm.js';
import { keyOf, isPhrase, KIND_NAMES } from '../../core/word.js';
import { sessionsOf } from '../../core/book.js';
import { reviewMix, recordAnswer, baseDate, answerCount, missOften, stage1Record, stage2Judge, statOf } from '../../core/review.js';
import { studyOrder } from '../../core/studyOrder.js';
import { SCORE_SCHEMES, DEFAULT_SCHEME, isScoreScheme, pickNext, scoreSummary, loggedP, lastAnsweredKey } from '../../core/scoreOrder.js';
import { buildChoices, quizModes } from '../../core/distractors.js';
import { BUILTIN_VOCAB } from '../../core/builtinVocab.js';
import { speechText } from '../../core/speech.js';
import * as speech from '../speech.js';

/** @typedef {import('../dom.js').Ctx} Ctx */
/** @typedef {import('../../core/word.js').Word} Word */
/** @typedef {import('../../core/review.js').Group} Group */
/** @typedef {import('../../core/studyOrder.js').StudyOrder} StudyOrder */
/** @typedef {import('../../core/distractors.js').ChoiceOk | import('../../core/distractors.js').ChoiceNg} Choice */
/** @typedef {ReturnType<typeof stage2Judge>['verdict']} Verdict */
/** @typedef {import('../../core/scoreOrder.js').Pick} Pick */

/**
 * 解いている出題。2 段階クイズは前へ戻れない(答えた問題を解き直すと記録が二重になる)。
 * 中断しても状態はそのまま残し、再開すると中断したところ(段階・選んだ選択肢を含む)から続ける。
 * スコア出題(score に方式の名前)では items を 1 問ずつ足す。直前に答えた語と、この回にカードで見せた語(記録に入らない)は
 * 次の語に選ばない(core の pickNext の exclude)。
 * @typedef {object} Quiz
 * @property {{ word: Word, group: Group | null, pick?: Pick }[]} items
 * @property {string | null} score スコア出題の方式の名前(SCORE_SCHEMES の鍵)。それ以外は null
 * @property {string[]} skip この回にカードで見せ、記録に入らなかった語の鍵(スコア出題で次に選ばない)
 * @property {string | null} lastKey 直前に答えた語の鍵(スコア出題で次に選ばない)
 * @property {boolean} recorded 今の問題の記録を積んだか
 * @property {number} idx
 * @property {1 | 2} stage
 * @property {boolean | null} self 第 1 段階の申告
 * @property {Choice | null} choice 今の問題の選択肢(問題ごとに 1 度だけ作る。途中で語を編集しても作り直さない)
 * @property {number | null} picked 選んだ選択肢の番号(-1 は「選択肢に無い」)
 * @property {Verdict | null} verdict
 * @property {boolean} reveal カードで裏を見せているか
 * @property {number} ok 正答数
 * @property {number} answered 記録した問題の数(結果の分母)
 * @property {boolean} paused 中断しているか
 * @property {number} said 見出し語を自動で読み上げた問題の番号(描き直すたびに読み直さないため)
 */

/** 出題する語の選択肢。スコア出題は core の SCORE_SCHEMES(Docs/21_Quiz.md §8)、mix 以外の残りは core の出題順(§7) */
/** @type {[string, string][]} */
const SOURCES = [
  ...Object.entries(SCORE_SCHEMES).map(([id, sc]) => /** @type {[string, string]} */ ([id, `${sc.label}(覚え具合から 1 問ずつ${id === DEFAULT_SCHEME ? '・既定' : ''})`])),
  ['mix', '復習ミックス'],
  ['shuffle', 'すべての語(シャッフル)'],
  ['few', '回答数の少ない順'],
  ['stale', '最後に解いてから時間がたった順'],
  ['newest', '追加日の新しい順'],
  ['oldest', '追加日の古い順'],
  ['lowAcc', '正答率の低い順'],
];

/** 語数の選択肢。復習ミックスは群で出題集合が決まるので使わない(Docs/23_Screens.md §4) */
const COUNTS = ['10', '20', '30', '50', 'all'];

const st = {
  /** @type {string | null} 未選択なら設定(studySource)から取る */ source: null,
  /** @type {string} (仮)の既定は 20 語 */ count: '20',
  /** @type {'choice' | 'card'} */ format: 'choice',
  /** @type {'all' | 'word' | 'phrase'} */ kind: 'all',
  /** @type {Quiz | null} */ quiz: null,
};

const REASON = {
  noMeaning: '意味が登録されていないため',
  needBuiltin: '語が 4 語未満で、内蔵語彙を使わない設定のため',
  notEnoughCandidates: '誤答にできる語が足りないため',
};

/**
 * 今の出題する語の選択。設定に残した選択が今の選択肢に無ければ既定(おすすめ = 案G)。
 * @param {Ctx} ctx
 * @returns {string}
 */
function sourceOf(ctx) {
  const s = st.source ?? ctx.settings.studySource;
  return SOURCES.some(([v]) => v === s) ? s : DEFAULT_SCHEME;
}

/** @param {Ctx} ctx */
export function render(ctx) {
  st.source = sourceOf(ctx);
  const modes = quizModes(ctx.book.words, { builtin: BUILTIN_VOCAB, useBuiltin: ctx.settings.useBuiltin });
  if (modes.tier === 'empty') {
    st.quiz = null;
    ctx.root.innerHTML = `<p class="empty">出題できる語がありません(意味のある語が 0 語)。<button data-action="go-add">単語を追加する</button></p>`;
    bind(ctx);
    return;
  }
  ctx.root.innerHTML = !st.quiz ? renderStart(ctx, modes.choice) : st.quiz.paused ? renderPaused(st.quiz) : renderQuiz(ctx);
  bind(ctx);
}

/**
 * @param {Ctx} ctx
 * @param {boolean} choiceOk
 */
function renderStart(ctx, choiceOk) {
  const sel = (/** @type {string} */ name, /** @type {string} */ label, /** @type {[string, string][]} */ opts, /** @type {string} */ cur, disabled = false) =>
    `<select name="${name}" aria-label="${label}"${disabled ? ' disabled' : ''}>${opts.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const base = baseDate(sessionsOf(ctx.book), ctx.today);
  const source = /** @type {string} */ (st.source);
  const noCount = source === 'mix' || isScoreScheme(source);
  if (isScoreScheme(source)) {
    const sum = scoreSummary(ctx.book, SCORE_SCHEMES[source], Date.now(), st.kind);
    const about = `語ごとの覚え具合から、出す時期の来た語を 1 問ずつ出します。${SCORE_SCHEMES[source].desc}回の区切りは無く、いつやめても、次に開いたときは答えたばかりの語ではなく、出す時期の来た語から始まります。新しく足した語は、決まった割合で古い順に混ぜます。` +
      `<br>今日の残り <b>${sum.left}</b> 語(期限の来た語 ${sum.due} 語・まだ出していない語 ${sum.unseen} 語)。(語数は選べません)`;
    return startPanel(ctx, sel, choiceOk, noCount, about);
  }
  const about = {
    mix: `復習ミックスは、${base === ctx.today || !base ? '今日' : `直近(${esc(base)})`}追加した語・1 回前・3 回前・よく間違える語・回答の少ない語の順に出します。`,
    shuffle: 'すべての語から、選んだ語数だけを順不同で出します。',
    few: 'まだあまり解いていない語から出します(回答数が同じ語は順不同)。',
    stale: 'まだ解いていない語、最後に解いたのが前の語から出します。',
    newest: '最近追加した語から出します。',
    oldest: '前に追加した語から出します。',
    lowAcc: '正答率の低い語から出します。まだ解いていない語は最後です。',
  }[/** @type {'mix' | StudyOrder} */ (source)];
  return startPanel(ctx, sel, choiceOk, noCount, `${about}${source === 'mix' ? '(語数は選べません)' : ''}`);
}

/**
 * @param {Ctx} ctx
 * @param {(name: string, label: string, opts: [string, string][], cur: string, disabled?: boolean) => string} sel
 * @param {boolean} choiceOk
 * @param {boolean} noCount 語数を選ばせない(復習ミックスとスコア出題)
 * @param {string} about 説明文(HTML)
 */
function startPanel(ctx, sel, choiceOk, noCount, about) {
  return `<section class="panel">
    <h2>学習</h2>
    <div class="toolrow">
      ${sel('source', '出題する語', SOURCES, /** @type {string} */ (st.source))}
      ${sel('count', '語数', COUNTS.map((c) => [c, c === 'all' ? 'すべて' : `${c} 語`]), st.count, noCount)}
      ${sel('format', '形式', [['choice', '2 段階クイズ'], ['card', 'カード']], st.format)}
      ${sel('kind', '種別', [['all', `${KIND_NAMES.word}と${KIND_NAMES.phrase}`], ['word', `${KIND_NAMES.word}だけ`], ['phrase', `${KIND_NAMES.phrase}だけ`]], st.kind)}
    </div>
    <p class="meta">${about}</p>
    ${choiceOk ? '' : '<p class="stagebanner">語が 4 語未満で内蔵語彙を使わない設定なので、クイズはカードで出します(設定タブで変えられます)。</p>'}
    <div class="rowbtns"><button class="primary" data-action="start">始める</button></div>
  </section>`;
}

/** @param {Ctx} ctx */
function start(ctx) {
  /** @type {{ word: Word, group: Group | null }[]} */
  let items;
  const source = /** @type {string} */ (st.source);
  if (isScoreScheme(source)) {
    items = []; // 1 問ずつ renderQuiz で選ぶ
  } else if (source === 'mix') {
    items = reviewMix(sessionsOf(ctx.book), ctx.book.records, { today: ctx.today, kind: st.kind });
  } else {
    const count = st.count === 'all' ? undefined : Number(st.count);
    items = studyOrder(ctx.book, { order: /** @type {StudyOrder} */ (source), kind: st.kind, count }).map((word) => ({ word, group: null }));
  }
  st.quiz = {
    items, idx: 0, ...fresh(), ok: 0, answered: 0, paused: false, said: -1,
    // 始め直したとき(開き直したときを含む)も、最後に答えた語を先頭に出さない
    score: isScoreScheme(source) ? source : null, skip: [], lastKey: lastAnsweredKey(ctx.book) ?? null,
  };
}

/**
 * スコア出題で、今の問題がまだ無ければ次の語を選んで足す。出せる語が無い・カードで一巡したときは足さない。
 * @param {Ctx} ctx
 * @param {Quiz} qz
 */
function nextScoreItem(ctx, qz) {
  if (!qz.score || qz.idx < qz.items.length) return;
  const exclude = new Set(qz.lastKey ? [...qz.skip, qz.lastKey] : qz.skip);
  const p = pickNext(ctx.book, { scheme: SCORE_SCHEMES[qz.score], now: Date.now(), kind: st.kind, exclude, lastKey: qz.lastKey ?? undefined });
  // カードで見せた語しか残っていなければ一巡とする(カードは記録が変わらないので、続けると同じ語を出し続ける)
  if (p && !qz.skip.includes(p.item.key)) qz.items.push({ word: p.item.word, group: null, pick: p });
}

/** 次の問題へ進むときに消す状態 */
function fresh() {
  return { stage: /** @type {1 | 2} */ (1), self: null, choice: null, picked: null, verdict: null, reveal: false, recorded: false };
}

/**
 * 中断している出題。ここまでの結果を見せ、続きから再開するか、やめて条件を選び直すかを選ばせる。
 * @param {Quiz} qz
 */
function renderPaused(qz) {
  const at = Math.min(qz.idx + 1, qz.items.length);
  const sofar = st.format === 'choice' ? ` ｜ ここまでの正答 ${qz.ok} / ${qz.answered}` : '';
  return `<section class="panel"><h2>学習(中断中)</h2>
    <p>${qz.score ? `${at} 問目` : `${at} / ${qz.items.length} 問目`}で中断しています${sofar}</p>
    <p class="meta">続きから再開すると、中断した問題から続けます。やめると、ここまでの記録は残したまま条件を選び直せます。</p>
    <div class="rowbtns"><button class="primary" data-action="resume">続きから再開</button><button data-action="quit">やめて条件を変える</button></div>
  </section>`;
}

/** @param {Ctx} ctx */
function renderQuiz(ctx) {
  const qz = /** @type {Quiz} */ (st.quiz);
  // 途中で単語帳から消した語(見出し語か品詞を変えて鍵が変わった語を含む)は飛ばす(INV-5: 単語帳に無い語は出さない)
  const keys = new Set(ctx.book.words.map(keyOf));
  while (qz.idx < qz.items.length && !keys.has(keyOf(qz.items[qz.idx].word))) qz.idx++;
  nextScoreItem(ctx, qz);
  if (!qz.items.length) {
    return `<div class="q"><p>この条件で出せる語がありません。</p><div class="rowbtns"><button data-action="quit">戻る</button></div></div>`;
  }
  if (qz.idx >= qz.items.length && qz.score) {
    const summary = st.format === 'choice' ? `ここまでの正答 ${qz.ok} / ${qz.answered}` : `${qz.items.length} 枚を見終わりました`;
    return `<div class="q"><div class="stem">${summary}</div>
      <p class="stagenote">カードで見せた語は記録が変わらないので、この回では出し直しません。続けるなら、もう一度始めてください。</p>
      <div class="rowbtns"><button class="primary" data-action="again">もう一度</button><button data-action="quit">条件を変える</button></div></div>`;
  }
  if (qz.idx >= qz.items.length) {
    const summary = st.format === 'choice'
      ? `結果: ${qz.ok} / ${qz.answered}`
      : `${qz.items.length} 枚を見終わりました`;
    const skipped = st.format === 'choice' && qz.answered < qz.items.length
      ? `<p class="stagenote">カードで出した問題と、途中で単語帳から消した語の ${qz.items.length - qz.answered} 問は数えていません。</p>` : '';
    return `<div class="q"><div class="stem">${summary}</div>
      ${st.format === 'choice' ? '<p class="stagenote">「わかる」と答えて選択肢も正解したものだけを正答として数えています。</p>' : ''}${skipped}
      <div class="rowbtns"><button class="primary" data-action="again">もう一度</button><button data-action="quit">条件を変える</button></div></div>`;
  }
  const { word: w, group, pick } = qz.items[qz.idx];
  // 今の単語帳の語で表示する(途中で意味などを編集した語は新しい内容で出す。選択肢は出したときのまま)
  const cur = /** @type {Word} */ (ctx.book.words.find((x) => keyOf(x) === keyOf(w)));
  if (st.format === 'choice' && !qz.choice) {
    qz.choice = buildChoices(cur, ctx.book.words, { builtin: BUILTIN_VOCAB, useBuiltin: ctx.settings.useBuiltin });
  }
  const note = pick ? scoreNote(pick) : group ? groupLabel(group, ctx, cur) : orderNote(ctx, cur);
  const head = `<p class="meta">${qz.score ? `${qz.idx + 1} 問目` : `${qz.idx + 1} / ${qz.items.length}`}${st.format === 'choice' ? ` ｜ 正答 ${qz.ok} ｜ 第 ${qz.stage} 段階` : ''}` +
    (note ? ` ｜ ${note}` : '') + '</p>' + (qz.score ? leftBanner(ctx, qz.score) : '');
  const stem = `<div class="stemrow"><div class="stem${isPhrase(cur) ? ' ph' : ''}" lang="en">${esc(cur.en)}</div>${sayButton(ctx, 'en', '発音')}</div>`;
  autoSay(ctx, qz, cur);
  const pause = '<button data-action="pause">中断</button>';
  if (st.format === 'card' || (qz.choice && !qz.choice.ok)) {
    const why = qz.choice && !qz.choice.ok ? `<p class="stagebanner">${REASON[qz.choice.reason]}、4 択を作れません。カードで確かめてください(記録には入りません)。</p>` : '';
    const back = [cur.ex, cur.exJa, cur.note].filter(Boolean).map(esc).join('<br>');
    // 前へ戻れるのはカード形式だけ(2 段階クイズで戻ると、答えた問題を解き直して記録が二重になる)
    const prev = st.format === 'card' ? '<button data-action="prev">← 前へ</button>' : '';
    return head + `<div class="q card striped"${stripeStyle(cur, '90deg')} data-action="flip">${why}${stem}<div class="pos">${posLine(cur)}</div>
      ${qz.reveal ? `<div class="back">${cur.ja ? jaHtml(cur.ja) : '(意味なし)'}</div><div class="ex">${back}</div>` : '<p class="meta">タップで意味を表示</p>'}
      ${qz.reveal && cur.ex ? `<div class="rowbtns">${sayButton(ctx, 'ex', '例文を聞く')}</div>` : ''}</div><div class="rowbtns">${prev}<button class="primary" data-action="next">次へ →</button>${pause}</div>`;
  }
  const choice = /** @type {import('../../core/distractors.js').ChoiceOk} */ (qz.choice);
  if (qz.stage === 1) {
    return head + `<div class="q striped"${stripeStyle(cur, '90deg')}>${stem}<div class="pos">${posLine(cur)} ｜ 意味を思い出せますか</div>
      <div class="choices two"><button class="choice self yes" data-action="self" data-v="1">わかる</button>
      <button class="choice self no" data-action="self" data-v="0">わからない</button></div>
      <p class="stagenote">「わからない」は不正解として記録します。そのあとも選択肢と解説は表示されますが、そこで選んだものは記録に入りません。正直に押してください。</p>
      <div class="rowbtns">${pause}</div></div>`;
  }
  const answered = qz.picked !== null;
  let h = head + `<div class="q striped"${stripeStyle(cur, '90deg')}>${stem}<div class="pos">${posLine(cur)} ｜ 意味を選んでください</div>`;
  if (!qz.self) h += '<p class="stagebanner">「わからない」を選んだので、この問題は<b>不正解として記録済み</b>です。ここから先の回答は記録に入りません。</p>';
  h += '<div class="choices">';
  choice.options.forEach((o, i) => {
    const cls = answered ? (o.correct ? ' correct' : qz.picked === i ? ' wrong' : '') : '';
    h += `<button class="choice${cls}" data-action="pick" data-i="${i}"${answered ? ' disabled' : ''}>${jaHtml(o.word.ja)}</button>`;
  });
  h += `<button class="choice none${answered && qz.picked === -1 ? ' wrong' : ''}" data-action="pick" data-i="-1"${answered ? ' disabled' : ''}>思い浮かべた訳が選択肢に無い</button></div>`;
  if (answered) {
    const pickOk = qz.picked !== null && qz.picked >= 0 && choice.options[qz.picked].correct;
    const verdict = {
      correct: '<b class="ok">正解</b>',
      misbelief: '<b class="ng">不正解</b>(思い違い)',
      notListed: '<b class="ng">不正解</b>(思い浮かべた訳が選択肢にありませんでした)',
      unknown: `<b class="ng">不正解</b>(わからないと申告)${pickOk ? ' ／ 選択肢では正解を選べました' : ''}`,
    }[/** @type {Verdict} */ (qz.verdict)];
    const sub = [cur.exJa, cur.note].filter(Boolean).map(esc).join(' ／ ');
    h += `<div class="fb" role="status">${verdict}${missOften(ctx.book.records, keyOf(cur)) ? ' <span class="meta">よく間違える語</span>' : ''}
      ${cur.ex ? `<div><span lang="en">${esc(cur.ex)}</span> ${sayButton(ctx, 'ex', '例文を聞く')}</div>` : ''}${sub ? `<div class="meta">${sub}</div>` : ''}
      <div class="rowbtns left"><button class="primary" data-action="next">次の問題 →</button>${pause}</div></div>`;
  } else {
    h += `<div class="rowbtns">${pause}</div>`;
  }
  return h + '</div>';
}

/**
 * 読み上げのボタン。読み上げを持たないブラウザでは出さない。使える音声が無ければ押せなくし、理由を添える(Docs/24_Speech.md)。
 * @param {Ctx} ctx
 * @param {'en' | 'ex'} what 見出し語か例文か
 * @param {string} label
 */
function sayButton(ctx, what, label) {
  if (!speech.supported) return '';
  const ok = speech.canSpeak(ctx.settings);
  return `<button type="button" class="say" data-action="say" data-say="${what}"${ok ? '' : ' disabled title="この端末で使える英語の音声がありません(設定タブを見てください)"'}>${label}</button>`;
}

/**
 * 設定で自動読み上げを入れていれば、問題を出したときに見出し語を 1 度だけ読む
 * (答えたあとや再開での描き直しでは読み直さない。カードで前へ戻ると、戻った問題をまた読む)。
 * 自動読み上げが切のときに出した問題は、あとで入れても読まない(読んだ扱いにする)。
 * 音声の一覧がまだ届かず読めなかった問題は読んだ扱いにせず、一覧が届いた描き直しで読む。
 * @param {Ctx} ctx
 * @param {Quiz} qz
 * @param {Word} cur
 */
function autoSay(ctx, qz, cur) {
  if (qz.said === qz.idx) return;
  if (!ctx.settings.speechAuto || speech.speak(speechText(cur.en), ctx.settings)) qz.said = qz.idx;
}

/**
 * 復習ミックスの群の見出し。
 * @param {Group} g
 * @param {Ctx} ctx
 * @param {Word} cur
 */
function groupLabel(g, ctx, cur) {
  if (g === 'today') {
    const b = baseDate(sessionsOf(ctx.book), ctx.today);
    return `<b>${b === ctx.today || !b ? '今日' : `直近(${esc(b)})`}</b>`;
  }
  const label = `<b>${{ d1: '1 回前', d3: '3 回前', miss: 'よく間違える', few: '回答数が少ない' }[g]}</b>`;
  return g === 'few' ? `${label}(この語の回答 ${answerCount(ctx.book.records, keyOf(cur))} 回)` : label;
}

/**
 * スコア出題の見出し: どこから出したか(新しい語・今週の語・優先度)と、出したときの覚え具合。
 * @param {Pick} p
 */
function scoreNote(p) {
  const s = p.item;
  if (!s.seen) return `<b>${p.via === 'week' ? '今週の語' : '新しい語'}</b>(まだ回答なし)`;
  const label = p.via === 'week' ? '<b>今週の語</b>' : '<b>復習</b>';
  return `${label}(覚え具合 ${Math.round(/** @type {number} */ (s.R) * 100)}% ・ 前回から ${elapsed(/** @type {number} */ (s.dt))})`;
}

/**
 * 経過時間(時間)を読みやすく。
 * @param {number} h
 */
function elapsed(h) {
  if (!Number.isFinite(h)) return '不明';
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} 分`;
  if (h < 48) return `${Math.round(h)} 時間`;
  return `${Math.round(h / 24)} 日`;
}

/**
 * 今日の残り(Docs/21_Quiz.md §8)。0 になったら区切りとして知らせる。
 * @param {Ctx} ctx
 * @param {string} scheme
 */
function leftBanner(ctx, scheme) {
  const sum = scoreSummary(ctx.book, SCORE_SCHEMES[scheme], Date.now(), st.kind);
  return sum.left
    ? `<p class="meta">今日の残り ${sum.left} 語</p>`
    : '<p class="todaydone" role="status">今日の残りは 0 語です。ここで区切ってかまいません(続けると、次に優先する語や新しい語を出します)。</p>';
}

/**
 * 出題順を選んだときに、その順の元になった値を添える(なぜこの語が今出たかを判るように)。
 * @param {Ctx} ctx
 * @param {Word} cur
 */
function orderNote(ctx, cur) {
  const k = keyOf(cur);
  const n = answerCount(ctx.book.records, k);
  if (st.source === 'few') return `この語の回答 ${n} 回`;
  if (st.source === 'stale') {
    const at = ctx.book.records.last?.[k];
    return !n ? 'まだ回答なし' : at ? `最後の回答 ${esc(localDate(at))}` : '最後の回答日時の記録なし';
  }
  if (st.source === 'newest' || st.source === 'oldest') return `追加日 ${esc(ctx.book.added[k] ?? '')}`;
  if (st.source === 'lowAcc') {
    const acc = statOf(cur, ctx.book.records).acc;
    return acc === null ? 'まだ回答なし' : `正答率 ${Math.round(acc * 100)}%(${n} 回)`;
  }
  return '';
}

/**
 * ISO 8601 の日時を、端末の時刻での日付(YYYY-MM-DD)にする。
 * @param {string} iso
 */
function localDate(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 記録を 1 件積んで保存する。最後に回答した日時も今の時刻にする(「最後に解いてから時間がたった順」に使う)。
 * @param {Ctx} ctx
 * @param {Word} w
 * @param {{ ok: boolean, self: boolean }} r
 */
function record(ctx, w, r) {
  const qz = /** @type {Quiz} */ (st.quiz);
  qz.answered++;
  qz.recorded = true;
  const at = new Date().toISOString();
  const pick = qz.items[qz.idx]?.pick;
  // 回答ログに出題方式と優先度を残す(スコア出題以外は方式の名前だけ。Docs/21_Quiz.md §6)
  const meta = { scheme: qz.score ?? /** @type {string} */ (st.source), P: pick ? loggedP(pick) : null };
  return ctx.commit({ ...ctx.book, records: recordAnswer(ctx.book.records, keyOf(w), r.ok, r.self, at, meta) });
}

/** @param {Ctx} ctx */
function bind(ctx) {
  ctx.root.onchange = (e) => {
    const t = e.target;
    if (!(t instanceof HTMLSelectElement)) return;
    if (t.name === 'count') st.count = t.value;
    if (t.name === 'format') st.format = /** @type {any} */ (t.value);
    if (t.name === 'kind') st.kind = /** @type {any} */ (t.value);
    if (t.name === 'source') {
      st.source = t.value;
      // 説明文と、語数の欄を使えるかが変わる。選んだものは端末の設定に残し、次に開いたときも使う
      ctx.setSettings({ ...ctx.settings, studySource: t.value });
    }
  };
  ctx.root.onclick = async (e) => {
    const el = actionOf(e);
    if (!el || (el instanceof HTMLButtonElement && el.disabled)) return;
    const act = el.dataset.action;
    const qz = st.quiz;
    if (act === 'go-add') return ctx.go('add');
    if (act === 'start' || act === 'again') {
      start(ctx);
      return ctx.rerender();
    }
    if (act === 'quit') {
      speech.stop();
      st.quiz = null;
      return ctx.rerender();
    }
    if (!qz) return;
    if (act === 'say') {
      const w = qz.items[qz.idx]?.word;
      const now = w && ctx.book.words.find((x) => keyOf(x) === keyOf(w));
      if (now) speech.speak(el.dataset.say === 'ex' ? now.ex ?? '' : speechText(now.en), ctx.settings);
      return;
    }
    if (act === 'pause') {
      speech.stop();
      qz.paused = true;
      return ctx.rerender();
    }
    if (act === 'resume') {
      qz.paused = false;
      return ctx.rerender();
    }
    if (qz.paused) return;
    const cur = qz.items[qz.idx]?.word;
    if (act === 'flip') {
      qz.reveal = !qz.reveal;
      return ctx.rerender();
    }
    if (act === 'next') {
      if (qz.score && cur) {
        if (qz.recorded) qz.lastKey = keyOf(cur);
        else qz.skip.push(keyOf(cur));
      }
      qz.idx++;
      Object.assign(qz, fresh());
      return ctx.rerender();
    }
    if (act === 'prev' && st.format === 'card') {
      qz.idx = Math.max(0, qz.idx - 1);
      Object.assign(qz, fresh());
      return ctx.rerender();
    }
    if (act === 'self' && cur && qz.stage === 1) {
      qz.self = el.dataset.v === '1';
      qz.stage = 2;
      const r = stage1Record(qz.self);
      return r ? record(ctx, cur, r) : ctx.rerender();
    }
    if (act === 'pick' && cur && qz.choice?.ok && qz.picked === null && qz.self !== null) {
      const i = Number(el.dataset.i);
      qz.picked = i;
      const j = stage2Judge(qz.self, i < 0 ? 'notListed' : qz.choice.options[i].correct ? 'correct' : 'wrong');
      qz.verdict = j.verdict;
      if (j.correct) qz.ok++;
      return j.record ? record(ctx, cur, j.record) : ctx.rerender();
    }
  };
}
